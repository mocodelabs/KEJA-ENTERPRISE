import Link from 'next/link'
import { requireUser } from '@/lib/session'
import { PageHeader } from '@/components/dashboard/page-header'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import { formatDate, formatMoney } from '@/lib/utils'
import type { AdminInvoice, AdminOverview } from '@/lib/platformAdmin'

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'good' | 'bad' }) {
  return (
    <Card>
      <CardContent className="pt-5">
        <p className="text-sm text-slate-500">{label}</p>
        <p className={`mt-1 text-2xl font-semibold ${tone === 'bad' ? 'text-red-700' : tone === 'good' ? 'text-emerald-700' : 'text-slate-900'}`}>
          {value}
        </p>
        {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
      </CardContent>
    </Card>
  )
}

export default async function AdminOverviewPage() {
  const { supabase } = await requireUser()

  const [{ data: overviewData }, { data: overdueData }, { data: paidData }] = await Promise.all([
    supabase.rpc('admin_billing_overview'),
    supabase.rpc('admin_list_invoices', { p_status: 'overdue', p_limit: 8, p_offset: 0 }),
    supabase.rpc('admin_list_invoices', { p_status: 'paid', p_limit: 8, p_offset: 0 }),
  ])

  const o = overviewData as unknown as AdminOverview
  const overdue = (overdueData as unknown as { rows: AdminInvoice[] }).rows
  const paid = (paidData as unknown as { rows: AdminInvoice[] }).rows
  const today = new Date().toISOString().slice(0, 10)

  return (
    <div>
      <PageHeader title="Billing overview" description="Everything KEJA Enterprise is owed, collected and at risk." />

      {o.billing_starts_on > today && (
        <p className="mb-6 rounded-md bg-sky-50 p-3 text-sm text-sky-900">
          Billing starts on {formatDate(o.billing_starts_on)} — nobody is invoiced before then. Change it under Settings.
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Collected this month" value={formatMoney(o.collected_this_month)} hint={`${formatMoney(o.collected_all_time)} all time`} tone="good" />
        <Stat label="Estimated monthly revenue" value={formatMoney(o.estimated_monthly)} hint={`${o.billable_tenants} billable tenants across ${o.orgs_billable} organisations`} />
        <Stat label="Outstanding" value={formatMoney(o.outstanding)} hint={`${o.outstanding_count} unpaid invoice${o.outstanding_count === 1 ? '' : 's'}`} />
        <Stat label="Overdue" value={formatMoney(o.overdue)} hint={`${o.overdue_count} overdue · ${o.suspended_orgs} account${o.suspended_orgs === 1 ? '' : 's'} suspended`} tone={o.overdue_count > 0 ? 'bad' : undefined} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Organisations" value={String(o.orgs_total)} hint={`${o.orgs_exempt} exempt (demo / complimentary)`} />
        <Stat label="Notifications waiting" value={String(o.notifications_pending)} hint="Sent daily at 09:00 Kenya time" />
        <Stat label="Notifications failed" value={String(o.notifications_failed)} tone={o.notifications_failed > 0 ? 'bad' : undefined} hint={o.notifications_failed > 0 ? 'See the Notifications tab' : 'All good'} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Needs attention</CardTitle>
            <CardDescription>Invoices past their due date.</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Organisation</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Due</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overdue.length === 0 && <TableEmpty colSpan={3}>Nothing overdue.</TableEmpty>}
                {overdue.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="font-medium">{i.org_name}</TableCell>
                    <TableCell>{formatMoney(i.amount)}</TableCell>
                    <TableCell>
                      <Badge variant="danger">{formatDate(i.due_date)}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Link href="/admin/invoices?status=overdue" className="mt-3 inline-block text-sm text-violet-700 hover:underline">
              All overdue invoices →
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent payments</CardTitle>
            <CardDescription>Latest paid invoices.</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Organisation</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Receipt</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paid.length === 0 && <TableEmpty colSpan={3}>No payments yet.</TableEmpty>}
                {paid.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="font-medium">{i.org_name}</TableCell>
                    <TableCell>{formatMoney(i.amount)}</TableCell>
                    <TableCell className="text-xs text-slate-500">
                      {i.paid_receipt ?? '—'}
                      {i.paid_at ? ` · ${formatDate(i.paid_at)}` : ''}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Link href="/admin/invoices?status=paid" className="mt-3 inline-block text-sm text-violet-700 hover:underline">
              All paid invoices →
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
