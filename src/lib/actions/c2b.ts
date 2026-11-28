'use server'

import { revalidatePath } from 'next/cache'
import { requireActiveOrg } from '@/lib/session'
import { isPublicHttps, publicBaseUrl } from '@/lib/publicUrl'
import { recordPaymentAndSendReceipt } from '@/lib/services/paymentsService'
import {
  DarajaError,
  explainRegistrationError,
  readDarajaC2bConfig,
  registerC2bUrls,
  simulateC2bPayment,
} from '@/lib/services/darajaC2b'

export type C2bActionState = { error?: string; message?: string } | null

const ADMIN_ROLES = ['owner', 'admin']
const PAYMENT_ROLES = ['owner', 'admin', 'accountant', 'manager']

async function loadMpesaGateway(
  supabase: Awaited<ReturnType<typeof requireActiveOrg>>['supabase'],
  orgId: string,
  gatewayId: string
) {
  const { data } = await supabase
    .from('payment_gateways')
    .select('id, provider, config')
    .eq('id', gatewayId)
    .eq('org_id', orgId)
    .in('provider', ['mpesa_paybill', 'mpesa_till'])
    .maybeSingle()
  return data as { id: string; provider: 'mpesa_paybill' | 'mpesa_till'; config: Record<string, unknown> } | null
}

/** Registers this organisation's confirmation + validation URLs with Safaricom using its saved Daraja keys. */
export async function registerWithSafaricom(_prev: C2bActionState, formData: FormData): Promise<C2bActionState> {
  const { supabase, active } = await requireActiveOrg()
  if (!ADMIN_ROLES.includes(active.role)) return { error: 'Only owners and admins can register URLs with Safaricom.' }

  const version = formData.get('version') === 'v1' ? 'v1' : 'v2'
  const gateway = await loadMpesaGateway(supabase, active.org_id, String(formData.get('gateway_id') ?? ''))
  if (!gateway) return { error: 'Paybill/Till gateway not found.' }

  const parsed = readDarajaC2bConfig(gateway.provider, gateway.config)
  if (!parsed.config) {
    return { error: `Add your ${parsed.missing.join(', ')} to this gateway first (Add / update a gateway), then try again.` }
  }
  const config = parsed.config

  const { data: secretRow } = await supabase.from('org_webhook_secrets').select('secret').eq('org_id', active.org_id).maybeSingle()
  if (!secretRow) return { error: 'Your webhook secret is not available. Only owners and admins can register URLs.' }

  const base = await publicBaseUrl()
  if (!isPublicHttps(base)) {
    return {
      error:
        'Safaricom can only call a public HTTPS address. Do this from your live site (for example https://keja-enterprise.vercel.app), not from localhost.',
    }
  }

  const confirmationUrl = `${base}/api/webhooks/c2b/${active.org_id}/${secretRow.secret}`
  const validationUrl = `${base}/api/webhooks/c2b-validate/${active.org_id}/${secretRow.secret}`
  const record = (status: 'registered' | 'failed', message: string) =>
    supabase.from('c2b_registrations').insert({
      org_id: active.org_id,
      shortcode: config.shortcode,
      environment: config.environment,
      api_version: version,
      status,
      message: message.slice(0, 500),
      origin: base,
    })

  try {
    const result = await registerC2bUrls(config, { version, confirmationUrl, validationUrl })
    await record('registered', result.message)
    revalidatePath('/settings/payments')
    return {
      message: `Registered with Safaricom (${config.environment}, ${version}). ${
        config.environment === 'sandbox' ? 'Now send a test payment below.' : 'Real payments to your shortcode will now appear in KEJA.'
      }`,
    }
  } catch (error) {
    const message = error instanceof DarajaError ? explainRegistrationError(error) : 'Could not reach Safaricom. Try again in a moment.'
    await record('failed', message)
    revalidatePath('/settings/payments')
    return { error: message }
  }
}

/** Sandbox only: asks Safaricom to simulate a customer paying into the shortcode, quoting a tenant's account number. */
export async function sendTestC2bPayment(_prev: C2bActionState, formData: FormData): Promise<C2bActionState> {
  const { supabase, active } = await requireActiveOrg()
  if (!ADMIN_ROLES.includes(active.role)) return { error: 'Only owners and admins can send test payments.' }

  const amount = Number(formData.get('amount'))
  const accountNo = String(formData.get('account_no') ?? '').trim()
  if (!accountNo) return { error: 'Choose which tenant account number the test payment should quote.' }
  if (!Number.isFinite(amount) || amount < 1) return { error: 'Enter an amount of at least 1.' }

  const gateway = await loadMpesaGateway(supabase, active.org_id, String(formData.get('gateway_id') ?? ''))
  if (!gateway) return { error: 'Paybill/Till gateway not found.' }
  const parsed = readDarajaC2bConfig(gateway.provider, gateway.config)
  if (!parsed.config) return { error: `Add your ${parsed.missing.join(', ')} to this gateway first.` }

  try {
    await simulateC2bPayment(parsed.config, { amount, billRef: accountNo })
    return {
      message:
        'Test payment sent. Safaricom calls your confirmation URL within a few seconds (the sandbox is sometimes slow — wait 30 seconds, then check the Payments page).',
    }
  } catch (error) {
    return { error: error instanceof DarajaError ? error.message : 'Could not reach Safaricom.' }
  }
}

/** Puts an unmatched M-Pesa payment against an open invoice chosen by a person. */
export async function allocateC2bPayment(_prev: C2bActionState, formData: FormData): Promise<C2bActionState> {
  const { supabase, active } = await requireActiveOrg()
  if (!PAYMENT_ROLES.includes(active.role)) return { error: 'You do not have permission to allocate payments.' }

  const transactionId = String(formData.get('transaction_id') ?? '')
  const invoiceId = String(formData.get('invoice_id') ?? '')
  if (!transactionId || !invoiceId) return { error: 'Choose the invoice this payment is for.' }

  const { data: invoice } = await supabase
    .from('invoices')
    .select('id, status, lease:leases(tenant_id)')
    .eq('id', invoiceId)
    .eq('org_id', active.org_id)
    .in('status', ['sent', 'partial', 'overdue'])
    .maybeSingle()
  if (!invoice) return { error: 'That invoice is not open any more. Pick another.' }

  // Claim the transaction first so a double-click can't allocate it twice.
  const { data: claimed } = await supabase
    .from('c2b_transactions')
    .update({ status: 'allocated', match_method: 'manual', tenant_id: invoice.lease?.tenant_id ?? null })
    .eq('id', transactionId)
    .eq('org_id', active.org_id)
    .in('status', ['unmatched', 'no_invoice'])
    .select('id, trans_id, amount')
    .maybeSingle()
  if (!claimed) return { error: 'This payment has already been allocated.' }

  const result = await recordPaymentAndSendReceipt(supabase, {
    orgId: active.org_id,
    invoiceId,
    amount: Number(claimed.amount),
    method: 'mpesa',
    reference: claimed.trans_id,
  })

  if (result.error || !result.payment) {
    await supabase.from('c2b_transactions').update({ status: 'unmatched', match_method: null, tenant_id: null }).eq('id', claimed.id)
    return { error: result.error ?? 'Could not record the payment.' }
  }

  await supabase.from('c2b_transactions').update({ payment_id: result.payment.id }).eq('id', claimed.id)
  for (const path of ['/payments', '/billing/invoices', `/billing/invoices/${invoiceId}`, '/receipts']) revalidatePath(path)
  return { message: 'Payment allocated — receipt generated and sent.' }
}
