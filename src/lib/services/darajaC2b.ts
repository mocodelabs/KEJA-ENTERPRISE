/**
 * Daraja C2B (Customer to Business) client: registers an organisation's confirmation/validation URLs with
 * Safaricom and, in the sandbox only, simulates a customer payment so the flow can be tested without a phone.
 * This uses the organisation's OWN Daraja app credentials saved under Settings → Payment Gateways — it is separate
 * from KEJA's own STK Push billing account (platformPayments.ts).
 */

export type DarajaEnvironment = 'sandbox' | 'production'
export type C2bApiVersion = 'v1' | 'v2'

export type DarajaC2bConfig = {
  consumerKey: string
  consumerSecret: string
  shortcode: string
  environment: DarajaEnvironment
  kind: 'paybill' | 'till'
}

export class DarajaError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number
  ) {
    super(message)
    this.name = 'DarajaError'
  }
}

/** Anything other than "production"/"live" (including blank) is treated as the safe sandbox. */
export function parseEnvironment(value: unknown): DarajaEnvironment {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return v === 'production' || v === 'live' ? 'production' : 'sandbox'
}

/** Builds a C2B config from a saved mpesa_paybill / mpesa_till gateway; returns what's missing if incomplete. */
export function readDarajaC2bConfig(
  provider: 'mpesa_paybill' | 'mpesa_till',
  config: Record<string, unknown>
): { config: DarajaC2bConfig; missing?: undefined } | { config?: undefined; missing: string[] } {
  const str = (key: string) => (typeof config[key] === 'string' ? (config[key] as string).trim() : '')
  const kind = provider === 'mpesa_till' ? 'till' : 'paybill'
  const shortcode = str(kind === 'till' ? 'till_number' : 'paybill_number')
  const consumerKey = str('consumer_key')
  const consumerSecret = str('consumer_secret')

  const missing: string[] = []
  if (!shortcode) missing.push(kind === 'till' ? 'Till number' : 'Paybill number')
  if (!consumerKey) missing.push('Daraja Consumer key')
  if (!consumerSecret) missing.push('Daraja Consumer secret')
  if (missing.length > 0) return { missing }

  return { config: { consumerKey, consumerSecret, shortcode, environment: parseEnvironment(config.environment), kind } }
}

export function darajaBaseUrl(environment: DarajaEnvironment) {
  return environment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke'
}

async function accessToken(config: DarajaC2bConfig): Promise<string> {
  const credentials = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64')
  const response = await fetch(`${darajaBaseUrl(config.environment)}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${credentials}` },
    signal: AbortSignal.timeout(20_000),
    cache: 'no-store',
  })
  if (!response.ok) {
    throw new DarajaError(
      response.status === 400 || response.status === 401
        ? `Safaricom rejected your Daraja keys (${config.environment}). Check the Consumer key and secret belong to a ${config.environment} app.`
        : `Could not sign in to Safaricom (${response.status}).`,
      undefined,
      response.status
    )
  }
  const body = (await response.json().catch(() => ({}))) as { access_token?: string }
  if (!body.access_token) throw new DarajaError('Safaricom did not return an access token.')
  return body.access_token
}

type DarajaResponse = {
  ResponseCode?: string
  ResponseDescription?: string
  ResponseDesc?: string
  OriginatorCoversationID?: string
  OriginatorConversationID?: string
  errorCode?: string
  errorMessage?: string
  requestId?: string
}

async function post(config: DarajaC2bConfig, path: string, payload: Record<string, unknown>): Promise<DarajaResponse> {
  const token = await accessToken(config)
  const response = await fetch(`${darajaBaseUrl(config.environment)}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
    cache: 'no-store',
  })
  const body = (await response.json().catch(() => ({}))) as DarajaResponse

  const ok = response.ok && !body.errorCode && (body.ResponseCode === undefined || body.ResponseCode === '0' || body.ResponseCode === '00000000')
  if (!ok) {
    throw new DarajaError(
      body.errorMessage || body.ResponseDescription || body.ResponseDesc || `Safaricom returned an error (${response.status}).`,
      body.errorCode ?? body.ResponseCode,
      response.status
    )
  }
  return body
}

/**
 * Registers the confirmation and validation URLs for a shortcode. ResponseType "Completed" means: if the
 * validation URL can't be reached, accept the payment anyway (never lose a customer's money to our downtime).
 */
export async function registerC2bUrls(
  config: DarajaC2bConfig,
  opts: { version: C2bApiVersion; confirmationUrl: string; validationUrl: string }
) {
  const body = await post(config, `/mpesa/c2b/${opts.version}/registerurl`, {
    ShortCode: config.shortcode,
    ResponseType: 'Completed',
    ConfirmationURL: opts.confirmationUrl,
    ValidationURL: opts.validationUrl,
  })
  return { message: body.ResponseDescription ?? body.ResponseDesc ?? 'Registered', conversationId: body.OriginatorCoversationID ?? body.OriginatorConversationID }
}

/** Sandbox only — Safaricom has no simulate endpoint in production. Sends a fake customer payment. */
export const SANDBOX_TEST_MSISDN = '254708374149'

export async function simulateC2bPayment(config: DarajaC2bConfig, opts: { amount: number; billRef: string }) {
  if (config.environment !== 'sandbox') throw new DarajaError('Test payments only work in the sandbox. Real payments come from real customers.')

  const body = await post(config, '/mpesa/c2b/v1/simulate', {
    ShortCode: config.shortcode,
    CommandID: config.kind === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
    Amount: String(Math.round(opts.amount)),
    Msisdn: SANDBOX_TEST_MSISDN,
    BillRefNumber: opts.billRef,
  })
  return { message: body.ResponseDescription ?? body.ResponseDesc ?? 'Accepted' }
}

/** A friendlier explanation for the errors people most often hit when registering. */
export function explainRegistrationError(error: DarajaError): string {
  const text = `${error.message} ${error.code ?? ''}`.toLowerCase()
  if (text.includes('already') || text.includes('duplicate')) {
    return `${error.message} — Safaricom says URLs are already registered for this shortcode. Delete the existing ones (Daraja portal → your app → URL management, if your account has it, or ask Safaricom) and register again.`
  }
  if (text.includes('invalid shortcode') || text.includes('shortcode')) {
    return `${error.message} — check the shortcode matches the Daraja app: sandbox apps only work with the sandbox test shortcode shown in the Daraja portal, production apps only with your approved Paybill.`
  }
  if (text.includes('callback') || text.includes('url')) {
    return `${error.message} — Safaricom rejects URLs that are not public HTTPS or that contain words such as "mpesa" or "safaricom".`
  }
  return error.message
}
