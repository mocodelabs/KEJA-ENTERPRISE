import { requireActiveOrg } from '@/lib/session'
import { isPublicHttps, publicBaseUrl } from '@/lib/publicUrl'
import { readDarajaC2bConfig, parseEnvironment } from '@/lib/services/darajaC2b'
import { C2bRegistration, type C2bRegistrationInfo } from '@/components/settings/c2b-registration'
import { PageHeader } from '@/components/dashboard/page-header'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { SettingsTabs } from '@/components/settings/settings-tabs'
import { PaymentGatewayForm } from '@/components/settings/payment-gateway-form'
import { PaymentGatewayList } from '@/components/settings/payment-gateway-list'
import { CopyableCode } from '@/components/settings/copyable-code'
import { RotateSecretButton } from '@/components/settings/rotate-secret-button'
import { summarizeGatewayConfig } from '@/lib/paymentProviders'
import type { Enums } from '@/lib/types/database'

export default async function PaymentGatewaySettingsPage() {
  const { supabase, active } = await requireActiveOrg()

  const { data: gateways } = await supabase
    .from('payment_gateways')
    .select('*')
    .eq('org_id', active.org_id)
    .order('created_at', { ascending: true })

  const origin = await publicBaseUrl()
  // Only owners/admins can read the secret (row-level security), so everyone else just sees a notice.
  const { data: webhookSecret } = await supabase
    .from('org_webhook_secrets')
    .select('secret')
    .eq('org_id', active.org_id)
    .maybeSingle()
  const webhookBase = webhookSecret ? `${origin}/api/webhooks` : null
  const hasMpesaGateway = (gateways ?? []).some((g) => g.provider === 'mpesa_paybill' || g.provider === 'mpesa_till')

  // Safaricom (C2B) registration: one card per Paybill/Till gateway, only for people who can see the secret.
  const c2bInfos: C2bRegistrationInfo[] = []
  if (webhookSecret) {
    const [{ data: registrations }, { data: tenantRows }] = await Promise.all([
      supabase.from('c2b_registrations').select('*').eq('org_id', active.org_id).order('created_at', { ascending: false }).limit(20),
      supabase.from('tenants').select('account_no, full_name').eq('org_id', active.org_id).order('account_no').limit(200),
    ])
    for (const gw of gateways ?? []) {
      if (gw.provider !== 'mpesa_paybill' && gw.provider !== 'mpesa_till') continue
      const config = (gw.config as Record<string, unknown>) ?? {}
      const parsed = readDarajaC2bConfig(gw.provider, config)
      const shortcode = String(config.paybill_number ?? config.till_number ?? '')
      c2bInfos.push({
        gatewayId: gw.id,
        label: gw.provider === 'mpesa_till' ? 'M-Pesa Till' : 'M-Pesa Paybill',
        shortcode,
        environment: parseEnvironment(config.environment),
        isActive: gw.is_active,
        missing: parsed.missing ?? [],
        publicHttps: isPublicHttps(origin),
        last: (() => {
          const row = (registrations ?? []).find((r) => r.shortcode === shortcode)
          return row ? { ...row, status: row.status === 'registered' ? ('registered' as const) : ('failed' as const) } : null
        })(),
        tenants: (tenantRows ?? []).map((t) => ({ account_no: t.account_no, name: t.full_name })),
      })
    }
  }
  const hasBankGateway = (gateways ?? []).some((g) => g.provider === 'bank_account')

  const existing: Partial<
    Record<
      Enums<'payment_provider'>,
      { display_name: string | null; values: Record<string, string>; secretsMasked: Record<string, string | null> }
    >
  > = {}
  for (const gw of gateways ?? []) {
    const { values, secretsMasked } = summarizeGatewayConfig(gw.provider, (gw.config as Record<string, unknown>) ?? {})
    existing[gw.provider] = { display_name: gw.display_name, values, secretsMasked }
  }

  return (
    <div>
      <PageHeader title="Settings" description="Payment gateways tenants and owners can pay you through." />
      <SettingsTabs />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Add / update a gateway</CardTitle>
            <CardDescription>
              Bank works with just account details. Paybill and Till work the same way, with optional Daraja API
              keys if you want to automate collection later.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PaymentGatewayForm existing={existing} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Configured gateways</CardTitle>
          </CardHeader>
          <CardContent>
            <PaymentGatewayList gateways={gateways ?? []} />
          </CardContent>
        </Card>
      </div>

      {c2bInfos.length > 0 && (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Connect to Safaricom (automatic Paybill payments)</CardTitle>
            <CardDescription>
              Tell Safaricom where to send each payment, using the Daraja keys you saved above. Do this once per
              environment: first in the sandbox to test, then again in production with your live keys. Tenants quote
              their <b>account number</b> (shown on their tenant page) when paying your Paybill.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {c2bInfos.map((info) => (
              <C2bRegistration key={info.gatewayId} info={info} />
            ))}
          </CardContent>
        </Card>
      )}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Automatic payments</CardTitle>
          <CardDescription>
            Register these URLs with your provider so a tenant&apos;s payment automatically records against their
            invoice and sends a receipt — no manual entry needed.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {webhookBase ? (
            <>
              <div className="flex flex-col gap-1.5">
                <p className="text-sm font-medium text-slate-700">M-Pesa (Paybill / Till) confirmation URL</p>
                <CopyableCode value={`${webhookBase}/c2b/${active.org_id}/${webhookSecret!.secret}`} />
                <p className="text-xs text-slate-400">
                  {hasMpesaGateway
                    ? 'Register this as your C2B Confirmation URL in the Daraja API portal.'
                    : 'Configure an M-Pesa Paybill or Till above first — this URL only accepts payments once one is active.'}
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <p className="text-sm font-medium text-slate-700">Bank payment notification URL</p>
                <CopyableCode value={`${webhookBase}/bank/${active.org_id}/${webhookSecret!.secret}`} />
                <p className="text-xs text-slate-400">
                  {hasBankGateway
                    ? "Generic endpoint — adapt it to your bank's actual callback format before going live (see the code comment in src/app/api/webhooks/bank/[orgId]/[secret]/route.ts)."
                    : 'Configure a bank account above first — this URL only accepts payments once one is active.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 p-3 text-xs text-amber-900">
                <p className="max-w-xl">
                  These URLs contain your organisation&apos;s private secret — it&apos;s what stops anyone else from posting fake
                  payments to your account, so keep them private. If one leaks, regenerate the secret and re-register the new URLs.
                </p>
                <RotateSecretButton />
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-500">
              Only owners and admins can see the automatic-payment URLs, because they contain a private secret.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
