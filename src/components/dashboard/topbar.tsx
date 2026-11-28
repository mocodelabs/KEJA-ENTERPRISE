import Link from 'next/link'
import { signOut } from '@/lib/actions/auth'
import { OrgSwitcher } from '@/components/dashboard/org-switcher'
import { MobileNav } from '@/components/dashboard/mobile-nav'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { OrgMembership } from '@/lib/session'
import { LogOut, Settings, ShieldCheck } from 'lucide-react'

export function Topbar({
  memberships,
  active,
  userEmail,
  isPlatformAdmin = false,
}: {
  memberships: OrgMembership[]
  active: OrgMembership
  userEmail: string
  isPlatformAdmin?: boolean
}) {
  return (
    <header className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-2 sm:px-4 print:hidden">
      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <MobileNav orgType={active.organization.org_type} />
        <OrgSwitcher memberships={memberships} activeOrgId={active.org_id} />
        <Badge variant="info" className="capitalize">
          {active.role}
        </Badge>
      </div>
      <div className="flex shrink-0 items-center gap-1 sm:gap-3">
        <span className="hidden text-sm text-slate-500 sm:inline">{userEmail}</span>
        {isPlatformAdmin && (
          <Link href="/admin" title="Platform admin">
            <Button type="button" variant="ghost" size="icon">
              <ShieldCheck className="h-4 w-4 text-violet-600" />
            </Button>
          </Link>
        )}
        <Link href="/settings/profile" title="Settings">
          <Button type="button" variant="ghost" size="icon">
            <Settings className="h-4 w-4" />
          </Button>
        </Link>
        <form action={signOut}>
          <Button type="submit" variant="ghost" size="sm" aria-label="Sign out">
            <LogOut className="h-4 w-4" />
            <span className="hidden sm:inline">Sign out</span>
          </Button>
        </form>
      </div>
    </header>
  )
}
