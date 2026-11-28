'use client'

import { useActionState, useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  payPlatformInvoice,
  getPaymentAttemptStatus,
  simulatePlatformPayment,
  type AttemptStatus,
} from '@/lib/actions/platformBilling'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { SubmitButton } from '@/components/ui/submit-button'

const POLL_EVERY_MS = 3000
const GIVE_UP_AFTER_MS = 120_000

/** "Pay with M-Pesa" for one KEJA invoice: sends the STK Push, then watches for the confirmation. */
export function PayInvoiceForm({
  invoiceId,
  amountLabel,
  defaultPhone,
}: {
  invoiceId: string
  amountLabel: string
  defaultPhone: string
}) {
  const router = useRouter()
  const [state, formAction] = useActionState(payPlatformInvoice, null)
  const [polled, setPolled] = useState<{ attemptId: string; result: AttemptStatus } | null>(null)
  const [simError, setSimError] = useState<string | null>(null)
  const [simPending, startSimulation] = useTransition()
  const attemptId = state?.attemptId

  useEffect(() => {
    if (!attemptId) return

    const startedAt = Date.now()
    let stopped = false
    const timer = setInterval(async () => {
      if (stopped) return
      if (Date.now() - startedAt > GIVE_UP_AFTER_MS) {
        stopped = true
        clearInterval(timer)
        return
      }
      const result = await getPaymentAttemptStatus(attemptId)
      if (stopped || !result) return
      setPolled({ attemptId, result })
      if (result.status === 'succeeded' || result.status === 'failed') {
        stopped = true
        clearInterval(timer)
        if (result.status === 'succeeded') {
          toast.success(`Payment received${result.receipt ? ` — M-Pesa receipt ${result.receipt}` : ''}. Thank you!`)
          router.refresh()
        }
      }
    }, POLL_EVERY_MS)

    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [attemptId, router])

  const current = polled && polled.attemptId === attemptId ? polled.result : null
  const failed = current?.status === 'failed'
  const waiting = Boolean(attemptId) && !failed && current?.status !== 'succeeded'

  return (
    <div className="flex flex-col gap-2">
      <form action={formAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="invoice_id" value={invoiceId} />
        <div className="flex flex-col gap-1">
          <Label htmlFor={`phone-${invoiceId}`} className="text-xs text-slate-500">
            M-Pesa number
          </Label>
          <Input
            id={`phone-${invoiceId}`}
            name="phone"
            type="tel"
            inputMode="tel"
            required
            defaultValue={defaultPhone}
            placeholder="0712 345 678"
            className="h-9 w-44"
          />
        </div>
        <SubmitButton size="sm" pendingText="Sending prompt…" disabled={waiting}>
          Pay {amountLabel} with M-Pesa
        </SubmitButton>
      </form>

      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}

      {waiting && (
        <div className="flex flex-col gap-2 rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">
          <p>
            Check your phone — enter your M-Pesa PIN to approve <b>{amountLabel}</b>. This page updates by itself once the
            payment is confirmed.
          </p>
          {state?.simulated && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-emerald-800">Test mode — no real money moves.</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={simPending}
                onClick={() =>
                  startSimulation(async () => {
                    const result = await simulatePlatformPayment(attemptId!)
                    setSimError(result.error ?? null)
                  })
                }
              >
                {simPending ? 'Completing…' : 'Simulate payment'}
              </Button>
              {simError && <span className="text-xs text-red-600">{simError}</span>}
            </div>
          )}
        </div>
      )}

      {failed && (
        <p className="text-sm text-red-600">
          The payment didn&apos;t go through{current?.result_desc ? `: ${current.result_desc}` : '.'} You can try again.
        </p>
      )}
    </div>
  )
}
