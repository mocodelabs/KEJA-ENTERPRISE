'use server'

import { revalidatePath } from 'next/cache'
import { requireActiveOrg } from '@/lib/session'

/** Issues a new webhook secret for the active organisation; the old URLs stop working immediately. */
export async function rotateWebhookSecret(): Promise<{ error?: string }> {
  const { supabase, active } = await requireActiveOrg()

  const { error } = await supabase.rpc('rotate_org_webhook_secret', { p_org_id: active.org_id })
  if (error) return { error: error.message }

  revalidatePath('/settings/payments')
  return {}
}
