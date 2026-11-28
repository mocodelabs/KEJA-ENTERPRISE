import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { verifyOrgWebhookSecret, webhookNotFound, webhookNotConfigured } from '@/lib/webhookAuth'
import { recordPaymentAndSendReceipt, findOldestOpenInvoiceForTenant } from '@/lib/services/paymentsService'
import { matchC2bPayer, type C2bLease } from '@/lib/services/c2bMatching'
import type { TablesUpdate } from '@/lib/types/database'

/**
 * Safaricom Daraja C2B "Confirmation" webhook. Register this exact URL with Safaricom from Settings → Payment
 * Gateways ("Register with Safaricom"): https://<domain>/api/webhooks/c2b/{orgId}/{secret}. The {secret} is the
 * organisation's private webhook secret; a wrong or missing one gets a 404 before anything is read or recorded.
 * (Daraja rejects callback URLs containing words like "mpesa" or "safaricom", hence the neutral path.)
 *
 * Safaricom POSTs, for every payment:
 * { "TransactionType": "Pay Bill", "TransID": "RKTQDM7W6S", "TransTime": "20191122063845", "TransAmount": "10",
 *   "BusinessShortCode": "600638", "BillRefNumber": "1001", "MSISDN": "254708374149" | "<hashed>",
 *   "FirstName": "John", "MiddleName": "", "LastName": "Doe" }
 * and expects a 200 with { "ResultCode": 0, "ResultDesc": "..." } whatever we do with it (anything else makes
 * Safaricom retry), so we always acknowledge once the payload is parsed.
 *
 * Who paid: the "Account" the customer typed (BillRefNumber) is matched to a tenant's KEJA account number (or a
 * unique unit number); the phone number is only a fallback because newer Safaricom versions hash it (see
 * lib/services/c2bMatching.ts). Every payment is saved in c2b_transactions; ones we can't place on an open
 * invoice are left there as "unmatched"/"no_invoice" for manual allocation on the Payments page, never dropped.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ orgId: string; secret: string }> }) {
  const { orgId, secret } = await params
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return webhookNotConfigured('c2b')
  const supabase = createServiceClient()
  if (!(await verifyOrgWebhookSecret(supabase, orgId, secret))) return webhookNotFound()

  const body = await request.json().catch(() => null)
  const transId = body?.TransID ? String(body.TransID) : null
  const amount = body?.TransAmount ? Number(body.TransAmount) : null
  const msisdn = body?.MSISDN ? String(body.MSISDN) : null
  const billRef = body?.BillRefNumber ? String(body.BillRefNumber) : null
  const shortCode = body?.BusinessShortCode ? String(body.BusinessShortCode) : null

  if (!transId || !amount || Number.isNaN(amount)) {
    return NextResponse.json({ ResultCode: 1, ResultDesc: 'Rejected — unrecognized payload' })
  }

  // Only accept for an org with an active Paybill/Till gateway, matching the shortcode that was paid.
  const { data: gateways } = await supabase
    .from('payment_gateways')
    .select('provider, config')
    .eq('org_id', orgId)
    .in('provider', ['mpesa_paybill', 'mpesa_till'])
    .eq('is_active', true)

  const gateway = (gateways ?? []).find((g) => {
    const config = g.config as Record<string, unknown>
    const configuredCode = String(config.paybill_number ?? config.till_number ?? '')
    return !shortCode || !configuredCode || configuredCode === shortCode
  })
  if (!gateway) {
    return NextResponse.json({ ResultCode: 1, ResultDesc: 'Rejected — no matching gateway configured' })
  }

  // Idempotency: Safaricom retries confirmations that don't succeed fast enough.
  const { data: existing } = await supabase
    .from('c2b_transactions')
    .select('id, status')
    .eq('org_id', orgId)
    .eq('trans_id', transId)
    .maybeSingle()
  if (existing && existing.status !== 'received') {
    return NextResponse.json({ ResultCode: 0, ResultDesc: 'Already processed' })
  }

  const payerName = [body?.FirstName, body?.MiddleName, body?.LastName].filter(Boolean).join(' ') || null
  let logId = existing?.id
  if (!logId) {
    const { data: logged, error: logError } = await supabase
      .from('c2b_transactions')
      .insert({
        org_id: orgId,
        trans_id: transId,
        trans_time: body?.TransTime ? String(body.TransTime) : null,
        amount,
        bill_ref: billRef,
        msisdn,
        payer_name: payerName,
        shortcode: shortCode,
        raw: body,
      })
      .select('id')
      .single()
    if (logError || !logged) {
      console.error(`[c2b webhook] org ${orgId}: could not log txn ${transId}: ${logError?.message}`)
      return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' })
    }
    logId = logged.id
  }

  const setStatus = (patch: TablesUpdate<'c2b_transactions'>) => supabase.from('c2b_transactions').update(patch).eq('id', logId!)

  const [{ data: tenants }, { data: leases }] = await Promise.all([
    supabase.from('tenants').select('id, phone, account_no').eq('org_id', orgId),
    supabase.from('leases').select('tenant_id, unit:units(unit_no)').eq('org_id', orgId).eq('status', 'active'),
  ])
  const activeLeases: C2bLease[] = (leases ?? []).map((l) => ({
    tenant_id: l.tenant_id,
    unit_no: (l.unit as { unit_no: string } | null)?.unit_no ?? null,
  }))

  const match = matchC2bPayer({ tenants: tenants ?? [], activeLeases, billRef, msisdn })
  if (!match) {
    console.warn(`[c2b webhook] org ${orgId}: no tenant matches account "${billRef}" (txn ${transId})`)
    await setStatus({ status: 'unmatched' })
    return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' })
  }

  const invoice = await findOldestOpenInvoiceForTenant(supabase, orgId, match.tenantId)
  if (!invoice) {
    console.warn(`[c2b webhook] org ${orgId}: tenant ${match.tenantId} has no open invoice (txn ${transId})`)
    await setStatus({ status: 'no_invoice', tenant_id: match.tenantId, match_method: match.method })
    return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' })
  }

  const result = await recordPaymentAndSendReceipt(supabase, {
    orgId,
    invoiceId: invoice.id,
    amount,
    method: 'mpesa',
    reference: transId,
  })

  if (result.error || !result.payment) {
    console.error(`[c2b webhook] org ${orgId}: failed to record payment for txn ${transId}: ${result.error}`)
    // Left as "received": a retry from Safaricom will try again, and it's visible if it never succeeds.
    return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' })
  }

  await setStatus({ status: 'matched', tenant_id: match.tenantId, payment_id: result.payment.id, match_method: match.method })
  return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' })
}
