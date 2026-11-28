/**
 * How KEJA Enterprise (MoCode Labs) collects its own monthly bill: M-Pesa STK Push through
 * Safaricom's Daraja API. This is MoCode Labs' own M-Pesa account — separate from the per-organisation
 * Paybill/Till gateways in Settings, which are how an organisation collects rent from its tenants.
 *
 * Configuration (server environment variables):
 *   MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET  Daraja app credentials
 *   MPESA_SHORTCODE                            Paybill number (or the till's head-office/store number)
 *   MPESA_PASSKEY                              Lipa Na M-Pesa Online passkey
 *   MPESA_ENV                                  "production" for live money, anything else = Safaricom sandbox
 *   MPESA_TRANSACTION_TYPE                     "CustomerPayBillOnline" (default) or "CustomerBuyGoodsOnline" (Till)
 *   MPESA_PARTY_B                              Till number when using Buy Goods; defaults to MPESA_SHORTCODE
 *   BILLING_SIMULATE=true                      Test mode: no money moves; a "Simulate payment" button appears.
 *                                              Never enable on a deployment where real invoices are payable.
 */

export type StkPushRequest = {
  phone: string // 2547XXXXXXXX
  amount: number
  accountReference: string
  description: string
  callbackUrl: string
}

export type StkPushResponse = { merchantRequestId: string; checkoutRequestId: string }

export interface PlatformPaymentProvider {
  readonly name: 'daraja' | 'simulated'
  initiateStkPush(request: StkPushRequest): Promise<StkPushResponse>
}

/** Daraja timestamps are YYYYMMDDHHmmss in East Africa Time. */
export function darajaTimestamp(now = new Date()) {
  const eat = new Date(now.getTime() + 3 * 60 * 60 * 1000)
  return eat.toISOString().replace(/[-:T]/g, '').slice(0, 14)
}

type DarajaConfig = {
  consumerKey: string
  consumerSecret: string
  shortcode: string
  passkey: string
  production: boolean
  transactionType: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline'
  partyB: string
}

class DarajaProvider implements PlatformPaymentProvider {
  readonly name = 'daraja' as const

  constructor(private readonly config: DarajaConfig) {}

  private get baseUrl() {
    return this.config.production ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke'
  }

  private async accessToken(): Promise<string> {
    const credentials = Buffer.from(`${this.config.consumerKey}:${this.config.consumerSecret}`).toString('base64')
    const response = await fetch(`${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${credentials}` },
      signal: AbortSignal.timeout(20_000),
      cache: 'no-store',
    })
    if (!response.ok) throw new Error(`M-Pesa authentication failed (${response.status}).`)
    const body = (await response.json()) as { access_token?: string }
    if (!body.access_token) throw new Error('M-Pesa authentication failed.')
    return body.access_token
  }

  async initiateStkPush(request: StkPushRequest): Promise<StkPushResponse> {
    const token = await this.accessToken()
    const timestamp = darajaTimestamp()
    const password = Buffer.from(`${this.config.shortcode}${this.config.passkey}${timestamp}`).toString('base64')

    const response = await fetch(`${this.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: this.config.shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: this.config.transactionType,
        Amount: Math.round(request.amount),
        PartyA: request.phone,
        PartyB: this.config.partyB,
        PhoneNumber: request.phone,
        CallBackURL: request.callbackUrl,
        AccountReference: request.accountReference.slice(0, 12),
        TransactionDesc: request.description.slice(0, 13),
      }),
      signal: AbortSignal.timeout(30_000),
      cache: 'no-store',
    })

    const body = (await response.json().catch(() => ({}))) as {
      MerchantRequestID?: string
      CheckoutRequestID?: string
      ResponseCode?: string
      ResponseDescription?: string
      errorMessage?: string
    }

    if (!response.ok || body.ResponseCode !== '0' || !body.CheckoutRequestID) {
      throw new Error(body.errorMessage || body.ResponseDescription || `M-Pesa could not start the payment (${response.status}).`)
    }
    return { merchantRequestId: body.MerchantRequestID ?? '', checkoutRequestId: body.CheckoutRequestID }
  }
}

/** Test mode only: hands back fake ids; the UI then offers a "Simulate payment" button. */
class SimulatedProvider implements PlatformPaymentProvider {
  readonly name = 'simulated' as const

  async initiateStkPush(): Promise<StkPushResponse> {
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    return { merchantRequestId: `SIM-MR-${id}`, checkoutRequestId: `SIM-CO-${id}` }
  }
}

/** The provider to use right now, or null when online payment isn't configured. */
export function getPlatformPaymentProvider(): PlatformPaymentProvider | null {
  const consumerKey = process.env.MPESA_CONSUMER_KEY
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET
  const shortcode = process.env.MPESA_SHORTCODE
  const passkey = process.env.MPESA_PASSKEY

  if (consumerKey && consumerSecret && shortcode && passkey) {
    const buyGoods = process.env.MPESA_TRANSACTION_TYPE === 'CustomerBuyGoodsOnline'
    return new DarajaProvider({
      consumerKey,
      consumerSecret,
      shortcode,
      passkey,
      production: process.env.MPESA_ENV === 'production',
      transactionType: buyGoods ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
      partyB: process.env.MPESA_PARTY_B || shortcode,
    })
  }

  if (process.env.BILLING_SIMULATE === 'true') return new SimulatedProvider()
  return null
}
