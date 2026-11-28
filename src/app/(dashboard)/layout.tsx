import { requireActiveOrg } from '@/lib/session'
import { Sidebar } from '@/components/dashboard/sidebar'
import { Topbar } from '@/components/dashboard/topbar'
import { DemoBanner } from '@/components/dashboard/demo-banner'
import { BillingBanner, type OrgBillingStatus } from '@/components/billing/billing-banner'
import { isDemoUser } from '@/lib/demo'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { supabase, user, memberships, active } = await requireActiveOrg()

  const [{ data: billing }, { data: isPlatformAdmin }] = await Promise.all([
    supabase.rpc('get_org_billing_status', { p_org_id: active.org_id }),
    supabase.rpc('is_platform_admin'),
  ])

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50 print:block print:h-auto print:overflow-visible">
      <Sidebar orgType={active.organization.org_type} />
      <div className="flex flex-1 flex-col overflow-hidden print:block print:overflow-visible">
        {isDemoUser(user.email) && <DemoBanner />}
        <BillingBanner status={billing as OrgBillingStatus | null} />
        <Topbar memberships={memberships} active={active} userEmail={user.email ?? ''} isPlatformAdmin={Boolean(isPlatformAdmin)} />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 print:overflow-visible print:p-0">{children}</main>
      </div>
    </div>
  )
}
