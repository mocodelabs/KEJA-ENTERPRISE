import { requireUser } from '@/lib/session'
import { PageHeader } from '@/components/dashboard/page-header'
import { Pagination } from '@/components/dashboard/pagination'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import { ActionForm } from '@/components/admin/action-form'
import { setBillingExempt } from '@/lib/actions/platformAdmin'
import { PAGE_SIZE, parsePage, getPageRange, getTotalPages } from '@/lib/pagination'
import { formatDate, formatMoney } from '@/lib/utils'
import type { AdminOrganization } from '@/lib/platformAdmin'

export default async function AdminOrganisationsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { page: pageParam } = await searchParams
  const { supabase } = await requireUser()

  const page = parsePage(pageParam)
  const [from] = getPageRange(page)
  const { data } = await supabase.rpc('admin_list_organizations', { p_limit: PAGE_SIZE, p_offset: from })
  const { total, rows } = data as unknown as { total: number; rows: AdminOrganization[] }

  return (
    <div>
      <PageHeader title="Organisations" description={`${total} organisation${total === 1 ? '' : 's'} on the platform.`} />
      <Card>
        <CardContent className="pt-6">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Organisation</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Tenants</TableHead>
                <TableHead>Est. monthly</TableHead>
                <TableHead>Outstanding</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Billing</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && <TableEmpty colSpan={7}>No organisations yet.</TableEmpty>}
              {rows.map((org) => (
                <TableRow key={org.id}>
                  <TableCell>
                    <p className="font-medium text-slate-900">{org.name}</p>
                    <p className="text-xs text-slate-400">
                      {org.owner_email ?? 'no owner'} · joined {formatDate(org.created_at)}
                    </p>
                  </TableCell>
                  <TableCell>
                    <Badge variant={org.org_type === 'manager' ? 'info' : 'default'}>
                      {org.org_type === 'manager' ? 'Property manager' : 'Landlord'}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {org.tenants} <span className="text-xs text-slate-400">× {formatMoney(org.rate)}</span>
                  </TableCell>
                  <TableCell>{org.billing_exempt ? '—' : formatMoney(org.estimated_monthly)}</TableCell>
                  <TableCell className={org.outstanding > 0 ? 'font-medium text-amber-700' : ''}>
                    {org.outstanding > 0 ? formatMoney(org.outstanding) : '—'}
                  </TableCell>
                  <TableCell>
                    {org.billing_exempt ? (
                      <Badge variant="info">Exempt</Badge>
                    ) : org.suspended ? (
                      <Badge variant="danger">Suspended</Badge>
                    ) : (
                      <Badge variant="success">Active</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <ActionForm
                      action={setBillingExempt}
                      submitLabel={org.billing_exempt ? 'Bill again' : 'Make exempt'}
                      confirmText={
                        org.billing_exempt
                          ? `Start billing ${org.name} again?`
                          : `Exempt ${org.name} from billing? They will not be invoiced or suspended.`
                      }
                    >
                      <Input type="hidden" name="org_id" value={org.id} />
                      <Input type="hidden" name="exempt" value={org.billing_exempt ? 'false' : 'true'} />
                    </ActionForm>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4">
            <Pagination currentPage={page} totalPages={getTotalPages(total, PAGE_SIZE)} basePath="/admin/organisations" />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
