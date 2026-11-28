/** Shapes returned by the admin_* Postgres functions (supabase/migrations/20261129000000_*.sql). */

export type AdminOverview = {
  collected_this_month: number
  collected_all_time: number
  outstanding: number
  outstanding_count: number
  overdue: number
  overdue_count: number
  suspended_orgs: number
  orgs_total: number
  orgs_billable: number
  orgs_exempt: number
  billable_tenants: number
  estimated_monthly: number
  notifications_pending: number
  notifications_failed: number
  billing_starts_on: string
}

export type AdminOrganization = {
  id: string
  name: string
  org_type: 'manager' | 'owner_direct'
  billing_exempt: boolean
  created_at: string
  tenants: number
  rate: number
  estimated_monthly: number
  outstanding: number
  suspended: boolean
  owner_email: string | null
}

export type AdminInvoice = {
  id: string
  org_id: string
  org_name: string
  invoice_no: string
  period_start: string
  period_end: string
  tenant_count: number
  rate: number
  amount: number
  status: 'pending' | 'paid' | 'void'
  due_date: string
  overdue: boolean
  issued_at: string
  paid_at: string | null
  paid_receipt: string | null
}

export type AdminNotification = {
  id: string
  org_name: string
  invoice_no: string
  kind: string
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'skipped'
  attempts: number
  last_error: string | null
  created_at: string
  sent_at: string | null
}

export type AdminAction = {
  actor_email: string | null
  action: string
  target: string | null
  details: Record<string, unknown> | null
  created_at: string
}

export type AdminAdmin = { user_id: string; email: string; added_at: string }

export const INVOICE_FILTERS = ['all', 'pending', 'overdue', 'paid', 'void'] as const
export type InvoiceFilter = (typeof INVOICE_FILTERS)[number]

export const NOTIFICATION_KIND_LABELS: Record<string, string> = {
  invoice_issued: 'Bill issued',
  due_soon: 'Due soon',
  overdue: 'Overdue',
  suspended: 'Suspended',
  paid: 'Payment received',
}
