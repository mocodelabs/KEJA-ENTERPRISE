import { createHash } from 'node:crypto'

/**
 * Works out which tenant an incoming C2B (Paybill) payment belongs to.
 *
 * Safaricom's newer C2B version sends a hashed/masked phone number instead of the real one, so the payer is
 * identified mainly by the "Account" the customer typed (BillRefNumber): the tenant's KEJA account number
 * (e.g. 1001), or — as a convenience — their unit number when that identifies exactly one tenant. Phone
 * matching remains as a fallback for the older version, which sends the real number, and, best-effort, for
 * hashed numbers (we can't confirm Safaricom's exact hashing, so a hash is compared against SHA-256 of the
 * common phone formats and simply doesn't match if the scheme differs).
 */

export type C2bTenant = { id: string; phone: string; account_no: string | null }
export type C2bLease = { tenant_id: string; unit_no: string | null }
export type C2bMatchMethod = 'account_no' | 'unit_no' | 'phone' | 'phone_hash'
export type C2bMatch = { tenantId: string; method: C2bMatchMethod }

/** "t-1001", " 1001 " and "T1001" are all the same reference. */
export function normalizeRef(value: string | null | undefined) {
  return (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

const last9 = (raw: string) => raw.replace(/\D/g, '').slice(-9)
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

function phoneHashCandidates(phone: string) {
  const key = last9(phone)
  if (key.length < 9) return []
  return [`254${key}`, `+254${key}`, `0${key}`, key].map(sha256)
}

export function matchC2bPayer(input: {
  tenants: C2bTenant[]
  activeLeases: C2bLease[]
  billRef: string | null | undefined
  msisdn: string | null | undefined
}): C2bMatch | null {
  const { tenants, activeLeases } = input
  const ref = normalizeRef(input.billRef)

  if (ref) {
    const byAccount = tenants.filter((t) => normalizeRef(t.account_no) === ref)
    if (byAccount.length === 1) return { tenantId: byAccount[0].id, method: 'account_no' }

    const byUnit = [...new Set(activeLeases.filter((l) => normalizeRef(l.unit_no) === ref).map((l) => l.tenant_id))]
    if (byUnit.length === 1) return { tenantId: byUnit[0], method: 'unit_no' }
  }

  const msisdn = (input.msisdn ?? '').trim()
  if (/^[a-f0-9]{64}$/i.test(msisdn)) {
    const wanted = msisdn.toLowerCase()
    const byHash = tenants.filter((t) => phoneHashCandidates(t.phone).includes(wanted))
    if (byHash.length === 1) return { tenantId: byHash[0].id, method: 'phone_hash' }
  } else if (last9(msisdn).length === 9 && !/[*x]/i.test(msisdn)) {
    const key = last9(msisdn)
    const byPhone = tenants.filter((t) => last9(t.phone) === key)
    if (byPhone.length === 1) return { tenantId: byPhone[0].id, method: 'phone' }
  }

  return null
}

export const C2B_METHOD_LABELS: Record<C2bMatchMethod, string> = {
  account_no: 'account number',
  unit_no: 'unit number',
  phone: 'phone number',
  phone_hash: 'phone number (hashed)',
}
