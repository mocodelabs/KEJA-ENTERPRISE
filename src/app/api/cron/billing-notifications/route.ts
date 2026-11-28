import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { createServiceClient } from '@/lib/supabase/service'
import { processPlatformNotifications } from '@/lib/services/platformNotifications'

/**
 * Daily job (vercel.json → crons) that sends the queued billing notifications. Vercel Cron calls this with
 * `Authorization: Bearer $CRON_SECRET`; anything else is refused. pg_cron queues the notifications at
 * 03:00 UTC (platform_enqueue_notifications) and this runs at 06:00 UTC.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 })
  }

  const given = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${secret}`)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return NextResponse.json({ error: 'SUPABASE_SERVICE_ROLE_KEY is not configured' }, { status: 503 })
  }

  try {
    const summary = await processPlatformNotifications(createServiceClient())
    return NextResponse.json({ ok: true, ...summary })
  } catch (error) {
    console.error('[billing-notifications] failed:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed' }, { status: 500 })
  }
}
