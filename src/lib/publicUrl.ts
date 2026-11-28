import { headers } from 'next/headers'

/**
 * The public base URL of the app (no trailing slash): APP_URL when set (the canonical address, so a URL registered
 * with Safaricom doesn't depend on which deployment URL the admin happened to be browsing), otherwise the address of
 * the current request.
 */
export async function publicBaseUrl() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '')

  const headersList = await headers()
  const host = headersList.get('x-forwarded-host') ?? headersList.get('host') ?? 'localhost:3000'
  const proto = headersList.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  return `${proto}://${host}`
}

/** Safaricom only calls public HTTPS addresses. */
export function isPublicHttps(url: string) {
  return url.startsWith('https://') && !/\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(url)
}
