import { requireUser } from '@/lib/session'
import { PageHeader } from '@/components/dashboard/page-header'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import { ActionForm } from '@/components/admin/action-form'
import { addPlatformAdmin, generateInvoicesNow, removePlatformAdmin, updateBillingSettings } from '@/lib/actions/platformAdmin'
import { formatDate } from '@/lib/utils'
import type { AdminAction, AdminAdmin } from '@/lib/platformAdmin'

export default async function AdminSettingsPage() {
  const { supabase, user } = await requireUser()

  const [{ data: settings }, { data: adminsData }, { data: actionsData }] = await Promise.all([
    supabase.from('platform_billing_settings').select('*').single(),
    supabase.rpc('admin_list_admins'),
    supabase.rpc('admin_list_actions', { p_limit: 30 }),
  ])
  const admins = adminsData as unknown as AdminAdmin[]
  const actions = actionsData as unknown as AdminAction[]

  const lastMonth = new Date()
  lastMonth.setUTCDate(1)
  lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1)
  const defaultMonth = lastMonth.toISOString().slice(0, 7)

  return (
    <div>
      <PageHeader title="Settings & activity" description="Rates, invoicing, who can use this admin area, and an audit trail of every change." />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Billing rates</CardTitle>
            <CardDescription>Applies to invoices created from now on; existing invoices keep the rate they were issued at.</CardDescription>
          </CardHeader>
          <CardContent>
            {settings && (
              <ActionForm action={updateBillingSettings} submitLabel="Save settings" variant="default" size="default" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="owner_rate">Landlord rate (KSh per tenant / month)</Label>
                  <Input id="owner_rate" name="owner_rate" type="number" min="0" step="0.01" required defaultValue={settings.owner_rate_per_tenant} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="manager_rate">Property manager rate (KSh per tenant / month)</Label>
                  <Input id="manager_rate" name="manager_rate" type="number" min="0" step="0.01" required defaultValue={settings.manager_rate_per_tenant} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="due_days">Days until an invoice is due</Label>
                  <Input id="due_days" name="due_days" type="number" min="0" step="1" required defaultValue={settings.invoice_due_days} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="suspend_after_days">Days overdue before suspension</Label>
                  <Input id="suspend_after_days" name="suspend_after_days" type="number" min="0" step="1" required defaultValue={settings.suspend_after_days} />
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="billing_starts_on">Billing starts on (first billed month begins)</Label>
                  <Input id="billing_starts_on" name="billing_starts_on" type="date" required defaultValue={settings.billing_starts_on} />
                </div>
              </ActionForm>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Create invoices now</CardTitle>
              <CardDescription>
                Normally automatic on the 1st. Use this to create a month&apos;s invoices early, or to catch up. Existing invoices are never duplicated.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ActionForm action={generateInvoicesNow} submitLabel="Create invoices" confirmText="Create invoices for that month for every billable organisation?">
                <Input name="month" type="month" required defaultValue={defaultMonth} className="w-44" />
              </ActionForm>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Platform admins</CardTitle>
              <CardDescription>People who can open this admin area. They need an existing KEJA account.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {admins.map((a) => (
                <div key={a.user_id} className="flex items-center justify-between gap-2 text-sm">
                  <span>
                    {a.email} <span className="text-xs text-slate-400">· since {formatDate(a.added_at)}</span>
                    {a.user_id === user.id && <span className="ml-1 text-xs text-violet-700">(you)</span>}
                  </span>
                  {a.user_id !== user.id && (
                    <ActionForm action={removePlatformAdmin} submitLabel="Remove" confirmText={`Remove ${a.email} as a platform admin?`}>
                      <Input type="hidden" name="user_id" value={a.user_id} />
                    </ActionForm>
                  )}
                </div>
              ))}
              <ActionForm action={addPlatformAdmin} submitLabel="Add admin" className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                <Input name="email" type="email" required placeholder="name@example.com" className="w-60" />
              </ActionForm>
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Activity log</CardTitle>
          <CardDescription>Every admin change, newest first.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {actions.length === 0 && <TableEmpty colSpan={5}>No admin activity yet.</TableEmpty>}
              {actions.map((a, index) => (
                <TableRow key={index}>
                  <TableCell className="whitespace-nowrap text-xs">{formatDate(a.created_at)}</TableCell>
                  <TableCell className="text-xs">{a.actor_email ?? '—'}</TableCell>
                  <TableCell className="font-medium">{a.action.replace(/_/g, ' ')}</TableCell>
                  <TableCell className="text-xs">{a.target ?? '—'}</TableCell>
                  <TableCell className="max-w-72 truncate text-xs text-slate-500">{a.details ? JSON.stringify(a.details) : ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
