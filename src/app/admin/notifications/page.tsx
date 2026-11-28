import { requireUser } from '@/lib/session'
import { PageHeader } from '@/components/dashboard/page-header'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import { ActionForm } from '@/components/admin/action-form'
import { retryNotification, sendNotificationsNow } from '@/lib/actions/platformAdmin'
import { emailConfigured, smsConfigured } from '@/lib/services/platformNotifications'
import { formatDate } from '@/lib/utils'
import { NOTIFICATION_KIND_LABELS, type AdminNotification } from '@/lib/platformAdmin'

function Status({ ok, label, hint }: { ok: boolean; label: string; hint: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-100 py-2 last:border-0">
      <div>
        <p className="text-sm font-medium text-slate-800">{label}</p>
        <p className="text-xs text-slate-400">{hint}</p>
      </div>
      <Badge variant={ok ? 'success' : 'warning'}>{ok ? 'Ready' : 'Not set up'}</Badge>
    </div>
  )
}

const variantFor = (status: AdminNotification['status']) =>
  status === 'sent' ? 'success' : status === 'failed' ? 'danger' : status === 'skipped' ? 'default' : 'warning'

export default async function AdminNotificationsPage() {
  const { supabase } = await requireUser()
  const { data } = await supabase.rpc('admin_list_notifications', { p_status: 'all', p_limit: 50 })
  const notifications = data as unknown as AdminNotification[]

  return (
    <div>
      <PageHeader
        title="Notifications"
        description="Bill, reminder, suspension and receipt messages sent to each organisation's owners, admins and accountants by email and SMS."
        action={
          <ActionForm action={sendNotificationsNow} submitLabel="Send pending now" pendingLabel="Sending…" variant="default" />
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Delivery setup</CardTitle>
            <CardDescription>Set these in Vercel → Settings → Environment Variables.</CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <Status ok={smsConfigured()} label="SMS (Africa's Talking)" hint="AFRICASTALKING_API_KEY, AFRICASTALKING_USERNAME" />
            <Status ok={emailConfigured()} label="Email (Resend)" hint="RESEND_API_KEY, RESEND_FROM_EMAIL" />
            <Status ok={Boolean(process.env.CRON_SECRET)} label="Daily schedule" hint="CRON_SECRET (Vercel runs it at 06:00 UTC)" />
            <Status ok={Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY)} label="Server key" hint="SUPABASE_SERVICE_ROLE_KEY" />
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Recent notifications</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Organisation</TableHead>
                  <TableHead>Invoice</TableHead>
                  <TableHead>Message</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {notifications.length === 0 && <TableEmpty colSpan={5}>Nothing yet — messages appear when bills are issued.</TableEmpty>}
                {notifications.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="font-medium">{n.org_name}</TableCell>
                    <TableCell className="text-xs">{n.invoice_no}</TableCell>
                    <TableCell>{NOTIFICATION_KIND_LABELS[n.kind] ?? n.kind}</TableCell>
                    <TableCell>
                      <Badge variant={variantFor(n.status)} className="capitalize">
                        {n.status}
                      </Badge>
                      <p className="mt-1 text-xs text-slate-400">
                        {n.sent_at ? `Sent ${formatDate(n.sent_at)}` : `Queued ${formatDate(n.created_at)}`}
                        {n.attempts > 1 ? ` · ${n.attempts} attempts` : ''}
                      </p>
                      {n.last_error && <p className="max-w-56 text-xs text-red-600">{n.last_error}</p>}
                    </TableCell>
                    <TableCell>
                      {(n.status === 'failed' || n.status === 'skipped') && (
                        <ActionForm action={retryNotification} submitLabel="Retry">
                          <Input type="hidden" name="id" value={n.id} />
                        </ActionForm>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
