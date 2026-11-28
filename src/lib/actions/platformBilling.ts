'use server'

import { headers } from 'next/headers'
import { requireActiveOrg } from '@/lib/session'
import { createServiceClient } from '@/lib/supabase/service'
import { toMpesaMsisdn } from '@/lib/kenyaPhone'
import { getPlatformPaymentProvider } from '@/lib/services/platformPayments'

export type PayInvoiceState = { error?: string; attemptId?: string; simulated?: boolean } | null
export type AttemptStatus = { status: 'initiated' | 'pending' | 'succeeded' | 'failed'; result_desc: string | null; receipt: string | null }

/** Roles that may see and pay the organisation's KEJA bill (matches the invoices RLS policy). */
const BILLING_ROLES = ['owner', 'admin', 'accountant']

function serviceClientOrNull() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY ? createServiceClient() : null
}

async function requestOrigin() {
  const headersList = await headers()
  const host = headersList.get('x-forwarded-host') ?? headersList.get('host') ?? 'localhost:3000'
  const proto = headersList.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  return `${proto}://${host}`
}

/** Starts an M-Pesa STK Push for one of the organisation's KEJA invoices. */
export async function payPlatformInvoice(_prev: PayInvoiceState, formData: FormData): Promise<PayInvoiceState> {
  const { supabase, active } = await requireActiveOrg()
  if (!BILLING_ROLES.includes(active.role)) {
    return { error: 'Only owners, admins and accountants can pay KEJA bills.' }
  }

  const msisdn = toMpesaMsisdn(String(formData.get('phone') ?? ''))
  if (!msisdn) return { error: 'Enter a valid Safaricom number, for example 0712 345 678.' }

  const provider = getPlatformPaymentProvider()
  if (!provider) {
    return { error: 'Online payment is not switched on yet. Please contact MoCode Labs on 0721 609 317 to pay your bill.' }
  }

  const service = serviceClientOrNull()
  if (!service) return { error: 'Billing is not fully configured on the server yet. Please contact MoCode Labs.' }

  // Read through the user's session so row-level security guarantees it's their own organisation's invoice.
  const { data: invoice } = await supabase
    .from('platform_invoices')
    .select('id, status')
    .eq('id', String(formData.get('invoice_id') ?? ''))
    .eq('org_id', active.org_id)
    .maybeSingle()
  if (!invoice) return { error: 'Invoice not found.' }
  if (invoice.status !== 'pending') return { error: 'This invoice has already been settled.' }

  const { data: begun, error: beginError } = await service.rpc('platform_begin_payment', {
    p_org_id: active.org_id,
    p_invoice_id: invoice.id,
    p_phone: msisdn,
    p_provider: provider.name,
  })
  if (beginError || !begun) return { error: beginError?.message ?? 'Could not start the payment.' }

  const attempt = begun as { attempt_id: string; token: string; amount: number; invoice_no: string }

  try {
    const response = await provider.initiateStkPush({
      phone: msisdn,
      amount: Number(attempt.amount),
      accountReference: attempt.invoice_no,
      description: 'KEJA bill',
      callbackUrl: `${await requestOrigin()}/api/webhooks/platform-billing/${attempt.token}`,
    })
    await service.rpc('platform_attach_checkout', {
      p_attempt_id: attempt.attempt_id,
      p_checkout_request_id: response.checkoutRequestId,
      p_merchant_request_id: response.merchantRequestId,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not reach M-Pesa.'
    await service.rpc('platform_fail_attempt', { p_attempt_id: attempt.attempt_id, p_desc: message })
    return { error: message }
  }

  return { attemptId: attempt.attempt_id, simulated: provider.name === 'simulated' }
}

/** Polled by the pay form while the customer completes the prompt on their phone. */
export async function getPaymentAttemptStatus(attemptId: string): Promise<AttemptStatus | null> {
  const { active } = await requireActiveOrg()
  if (!BILLING_ROLES.includes(active.role)) return null

  const service = serviceClientOrNull()
  if (!service) return null

  const { data } = await service.rpc('platform_attempt_status', { p_org_id: active.org_id, p_attempt_id: attemptId })
  return (data as AttemptStatus | null) ?? null
}

/** Test mode only (BILLING_SIMULATE=true): completes a pending attempt as if M-Pesa had confirmed it. */
export async function simulatePlatformPayment(attemptId: string): Promise<{ error?: string }> {
  const { active } = await requireActiveOrg()
  if (!BILLING_ROLES.includes(active.role)) return { error: 'Not allowed.' }
  if (getPlatformPaymentProvider()?.name !== 'simulated') return { error: 'Test payments are not enabled.' }

  const service = serviceClientOrNull()
  if (!service) return { error: 'Billing is not fully configured on the server yet.' }

  const { data: attempt } = await service
    .from('platform_payment_attempts')
    .select('callback_token, checkout_request_id, merchant_request_id, amount, phone')
    .eq('id', attemptId)
    .eq('org_id', active.org_id)
    .eq('status', 'pending')
    .maybeSingle()
  if (!attempt?.checkout_request_id) return { error: 'No pending payment to complete.' }

  const { error } = await service.rpc('platform_apply_mpesa_callback', {
    p_token: attempt.callback_token,
    p_payload: {
      Body: {
        stkCallback: {
          MerchantRequestID: attempt.merchant_request_id,
          CheckoutRequestID: attempt.checkout_request_id,
          ResultCode: 0,
          ResultDesc: 'Simulated payment',
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: Number(attempt.amount) },
              { Name: 'MpesaReceiptNumber', Value: `SIM${crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}` },
              { Name: 'PhoneNumber', Value: Number(attempt.phone) },
            ],
          },
        },
      },
    },
  })
  return error ? { error: error.message } : {}
}
