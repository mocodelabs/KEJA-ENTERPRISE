import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, ShieldCheck } from 'lucide-react'
import { requireUser } from '@/lib/session'
import { AdminTabs } from '@/components/admin/admin-tabs'

/** MoCode Labs platform admin. Non-admins get a 404 (the database also refuses every admin_* call). */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { supabase, user } = await requireUser()
  const { data: isAdmin } = await supabase.rpc('is_platform_admin')
  if (!isAdmin) notFound()

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-800 bg-slate-900">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <span className="flex items-center gap-2 font-semibold text-white">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-violet-600">
              <ShieldCheck className="h-4 w-4 text-white" />
            </span>
            KEJA Enterprise <span className="font-normal text-slate-400">· Platform admin</span>
          </span>
          <div className="flex items-center gap-4 text-sm text-slate-300">
            <span className="hidden sm:inline">{user.email}</span>
            <Link href="/dashboard" className="flex items-center gap-1 hover:text-white">
              <ArrowLeft className="h-4 w-4" /> Back to my workspace
            </Link>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4 sm:p-6">
        <AdminTabs />
        {children}
      </main>
    </div>
  )
}
