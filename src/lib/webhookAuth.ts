import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/types/database'

/**
 * Checks the per-organisation secret in a tenant-payment webhook URL (/api/webhooks/{c2b|bank}/{orgId}/{secret}).
 * Safaricom's C2B confirmation and bank notifications aren't signed, so a secret in the path is the
 * authentication. Needs a service-role client (the secrets table is not readable by anon).
 */
export async function verifyOrgWebhookSecret(supabase: SupabaseClient<Database>, orgId: string, secret: string) {
  const { data } = await supabase.from('org_webhook_secrets').select('secret').eq('org_id', orgId).maybeSingle()
  if (!data) return false

  const expected = Buffer.from(data.secret)
  const given = Buffer.from(secret)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/** Deliberately uninformative: don't reveal whether the organisation exists. */
export function webhookNotFound() {
  return NextResponse.json({ error: 'Not found' }, { status: 404 })
}

export function webhookNotConfigured(name: string) {
  console.error(`[${name} webhook] SUPABASE_SERVICE_ROLE_KEY is not set; cannot process callbacks`)
  return NextResponse.json({ error: 'Server not configured' }, { status: 500 })
}
