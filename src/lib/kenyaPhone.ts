/**
 * Normalises a Kenyan mobile number to the 2547XXXXXXXX / 2541XXXXXXXX format M-Pesa (Daraja) expects.
 * Accepts "0712 345 678", "+254712345678", "254712345678" or "712345678". Returns null if it isn't a
 * valid Safaricom-style number.
 */
export function toMpesaMsisdn(raw: string): string | null {
  const digits = raw.replace(/[^\d]/g, '')
  let msisdn: string
  if (digits.startsWith('254')) msisdn = digits
  else if (digits.startsWith('0')) msisdn = '254' + digits.slice(1)
  else msisdn = '254' + digits
  return /^254[17]\d{8}$/.test(msisdn) ? msisdn : null
}
