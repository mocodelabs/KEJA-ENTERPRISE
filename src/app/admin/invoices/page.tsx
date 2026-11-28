import Link from 'next/link'
import { requireUser } from '@/lib/session'
import { PageHeader } from '@/components/dashboard/page-header'
import { Pagination } from '@/components/dashboard/pagination'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import { ActionForm } from '@/components/admin/action-form'
import { markInvoicePaid, voidInvoice, extendDueDate } from '@/lib/actions/platformAdmin'
import { PAGE_SIZE, parsePage, getPageRange, getTotalPages } from '@/lib/pagination'
import { formatDate, formatMoney, cn } from '@/lib/utils'
import { INVOICE_FILTERS, type AdminInvoice, type InvoiceFilter } from '@/lib/platformAdmin'

export default async function AdminInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; status?: string }>
}) {
  const { page: pageParam, status: statusParam } = await searchParams
  const status = (INVOICE_FILTERS as readonly string[]).includes(statusParam ?? '') ? (statusParam as InvoiceFilter) : 'all'
  const { supabase } = await requireUser()

  const page = parsePage(pageParam)
  const [from] = getPageRange(page)
  const { data } = await supabase.rpc('admin_list_invoices', { p_status: status, p_limit: PAGE_SIZE, p_offset: from })
  const { total, rows } = data as unknown as { total: number; rows: AdminInvoice[] }

  return (
    <div>
      <PageHeader title="Invoices" description="Every KEJA bill. Record payments made outside M-Pesa, void mistakes, or give more time." />

      <div className="mb-4 flex flex-wrap gap-2">
        {INVOICE_FILTERS.map((f) => (
          <Link
            key={f}
            href={f === 'all' ? '/admin/invoices' : `/admin/invoices?status=${f}`}
            className={cn(
              'rounded-full border px-3 py-1 text-sm capitalize',
              f === status ? 'border-violet-600 bg-violet-50 text-violet-700' : 'border-slate-200 text-slate-600 hover:bg-slate-100'
            )}
          >
            {f}
          </Link>
        ))}
      </div>

      <Card>
        <CardContent className="pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Invoice</TableHead>
                <TableHead>Organisation</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && <TableEmpty colSpan={7}>No invoices match.</TableEmpty>}
              {rows.map((i) => (
                <TableRow key={i.id}>
                  <TableCell className="font-medium">{i.invoice_no}</TableCell>
                  <TableCell>{i.org_name}</TableCell>
                  <TableCell className="text-xs">
                    {formatDate(i.period_start)} – {formatDate(i.period_end)}
                    <br />
                    <span className="text-slate-400">
                      {i.tenant_count} × {formatMoney(i.rate)}
                    </span>
                  </TableCell>
                  <TableCell className="font-medium">{formatMoney(i.amount)}</TableCell>
                  <TableCell>{formatDate(i.due_date)}</TableCell>
                  <TableCell>
                    {i.status === 'paid' && <Badge variant="success">Paid</Badge>}
                    {i.status === 'void' && <Badge>Void</Badge>}
                    {i.status === 'pending' && <Badge variant={i.overdue ? 'danger' : 'warning'}>{i.overdue ? 'Overdue' : 'Due'}</Badge>}
                    {i.status === 'paid' && (
                      <p className="mt-1 text-xs text-slate-500">
                        {i.paid_receipt}
                        {i.paid_at ? ` · ${formatDate(i.paid_at)}` : ''}
                      </p>
                    )}
                  </TableCell>
                  <TableCell>
                    {i.status === 'pending' && (
                      <div className="flex flex-col gap-2">
                        <ActionForm action={markInvoicePaid} submitLabel="Mark paid" variant="default">
                          <Input type="hidden" name="invoice_id" value={i.id} />
                          <Input name="reference" required placeholder="M-Pesa / bank ref" className="h-8 w-40" />
                        </ActionForm>
                        <ActionForm action={extendDueDate} submitLabel="Extend">
                          <Input type="hidden" name="invoice_id" value={i.id} />
                          <Input name="new_due" type="date" required defaultValue={i.due_date} className="h-8 w-40" />
                        </ActionForm>
                        <ActionForm
                          action={voidInvoice}
                          submitLabel="Void"
                          confirmText={`Void invoice ${i.invoice_no} (${formatMoney(i.amount)}) for ${i.org_name}? They will no longer owe it.`}
                        >
                          <Input type="hidden" name="invoice_id" value={i.id} />
                        </ActionForm>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4">
            <Pagination
              currentPage={page}
              totalPages={getTotalPages(total, PAGE_SIZE)}
              basePath="/admin/invoices"
              searchParams={{ status: status === 'all' ? undefined : status }}
            />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
