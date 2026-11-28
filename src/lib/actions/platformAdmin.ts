'use server'

import { revalidatePath } from 'next/cache'
import { requireUser } from '@/lib/session'
import { createServiceClient } from '@/lib/supabase/service'
import { processPlatformNotifications } from '@/lib/services/platformNotifications'

/**
 * Platform-admin actions (MoCode Labs staff). Authorisation is enforced in the database: every admin_*
 * function raises "Not authorised" unless the caller is in platform_admins, and each change is audit-logged.
 */
export type AdminActionState = { error?: string; message?: string } | null

async function run(
  fn: (supabase: Awaited<ReturnType<typeof requireUser>>['supabase']) => PromiseLike<{ error: { message: string } | null }>,
  success: string,
  paths: string[]
): Promise<AdminActionState> {
  const { supabase } = await requireUser()
  const { error } = await fn(supabase)
  if (error) return { error: error.message }
  for (const path of paths) revalidatePath(path)
  return { message: success }
}

const text = (formData: FormData, key: string) => String(formData.get(key) ?? '').trim()

export async function markInvoicePaid(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const reference = text(formData, 'reference')
  if (!reference) return { error: 'Enter the payment reference (M-Pesa code, bank slip, receipt number…).' }
  return run(
    (s) =>
      s.rpc('admin_mark_invoice_paid', {
        p_invoice_id: text(formData, 'invoice_id'),
        p_reference: reference,
        p_note: text(formData, 'note') || undefined,
      }),
    'Invoice marked as paid.',
    ['/admin', '/admin/invoices', '/admin/organisations']
  )
}

export async function voidInvoice(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(
    (s) => s.rpc('admin_void_invoice', { p_invoice_id: text(formData, 'invoice_id'), p_note: text(formData, 'note') || undefined }),
    'Invoice voided.',
    ['/admin', '/admin/invoices', '/admin/organisations']
  )
}

export async function extendDueDate(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const newDue = text(formData, 'new_due')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newDue)) return { error: 'Pick a new due date.' }
  return run(
    (s) => s.rpc('admin_extend_due_date', { p_invoice_id: text(formData, 'invoice_id'), p_new_due: newDue }),
    'Due date updated. Reminders restart from the new date.',
    ['/admin', '/admin/invoices', '/admin/organisations']
  )
}

export async function setBillingExempt(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const exempt = text(formData, 'exempt') === 'true'
  return run(
    (s) => s.rpc('admin_set_billing_exempt', { p_org_id: text(formData, 'org_id'), p_exempt: exempt }),
    exempt ? 'Organisation is now exempt from billing.' : 'Organisation will be billed again.',
    ['/admin', '/admin/organisations']
  )
}

export async function updateBillingSettings(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const manager = Number(formData.get('manager_rate'))
  const owner = Number(formData.get('owner_rate'))
  const due = Number(formData.get('due_days'))
  const grace = Number(formData.get('suspend_after_days'))
  const starts = text(formData, 'billing_starts_on')

  if ([manager, owner, due, grace].some((n) => !Number.isFinite(n) || n < 0)) {
    return { error: 'Rates and day counts must be zero or more.' }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(starts)) return { error: 'Choose the date billing starts.' }

  return run(
    (s) =>
      s.rpc('admin_update_billing_settings', {
        p_manager_rate: manager,
        p_owner_rate: owner,
        p_due_days: Math.round(due),
        p_suspend_after_days: Math.round(grace),
        p_billing_starts_on: starts,
      }),
    'Billing settings saved. They apply to invoices created from now on.',
    ['/admin', '/admin/settings', '/settings/billing']
  )
}

export async function generateInvoicesNow(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const month = text(formData, 'month') // yyyy-mm
  if (!/^\d{4}-\d{2}$/.test(month)) return { error: 'Choose a month.' }

  const { supabase } = await requireUser()
  const { data, error } = await supabase.rpc('admin_generate_invoices', { p_period_start: `${month}-01` })
  if (error) return { error: error.message }

  for (const path of ['/admin', '/admin/invoices', '/admin/organisations', '/admin/notifications']) revalidatePath(path)
  return {
    message:
      data === 0
        ? 'No new invoices were created (billing may not have started for that month, or they already exist).'
        : `Created ${data} invoice${data === 1 ? '' : 's'}.`,
  }
}

export async function retryNotification(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(
    (s) => s.rpc('admin_retry_notification', { p_id: text(formData, 'id') }),
    'Queued to send again on the next run (or press "Send pending now").',
    ['/admin/notifications', '/admin']
  )
}

/** Drains the notification queue immediately instead of waiting for the daily 06:00 UTC run. */
export async function sendNotificationsNow(): Promise<AdminActionState> {
  const { supabase } = await requireUser()

  // Prove the caller is an admin before using the service role.
  const { data: isAdmin } = await supabase.rpc('is_platform_admin')
  if (!isAdmin) return { error: 'Not authorised' }
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return { error: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the server.' }

  try {
    const summary = await processPlatformNotifications(createServiceClient())
    revalidatePath('/admin/notifications')
    revalidatePath('/admin')
    return {
      message: `Processed ${summary.claimed}: ${summary.sent} sent, ${summary.skipped} skipped, ${summary.failed} failed.`,
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not send notifications.' }
  }
}

export async function addPlatformAdmin(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const email = text(formData, 'email')
  if (!email) return { error: 'Enter the email of an existing KEJA account.' }
  return run((s) => s.rpc('admin_add_admin', { p_email: email }), `${email} is now a platform admin.`, ['/admin/settings'])
}

export async function removePlatformAdmin(_prev: AdminActionState, formData: FormData): Promise<AdminActionState> {
  return run(
    (s) => s.rpc('admin_remove_admin', { p_user_id: text(formData, 'user_id') }),
    'Admin removed.',
    ['/admin/settings']
  )
}
