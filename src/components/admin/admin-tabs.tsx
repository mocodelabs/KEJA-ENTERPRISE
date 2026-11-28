'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'

const TABS = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/organisations', label: 'Organisations' },
  { href: '/admin/invoices', label: 'Invoices' },
  { href: '/admin/notifications', label: 'Notifications' },
  { href: '/admin/settings', label: 'Settings & activity' },
]

export function AdminTabs() {
  const pathname = usePathname()

  return (
    <div className="mb-6 flex flex-wrap gap-1 border-b border-slate-200">
      {TABS.map((tab) => {
        const active = pathname === tab.href
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={cn(
              'rounded-t-md px-3 py-2 text-sm font-medium transition-colors',
              active ? 'border-b-2 border-violet-600 text-violet-700' : 'text-slate-500 hover:text-slate-900'
            )}
          >
            {tab.label}
          </Link>
        )
      })}
    </div>
  )
}
