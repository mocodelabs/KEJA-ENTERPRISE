'use client'

import { useActionState, useEffect } from 'react'
import { toast } from 'sonner'
import { CheckCircle2, CircleAlert } from 'lucide-react'
import { registerWithSafaricom, sendTestC2bPayment, type C2bActionState } from '@/lib/actions/c2b'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { formatDate } from '@/lib/utils'

export type C2bRegistrationInfo = {
  gatewayId: string
  label: string
  shortcode: string
  environment: 'sandbox' | 'production'
  isActive: boolean
  missing: string[]
  publicHttps: boolean
  last: { status: 'registered' | 'failed'; message: string | null; created_at: string; environment: string; api_version: string } | null
  tenants: { account_no: string; name: string }[]
}

function useToast(state: C2bActionState) {
  useEffect(() => {
    if (state?.error) toast.error(state.error, { duration: 10_000 })
    else if (state?.message) toast.success(state.message, { duration: 8_000 })
  }, [state])
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  const Icon = ok ? CheckCircle2 : CircleAlert
  return (
    <li className={`flex items-start gap-2 text-sm ${ok ? 'text-slate-600' : 'text-amber-800'}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${ok ? 'text-emerald-600' : 'text-amber-600'}`} />
      <span>{children}</span>
    </li>
  )
}

export function C2bRegistration({ info }: { info: C2bRegistrationInfo }) {
  const [registerState, registerAction, registering] = useActionState(registerWithSafaricom, null)
  const [testState, testAction, testing] = useActionState(sendTestC2bPayment, null)
  useToast(registerState)
  useToast(testState)

  const keysReady = info.missing.length === 0
  const ready = keysReady && info.publicHttps && info.isActive
  const sandbox = info.environment === 'sandbox'

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-slate-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-slate-900">
          {info.label} <span className="text-slate-500">· {info.shortcode || 'no number saved'}</span>
        </p>
        <Badge variant={sandbox ? 'warning' : 'success'}>{sandbox ? 'Sandbox (testing)' : 'Production (real money)'}</Badge>
      </div>

      <ul className="flex flex-col gap-1.5">
        <Check ok={keysReady}>
          {keysReady ? 'Daraja keys saved.' : `Still needed under "Add / update a gateway": ${info.missing.join(', ')}.`}
        </Check>
        <Check ok={info.isActive}>{info.isActive ? 'Gateway is active.' : 'This gateway is switched off — activate it in the list so payments are accepted.'}</Check>
        <Check ok={info.publicHttps}>
          {info.publicHttps
            ? 'This site has a public HTTPS address Safaricom can reach.'
            : 'Safaricom needs a public HTTPS address — open KEJA from your live site, not localhost.'}
        </Check>
      </ul>

      <form action={registerAction} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="gateway_id" value={info.gatewayId} />
        <div className="flex flex-col gap-1">
          <Label htmlFor={`version-${info.gatewayId}`} className="text-xs text-slate-500">
            Registration version
          </Label>
          <Select id={`version-${info.gatewayId}`} name="version" defaultValue="v2" className="h-9 w-72">
            <option value="v2">v2 — newer (Safaricom hides customers&apos; phone numbers)</option>
            <option value="v1">v1 — older (may show the real phone number)</option>
          </Select>
        </div>
        <Button type="submit" disabled={!ready || registering}>
          {registering ? 'Contacting Safaricom…' : 'Register with Safaricom'}
        </Button>
      </form>

      {info.last && (
        <p className={`text-xs ${info.last.status === 'registered' ? 'text-emerald-700' : 'text-red-600'}`}>
          Last attempt {formatDate(info.last.created_at)} ({info.last.environment}, {info.last.api_version}):{' '}
          {info.last.status === 'registered' ? 'registered ✓' : `failed — ${info.last.message ?? 'unknown error'}`}
        </p>
      )}

      {sandbox && (
        <form action={testAction} className="flex flex-col gap-2 border-t border-slate-100 pt-4">
          <p className="text-sm font-medium text-slate-700">Try it: send a test payment</p>
          <p className="text-xs text-slate-500">
            Safaricom pretends a customer paid into your sandbox shortcode, quoting the account number you choose. If it
            works, the payment shows up on the Payments page with a receipt.
          </p>
          <input type="hidden" name="gateway_id" value={info.gatewayId} />
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor={`acct-${info.gatewayId}`} className="text-xs text-slate-500">
                Account number to quote
              </Label>
              <Select id={`acct-${info.gatewayId}`} name="account_no" className="h-9 w-64" defaultValue="">
                <option value="" disabled>
                  {info.tenants.length === 0 ? 'Add a tenant first' : 'Choose a tenant…'}
                </option>
                {info.tenants.map((t) => (
                  <option key={t.account_no} value={t.account_no}>
                    {t.account_no} — {t.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={`amt-${info.gatewayId}`} className="text-xs text-slate-500">
                Amount (KSh)
              </Label>
              <Input id={`amt-${info.gatewayId}`} name="amount" type="number" min="1" step="1" defaultValue="100" className="h-9 w-28" />
            </div>
            <Button type="submit" variant="outline" disabled={!keysReady || testing}>
              {testing ? 'Sending…' : 'Send test payment'}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
