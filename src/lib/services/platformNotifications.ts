import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/types/database'
import { toMpesaMsisdn } from '@/lib/kenyaPhone'

/**
 * Sends the organisation-facing billing notifications (bill issued, due soon, overdue, suspended,
 * payment received). pg_cron queues them in `platform_notifications`; a daily Vercel Cron call to
 * /api/cron/billing-notifications drains the queue here, because only the app has the SMS/email credentials.
 *
 * These are KEJA's own messages to its customers, so they use KEJA's own accounts — not an organisation's
 * tenant-facing SMS gateway:
 *   SMS    Africa's Talking:  AFRICASTALKING_API_KEY, AFRICASTALKING_USERNAME, [AFRICASTALKING_SENDER_ID]
 *   Email  Resend:            RESEND_API_KEY, RESEND_FROM_EMAIL
 *   APP_URL                   public base URL used in links (default https://keja-enterprise.vercel.app)
 */

export type NotificationKind = 'invoice_issued' | 'due_soon' | 'overdue' | 'suspended' | 'paid'

export type NotificationJob = {
  id: string
  kind: NotificationKind
  org_name: string
  invoice_no: string
  period_start: string
  period_end: string
  tenant_count: number
  rate: number
  amount: number
  due_date: string
  suspends_on: string
  paid_receipt: string | null
  recipients: { name: string | null; phone: string | null; email: string | null }[]
}

export type NotificationContent = { subject: string; sms: string; text: string; html: string }

const SUPPORT_PHONE = '0721 609 317'
const SUPPORT_EMAIL = 'mocodelabs@gmail.com'

export function appUrl() {
  return (process.env.APP_URL || 'https://keja-enterprise.vercel.app').replace(/\/+$/, '')
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const kes = (n: number) => `KSh ${Number(n).toLocaleString('en-KE', { maximumFractionDigits: 2 })}`

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

const monthYear = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-KE', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export function buildNotificationContent(job: NotificationJob, recipientName?: string | null): NotificationContent {
  const url = `${appUrl()}/settings/billing`
  const month = monthYear(job.period_start)
  const amount = kes(job.amount)
  const tenantLabel = `${job.tenant_count} tenant${job.tenant_count === 1 ? '' : 's'}`
  const breakdown = `${tenantLabel} × ${kes(job.rate)}`
  // SMS stays plain ASCII (a single non-GSM character such as × drops a message to 70 characters).
  const smsBreakdown = `${tenantLabel} x ${kes(job.rate)}`
  const hello = recipientName ? `Hello ${recipientName.split(' ')[0]},` : 'Hello,'

  let subject: string
  let lines: string[]
  let sms: string
  let cta = 'Pay with M-Pesa'

  switch (job.kind) {
    case 'invoice_issued':
      subject = `Your KEJA Enterprise bill for ${month}: ${amount}`
      lines = [
        `Your KEJA Enterprise bill for ${month} for ${job.org_name} is ready.`,
        `Amount: ${amount} (${breakdown}). Invoice ${job.invoice_no}.`,
        `It is due on ${longDate(job.due_date)}. You can pay with M-Pesa in a few taps.`,
      ]
      sms = `KEJA Enterprise: ${month} bill ${amount} (${smsBreakdown}), due ${longDate(job.due_date)}. Pay: ${url}`
      break
    case 'due_soon':
      subject = `Reminder: your KEJA Enterprise bill of ${amount} is due ${longDate(job.due_date)}`
      lines = [
        `A friendly reminder that your KEJA Enterprise bill for ${month} (${amount}, invoice ${job.invoice_no}) is due on ${longDate(job.due_date)}.`,
      ]
      sms = `KEJA Enterprise reminder: bill of ${amount} due ${longDate(job.due_date)}. Pay: ${url}`
      break
    case 'overdue':
      subject = `Your KEJA Enterprise bill is overdue (${amount})`
      lines = [
        `Your KEJA Enterprise bill for ${month} (${amount}, invoice ${job.invoice_no}) was due on ${longDate(job.due_date)} and is now overdue.`,
        `Please pay before ${longDate(job.suspends_on)} to avoid your account becoming read-only.`,
      ]
      sms = `KEJA Enterprise: bill of ${amount} is overdue. Pay before ${longDate(job.suspends_on)} to avoid suspension: ${url}`
      break
    case 'suspended':
      subject = `Your KEJA Enterprise account is suspended`
      lines = [
        `Your KEJA Enterprise account for ${job.org_name} is now read-only because the bill of ${amount} (invoice ${job.invoice_no}) is overdue.`,
        `You can still view all your records. Pay the bill and full access returns immediately.`,
      ]
      sms = `KEJA Enterprise: account suspended (read-only), bill of ${amount} overdue. Pay to restore access: ${url}`
      cta = 'Pay now to restore access'
      break
    case 'paid':
      subject = `Payment received — thank you (${amount})`
      lines = [
        `We have received your payment of ${amount} for invoice ${job.invoice_no}${job.paid_receipt ? ` (receipt ${job.paid_receipt})` : ''}. Thank you!`,
      ]
      sms = `KEJA Enterprise: payment of ${amount} received${job.paid_receipt ? `, receipt ${job.paid_receipt}` : ''}. Thank you!`
      cta = 'View your bills'
      break
  }

  const text = [hello, '', ...lines, '', `${cta}: ${url}`, '', `Questions? Call ${SUPPORT_PHONE} or email ${SUPPORT_EMAIL}.`, '— MoCode Labs, KEJA Enterprise'].join('\n')

  const html = `<!doctype html><html><body style="margin:0;background:#f6f8f7;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#334155">
<div style="max-width:520px;margin:0 auto;padding:24px">
  <p style="font-size:13px;font-weight:700;letter-spacing:.08em;color:#0b8172;margin:0 0 12px">KEJA ENTERPRISE</p>
  <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px">
    <p style="margin:0 0 14px">${escapeHtml(hello)}</p>
    ${lines.map((l) => `<p style="margin:0 0 14px;line-height:1.55">${escapeHtml(l)}</p>`).join('\n    ')}
    <p style="margin:22px 0 6px"><a href="${escapeHtml(url)}" style="background:#0b8172;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-weight:600;display:inline-block">${escapeHtml(cta)}</a></p>
  </div>
  <p style="font-size:12px;color:#64748b;margin:16px 4px 0">Questions? Call ${SUPPORT_PHONE} or email <a href="mailto:${SUPPORT_EMAIL}" style="color:#0b8172">${SUPPORT_EMAIL}</a>.<br>MoCode Labs · KEJA Enterprise</p>
</div></body></html>`

  return { subject, sms, text, html }
}

// ---------------------------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------------------------

export function smsConfigured() {
  return Boolean(process.env.AFRICASTALKING_API_KEY && process.env.AFRICASTALKING_USERNAME)
}

export function emailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL)
}

type SendResult = { ok: true } | { ok: false; error: string }

/** Africa's Talking SMS (https://developers.africastalking.com/docs/sms/sending). `to` is +2547XXXXXXXX. */
export async function sendPlatformSms(to: string, message: string): Promise<SendResult> {
  const apiKey = process.env.AFRICASTALKING_API_KEY
  const username = process.env.AFRICASTALKING_USERNAME
  if (!apiKey || !username) return { ok: false, error: 'SMS is not configured' }

  const base = username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com'
  const form = new URLSearchParams({ username, to, message })
  if (process.env.AFRICASTALKING_SENDER_ID) form.set('from', process.env.AFRICASTALKING_SENDER_ID)

  try {
    const res = await fetch(`${base}/version1/messaging`, {
      method: 'POST',
      headers: { apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(20_000),
      cache: 'no-store',
    })
    const body = (await res.json().catch(() => null)) as {
      SMSMessageData?: { Recipients?: { statusCode: number; status: string }[]; Message?: string }
    } | null
    if (!res.ok) return { ok: false, error: `Africa's Talking error ${res.status}` }

    const recipients = body?.SMSMessageData?.Recipients ?? []
    // 100 Processed, 101 Sent, 102 Queued
    if (recipients.length > 0 && recipients.every((r) => [100, 101, 102].includes(r.statusCode))) return { ok: true }
    return { ok: false, error: recipients[0]?.status ?? body?.SMSMessageData?.Message ?? 'SMS was not accepted' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'SMS request failed' }
  }
}

/** Resend (https://resend.com/docs/api-reference/emails/send-email). */
export async function sendPlatformEmail(to: string, content: NotificationContent): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.RESEND_FROM_EMAIL
  if (!apiKey || !from) return { ok: false, error: 'Email is not configured' }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: content.subject, html: content.html, text: content.text }),
      signal: AbortSignal.timeout(20_000),
      cache: 'no-store',
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null
      return { ok: false, error: body?.message ?? `Resend error ${res.status}` }
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Email request failed' }
  }
}

export type ProcessSummary = { claimed: number; sent: number; skipped: number; failed: number }

/**
 * Claims a batch of queued notifications and delivers each to the organisation's owners, admins and
 * accountants by email and SMS. A notification counts as sent if at least one message was delivered;
 * if every attempt failed it is retried on the next daily run (up to 5 attempts); with no providers
 * configured, or nobody to tell, it is marked skipped rather than left to pile up.
 */
export async function processPlatformNotifications(
  supabase: SupabaseClient<Database>,
  limit = 50
): Promise<ProcessSummary> {
  const summary: ProcessSummary = { claimed: 0, sent: 0, skipped: 0, failed: 0 }

  const { data, error } = await supabase.rpc('platform_claim_notifications', { p_limit: limit })
  if (error) throw new Error(`Could not claim notifications: ${error.message}`)

  const jobs = (data ?? []) as unknown as NotificationJob[]
  summary.claimed = jobs.length

  const mark = (id: string, status: 'sent' | 'failed' | 'skipped', note?: string) =>
    supabase.rpc('platform_mark_notification', { p_id: id, p_status: status, p_error: note })

  for (const job of jobs) {
    if (!emailConfigured() && !smsConfigured()) {
      await mark(job.id, 'skipped', 'No email or SMS provider is configured')
      summary.skipped++
      continue
    }

    const people = job.recipients.filter((r) => r.email || r.phone)
    if (people.length === 0) {
      await mark(job.id, 'skipped', 'Organisation has no recipients with an email or phone number')
      summary.skipped++
      continue
    }

    let delivered = 0
    const errors: string[] = []
    const emailed = new Set<string>()
    const texted = new Set<string>()

    for (const person of people) {
      const content = buildNotificationContent(job, person.name)

      if (person.email && emailConfigured() && !emailed.has(person.email.toLowerCase())) {
        emailed.add(person.email.toLowerCase())
        const result = await sendPlatformEmail(person.email, content)
        if (result.ok) delivered++
        else errors.push(`email ${person.email}: ${result.error}`)
      }

      const msisdn = person.phone ? toMpesaMsisdn(person.phone) : null
      if (msisdn && smsConfigured() && !texted.has(msisdn)) {
        texted.add(msisdn)
        const result = await sendPlatformSms(`+${msisdn}`, content.sms)
        if (result.ok) delivered++
        else errors.push(`sms +${msisdn}: ${result.error}`)
      }
    }

    if (delivered > 0) {
      await mark(job.id, 'sent', errors.length ? `Partly delivered: ${errors.join('; ')}` : undefined)
      summary.sent++
    } else if (errors.length > 0) {
      await mark(job.id, 'failed', errors.join('; '))
      summary.failed++
    } else {
      await mark(job.id, 'skipped', 'No configured channel could reach any recipient')
      summary.skipped++
    }
  }

  return summary
}
