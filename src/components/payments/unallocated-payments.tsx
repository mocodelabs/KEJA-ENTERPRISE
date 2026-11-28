'use client'

import { useActionState, useEffect } from 'react'
import { toast } from 'sonner'
import { allocateC2bPayment } from '@/lib/actions/c2b'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { formatDate, formatMoney } from '@/lib/utils'

export type UnallocatedPayment = {
  id: string
  trans_id: string
  amount: number
  bill_ref: string | null
  payer_name: string | null
  status: 'unmatched' | 'no_invoice'
  created_at: string
}

function Row({ tx, invoices, currency }: { tx: UnallocatedPayment; invoices: { id: string; label: string }[]; currency: string }) {
  const [state, formAction, pending] = useActionState(allocateC2bPayment, null)

  useEffect(() => {
    if (state?.error) toast.error(state.error)
    else if (state?.message) toast.success(state.message)
  }, [state])

  return (
    <form action={formAction} className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 py-3 last:border-0">
      <input type="hidden" name="transaction_id" value={tx.id} />
      <div className="text-sm">
        <p className="font-medium text-slate-900">
          {formatMoney(tx.amount, currency)} <span className="font-normal text-slate-500">· {tx.trans_id}</span>
        </p>
        <p className="text-xs text-slate-500">
          {formatDate(tx.created_at)} · account typed: <b>{tx.bill_ref || '(none)'}</b>
          {tx.payer_name ? ` · ${tx.payer_name}` : ''}
          {tx.status === 'no_invoice' ? ' · matched a tenant with no open invoice' : ''}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select name="invoice_id" defaultValue="" required className="h-9 w-72">
          <option value="" disabled>
            Allocate to an invoice…
          </option>
          {invoices.map((i) => (
            <option key={i.id} value={i.id}>
              {i.label}
            </option>
          ))}
        </Select>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Allocating…' : 'Allocate'}
        </Button>
      </div>
    </form>
  )
}

export function UnallocatedPayments({
  transactions,
  invoices,
  currency,
}: {
  transactions: UnallocatedPayment[]
  invoices: { id: string; label: string }[]
  currency: string
}) {
  return (
    <div>
      {transactions.map((tx) => (
        <Row key={tx.id} tx={tx} invoices={invoices} currency={currency} />
      ))}
    </div>
  )
}
