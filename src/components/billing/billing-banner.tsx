import Link from 'next/link'
import { AlertTriangle, Receipt } from 'lucide-react'
import { formatDate, formatMoney, cn } from '@/lib/utils'

export type OrgBillingStatus = {
  exempt: boolean
  suspended: boolean
  pending_count: number
  pending_amount: number
  next_due_date: string | null
  overdue_count: number
  suspends_on: string | null
}

/** Site-wide notice about the organisation's KEJA bill: due soon, overdue, or suspended. */
export function BillingBanner({ status }: { status: OrgBillingStatus | null }) {
  if (!status || status.exempt || status.pending_count === 0) return null

  const amount = formatMoney(Number(status.pending_amount))
  let tone: 'info' | 'warn' | 'danger'
  let message: string

  if (status.suspended) {
    tone = 'danger'
    message = `Your account is suspended because a KEJA Enterprise bill of ${amount} is overdue. You can still view everything, but changes are paused until it's paid.`
  } else if (status.overdue_count > 0) {
    tone = 'danger'
    message = `Your KEJA Enterprise bill of ${amount} is overdue.${
      status.suspends_on ? ` Pay before ${formatDate(status.suspends_on)} to avoid your account being suspended.` : ''
    }`
  } else {
    tone = status.next_due_date ? 'warn' : 'info'
    message = `Your KEJA Enterprise bill of ${amount} is due${status.next_due_date ? ` on ${formatDate(status.next_due_date)}` : ''}.`
  }

  const Icon = tone === 'info' ? Receipt : AlertTriangle

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-2 text-center text-sm print:hidden',
        tone === 'danger' && 'bg-red-600 text-white',
        tone === 'warn' && 'bg-amber-100 text-amber-900',
        tone === 'info' && 'bg-sky-100 text-sky-900'
      )}
    >
      <span className="flex items-center gap-1.5">
        <Icon className="h-4 w-4 shrink-0" />
        {message}
      </span>
      <Link href="/settings/billing" className="font-semibold underline underline-offset-2">
        Pay now →
      </Link>
    </div>
  )
}
