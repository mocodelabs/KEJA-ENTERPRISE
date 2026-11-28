import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Safaricom Daraja STK Push callback for KEJA's own platform bills. The URL (with an unguessable
 * per-payment-attempt token) is sent to Daraja with each STK Push request, so there's nothing to
 * register in the Daraja portal. The database matches the token AND the CheckoutRequestID Daraja
 * returned to our server, requires the paid amount to cover the invoice, and is idempotent.
 *
 * Expected body: { Body: { stkCallback: { MerchantRequestID, CheckoutRequestID, ResultCode, ResultDesc,
 *   CallbackMetadata: { Item: [{ Name: "Amount", Value }, { Name: "MpesaReceiptNumber", Value }, ...] } } } }
 *
 * Daraja only needs a 200 acknowledgement, so everything except a missing server key returns one.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params

  const payload: unknown = await request.json().catch(() => null)
  if (!payload) return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' })

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error('[platform-billing] SUPABASE_SERVICE_ROLE_KEY is not set; cannot record payment callback')
    return NextResponse.json({ ResultCode: 1, ResultDesc: 'Server not configured' }, { status: 500 })
  }

  const supabase = createServiceClient()
  const { data, error } = await supabase.rpc('platform_apply_mpesa_callback', {
    p_token: token,
    p_payload: payload as never,
  })
  if (error) console.error('[platform-billing] failed to apply callback:', error.message)
  else if (data !== 'ok' && data !== 'duplicate') console.warn('[platform-billing] callback not applied:', data)

  return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' })
}
