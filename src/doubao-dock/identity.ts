/** Never use a rounded numeric ID to identify or merge account sessions. */
export function parseUserId(value: unknown): string | undefined {
  if (typeof value === 'string') return value.length ? value : undefined
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined
}

export function cookiePairs(cookie: string): Map<string, string> {
  const pairs = new Map<string, string>()
  for (const pair of cookie.split(';')) {
    const at = pair.indexOf('=')
    if (at > 0) pairs.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim())
  }
  return pairs
}

export function sessionIdCookie(cookie: string): string {
  const pairs = cookiePairs(cookie)
  return pairs.get('sessionid') || pairs.get('sessionid_ss') || ''
}
