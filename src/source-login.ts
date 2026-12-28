import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { QoderCredential } from './qoder-credentials'
import type { QoderRegion } from './qoder-discovery'
import { traeRegionOfCredential, type TraeCredential } from './trae-discovery'

// Protocol reference: eghrhegpe/dsh-connect-qoder device-login.ts (MIT).
const QODER_LOGIN = {
  cn: { auth: 'https://qoder.cn', api: 'https://openapi.qoder.com.cn', client: '732aef47-9cf2-46a2-95fe-4cebb5d0d1fa' },
  global: { auth: 'https://qoder.com', api: 'https://openapi.qoder.sh', client: 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb' },
}
const REQUEST_TIMEOUT_MS = 10_000

export interface QoderLogin {
  region: QoderRegion
  verifier: string
  nonce: string
  machineID: string
  authUrl: string
}

export function startQoderLogin(region: QoderRegion, machineID: string = randomUUID()): QoderLogin {
  const product = QODER_LOGIN[region]
  const verifier = randomBytes(32).toString('base64url')
  const nonce = randomUUID()
  const query = new URLSearchParams({
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    challenge_method: 'S256', nonce, machine_id: machineID, client_id: product.client,
  })
  return { region, verifier, nonce, machineID, authUrl: `${product.auth}/device/selectAccounts?${query}` }
}

export function sourceExpiryMs(value: unknown): number {
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))) {
    const n = Number(value)
    return Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : 0
  }
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) && time > 0 ? time : 0
}

async function authRequest(url: string, init: RequestInit, fetchImpl: typeof fetch, pending = false): Promise<Record<string, unknown> | undefined> {
  let response: Response
  let text: string
  try {
    response = await fetchImpl(url, { ...init, redirect: 'error', signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    if (pending && response.status === 404) {
      await response.body?.cancel()
      return undefined
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`HTTP ${response.status}`)
    }
    text = await response.text()
  } catch (error) {
    // Poll URLs contain the PKCE verifier; fetch errors and JSON excerpts must stay private.
    const status = error instanceof Error && /^HTTP \d{3}$/.test(error.message) ? error.message : 'request failed'
    throw new Error(`Account authorization ${status}`)
  }
  if (pending && text.trim() === '') return undefined
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('Account authorization returned invalid JSON') }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Account authorization returned an invalid response')
  return value as Record<string, unknown>
}

function qoderToken(value: Record<string, unknown>, current: QoderCredential): QoderCredential {
  const token = value['token'] ?? value['device_token'] ?? value['access_token']
  if (typeof token !== 'string' || token.trim() === '') throw new Error('Qoder authorization returned no token')
  const user = typeof value['user'] === 'object' && value['user'] !== null && !Array.isArray(value['user'])
    ? value['user'] as Record<string, unknown>
    : {}
  const isNonBlankString = (field: unknown): field is string => typeof field === 'string' && field.trim() !== ''
  const ids = [value['user_id'], value['userId'], user['id']]
  const userID = ids.every(id => id == null) ? current.userID : ids.find(isNonBlankString)
  if (typeof userID !== 'string' || userID.trim() === '') throw new Error('Qoder authorization returned no account identity')
  const refreshToken = value['refresh_token'] ?? value['refreshToken']
  const name = [value['user_name'], value['userName'], user['name'], user['user_name'], user['userName'], user['username'], value['name'], value['username']]
    .find(isNonBlankString)
  const email = [value['email'], value['user_email'], user['email'], user['user_email']].find(isNonBlankString)
  const ttl = value['expires_in']
  const expiresIn = typeof ttl === 'number' || typeof ttl === 'string' ? Number(ttl) : 0
  const expiresAtMs = sourceExpiryMs(value['expires_at'] ?? value['expiresAt'])
    || (Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : 0)
  return {
    ...current, token, userID,
    name: name ?? current.name,
    email: email ?? current.email,
    expiresAtMs,
    ...(typeof refreshToken === 'string' && refreshToken !== '' ? { refreshToken } : {}),
    refreshExpiresAtMs: sourceExpiryMs(value['refresh_token_expires_at'] ?? value['refreshTokenExpiresAt']) || current.refreshExpiresAtMs,
  }
}

export async function pollQoderLogin(session: QoderLogin, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<QoderCredential | undefined> {
  const query = new URLSearchParams({ nonce: session.nonce, verifier: session.verifier, challenge_method: 'S256' })
  const value = await authRequest(`${QODER_LOGIN[session.region].api}/api/v1/deviceToken/poll?${query}`, {
    headers: { Accept: 'application/json' }, signal,
  }, fetchImpl, true)
  if (!value || !(value['token'] ?? value['device_token'] ?? value['access_token'])) return undefined
  return qoderToken(value, { region: session.region, machineID: session.machineID, userID: '', name: '', email: '', token: '', expiresAtMs: 0 })
}

export async function refreshQoderSignIn(credential: QoderCredential, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<QoderCredential> {
  if (!credential.refreshToken || !credential.machineID) throw new Error('Qoder sign-in needs browser authorization')
  const value = await authRequest(`${QODER_LOGIN[credential.region].api}/api/v1/deviceToken/refresh`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ refresh_token: credential.refreshToken, machine_id: credential.machineID }),
  }, fetchImpl)
  const renewed = qoderToken(value!, credential)
  if (new Date(renewed.expiresAtMs).getTime() > Date.now()) return renewed
  throw new Error('Qoder renewal returned no valid future expiry')
}

export async function refreshTraeSignIn(credential: TraeCredential, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<TraeCredential> {
  if (!credential.refreshToken) throw new Error('Trae sign-in needs a refresh token')
  const domestic = traeRegionOfCredential(credential) === 'cn'
  let host: URL
  try { host = new URL(credential.host || (domestic ? 'https://api.trae.cn' : '')) }
  catch { throw new Error('Trae sign-in has no authorization host') }
  // Same official suffixes `traeRegionOfHost` accepts, so a host that identifies
  // the account's region is also one this exchange may send its refresh token to.
  const domesticHost = host.hostname === 'trae.cn' || host.hostname === 'trae.com.cn'
    || host.hostname.endsWith('.trae.cn')
    || host.hostname.endsWith('.trae.com.cn')
  const foreignHost = host.hostname === 'trae.ai' || host.hostname.endsWith('.trae.ai')
  if (host.protocol !== 'https:' || host.username || host.password || host.port
    || (domestic ? !domesticHost : !foreignHost)) {
    throw new Error('Trae sign-in has an unsupported authorization host')
  }
  // Copied sign-ins use the exchange that does not require the desktop install's device keypair.
  const value = await authRequest(`${host.origin}/cloudide/api/v3/trae/oauth/ExchangeToken`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ClientID: credential.edition.startsWith('solo') ? 'en1oxy7wnw8j9n' : 'ono9krqynydwx5',
      ClientSecret: '-', RefreshToken: credential.refreshToken, UserID: credential.userId,
    }),
  }, fetchImpl)
  const result = value!['Result'] as Record<string, unknown> | undefined
  if (!result || typeof result['Token'] !== 'string' || result['Token'].trim() === '') throw new Error('Trae authorization returned no token')
  const expiresAtMs = sourceExpiryMs(result['TokenExpireAt'])
  if (!expiresAtMs) throw new Error('Trae authorization returned no token expiry')
  return {
    ...credential, accessToken: result['Token'], expiresAtMs,
    ...(typeof result['RefreshToken'] === 'string' && result['RefreshToken'] !== '' ? { refreshToken: result['RefreshToken'] } : {}),
    refreshExpiresAtMs: sourceExpiryMs(result['RefreshExpireAt']) || credential.refreshExpiresAtMs,
  }
}
