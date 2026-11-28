import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { verifyOrgWebhookSecret, webhookNotFound, webhookNotConfigured } from '@/lib/webhookAuth'
import { matchC2bPayer, type C2bLease } from '@/lib/services/c2bMatching'

/**
 * Safaricom C2B "Validation" URL: called BEFORE a payment is completed, but only if Safaricom has switched
 * external validation on for your shortcode (it is off by default). When it is on, this lets Safaricom refuse a
 * payment whose Account doesn't belong to any tenant (customer sees an error instead of paying into the void).
 * It records nothing — the confirmation URL does that. Rejection code C2B00012 = invalid account number.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ orgId: string; secret: string }> }) {
  const { orgId, secret } = await params
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return webhookNotConfigured('c2b-validate')
  const supabase = createServiceClient()
  if (!(await verifyOrgWebhookSecret(supabase, orgId, secret))) return webhookNotFound()

  const body = await request.json().catch(() => null)
  const billRef = body?.BillRefNumber ? String(body.BillRefNumber) : null
  const msisdn = body?.MSISDN ? String(body.MSISDN) : null

  const [{ data: tenants }, { data: leases }] = await Promise.all([
    supabase.from('tenants').select('id, phone, account_no').eq('org_id', orgId),
    supabase.from('leases').select('tenant_id, unit:units(unit_no)').eq('org_id', orgId).eq('status', 'active'),
  ])
  const activeLeases: C2bLease[] = (leases ?? []).map((l) => ({
    tenant_id: l.tenant_id,
    unit_no: (l.unit as { unit_no: string } | null)?.unit_no ?? null,
  }))

  const match = matchC2bPayer({ tenants: tenants ?? [], activeLeases, billRef, msisdn })
  return match
    ? NextResponse.json({ ResultCode: '0', ResultDesc: 'Accepted' })
    : NextResponse.json({ ResultCode: 'C2B00012', ResultDesc: 'Rejected' })
}
