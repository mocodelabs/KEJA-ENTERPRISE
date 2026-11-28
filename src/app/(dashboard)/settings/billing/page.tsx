import { requireActiveOrg } from '@/lib/session'
import { PageHeader } from '@/components/dashboard/page-header'
import { Pagination } from '@/components/dashboard/pagination'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import { SettingsTabs } from '@/components/settings/settings-tabs'
import { PayInvoiceForm } from '@/components/billing/pay-invoice-form'
import { getPlatformPaymentProvider } from '@/lib/services/platformPayments'
import { PAGE_SIZE, parsePage, getPageRange, getTotalPages } from '@/lib/pagination'
import { formatDate, formatMoney } from '@/lib/utils'

const BILLING_ROLES = ['owner', 'admin', 'accountant']

export default async function BillingSettingsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { page: pageParam } = await searchParams
  const { supabase, active } = await requireActiveOrg()
  const org = active.organization
  const canView = BILLING_ROLES.includes(active.role)

  const header = (
    <>
      <PageHeader title="Settings" description="Your KEJA Enterprise plan and bills." />
      <SettingsTabs />
    </>
  )

  if (!canView) {
    return (
      <div>
        {header}
        <Card>
          <CardContent className="pt-6 text-sm text-slate-600">
            Billing is visible to owners, admins and accountants. Ask one of them if you need to see or pay a bill.
          </CardContent>
        </Card>
      </div>
    )
  }

  const page = parsePage(pageParam)
  const [from, to] = getPageRange(page)

  const [{ data: settings }, { count: tenantCount }, { data: invoices, count: invoiceCount }] = await Promise.all([
    supabase.from('platform_billing_settings').select('*').single(),
    supabase.from('tenants').select('id', { count: 'exact', head: true }).eq('org_id', active.org_id),
    supabase
      .from('platform_invoices')
      .select('*', { count: 'exact' })
      .eq('org_id', active.org_id)
      .order('period_start', { ascending: false })
      .range(from, to),
  ])

  const isLandlord = org.org_type === 'owner_direct'
  const rate = Number(isLandlord ? settings?.owner_rate_per_tenant : settings?.manager_rate_per_tenant) || 0
  const tenants = tenantCount ?? 0
  const today = new Date().toISOString().slice(0, 10)
  const billingStarted = settings ? settings.billing_starts_on <= today : true
  const provider = getPlatformPaymentProvider()

  return (
    <div>
      {header}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Your plan</CardTitle>
            <CardDescription>
              {isLandlord ? 'Landlord / direct owner account' : 'Property manager account'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 pt-0 text-sm">
            {org.billing_exempt ? (
              <p className="text-slate-600">This is a complimentary account — you won&apos;t be billed.</p>
            ) : (
              <>
                <p className="text-2xl font-semibold text-slate-900">
                  {formatMoney(rate)} <span className="text-sm font-normal text-slate-500">per tenant, per month</span>
                </p>
                <p className="text-slate-600">
                  You&apos;re billed monthly for the tenants registered on your account at the end of each month.
                </p>
                {settings && !billingStarted && (
                  <p className="rounded-md bg-sky-50 p-2 text-sky-900">
                    Billing begins on {formatDate(settings.billing_starts_on)}. You won&apos;t be charged before then.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>This month so far</CardTitle>
            <CardDescription>Updates as you add tenants.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 pt-0 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">Tenants registered</span>
              <span>{tenants}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Rate</span>
              <span>{formatMoney(rate)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2 font-medium text-slate-900">
              <span>{org.billing_exempt ? 'Estimated bill' : 'Estimated bill'}</span>
              <span>{org.billing_exempt ? formatMoney(0) : formatMoney(tenants * rate)}</span>
            </div>
            <p className="text-xs text-slate-400">Invoiced on the 1st of next month, due 7 days later.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>How you pay</CardTitle>
            <CardDescription>M-Pesa STK Push</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 pt-0 text-sm text-slate-600">
            <p>
              Press <b>Pay with M-Pesa</b> on an invoice and approve the prompt on your phone with your M-Pesa PIN. The
              invoice is marked paid automatically.
            </p>
            <p>If a bill stays unpaid for 7 days after its due date, the account becomes read-only until it&apos;s paid.</p>
            {!provider && (
              <p className="rounded-md bg-amber-50 p-2 text-amber-900">
                Online payment is being set up. To pay now, contact MoCode Labs on 0721 609 317.
              </p>
            )}
            {provider?.name === 'simulated' && (
              <p className="rounded-md bg-violet-50 p-2 text-violet-900">Test mode: payments here don&apos;t move real money.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Invoices</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Invoice</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Tenants</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Pay / receipt</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(invoices ?? []).length === 0 && (
                <TableEmpty colSpan={7}>
                  No bills yet.{' '}
                  {billingStarted
                    ? 'Your first one is created on the 1st of next month.'
                    : `Billing begins on ${settings ? formatDate(settings.billing_starts_on) : 'a later date'}.`}
                </TableEmpty>
              )}
              {(invoices ?? []).map((invoice) => {
                const overdue = invoice.status === 'pending' && invoice.due_date < today
                return (
                  <TableRow key={invoice.id}>
                    <TableCell className="font-medium">{invoice.invoice_no}</TableCell>
                    <TableCell>
                      {formatDate(invoice.period_start)} – {formatDate(invoice.period_end)}
                    </TableCell>
                    <TableCell>
                      {invoice.tenant_count} × {formatMoney(Number(invoice.rate_per_tenant))}
                    </TableCell>
                    <TableCell className="font-medium">{formatMoney(Number(invoice.amount))}</TableCell>
                    <TableCell>{formatDate(invoice.due_date)}</TableCell>
                    <TableCell>
                      {invoice.status === 'paid' && <Badge variant="success">Paid</Badge>}
                      {invoice.status === 'void' && <Badge>Void</Badge>}
                      {invoice.status === 'pending' && (
                        <Badge variant={overdue ? 'danger' : 'warning'}>{overdue ? 'Overdue' : 'Due'}</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      {invoice.status === 'pending' && (
                        <PayInvoiceForm
                          invoiceId={invoice.id}
                          amountLabel={formatMoney(Number(invoice.amount))}
                          defaultPhone={active.phone ?? ''}
                        />
                      )}
                      {invoice.status === 'paid' && (
                        <span className="text-xs text-slate-500">
                          {invoice.paid_receipt ? `M-Pesa ${invoice.paid_receipt}` : 'Paid'}
                          {invoice.paid_at ? ` · ${formatDate(invoice.paid_at)}` : ''}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          <div className="mt-4">
            <Pagination currentPage={page} totalPages={getTotalPages(invoiceCount, PAGE_SIZE)} basePath="/settings/billing" />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
