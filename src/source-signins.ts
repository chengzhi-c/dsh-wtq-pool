import { randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile, withFileLock } from './file-lock'
import type { QoderCredential } from './qoder-credentials'
import { parseQoderAuthSession } from './qoder-credentials'
import type { TraeCredential, TraeEdition } from './trae-discovery'
import { normalizeTraeCredential, traeAccountKey, traeRegionOfCredential } from './trae-discovery'
import { sourceAccountId } from './source-pool'
import { refreshQoderSignIn, refreshTraeSignIn, sourceExpiryMs } from './source-login'

export type ManagedSource = 'trae' | 'qoder'
export type SourceCredential = TraeCredential | QoderCredential
export type SourceSignIn = SourceCredential & {
  managed?: boolean
  local?: boolean
  refreshError?: boolean
  refreshErrorReason?: 'missing-machine-id'
}
export interface SourceSignInSaveResult { count: number; skipped: number }
/** Marks an explicitly supplied or renewed copy that stale desktop files must not replace. */
type StoredCredential = SourceCredential & { explicit?: boolean }
const REFRESH_MARGIN_MS = 5 * 60_000
const REFRESH_RETRY_MS = 5 * 60_000

export function sourceSignInRegion(credential: SourceCredential): string {
  return 'token' in credential ? credential.region : traeRegionOfCredential(credential)
}

export function sourceSignInId(credential: SourceCredential): string {
  return 'token' in credential
    ? sourceAccountId(credential.region, credential.userID)
    : sourceAccountId(traeRegionOfCredential(credential), traeAccountKey(credential))
}

function accessToken(credential: SourceCredential): string {
  return 'token' in credential ? credential.token : credential.accessToken
}

/** Accept native session JSON and the normalized credential format used by this store. */
export function parseSourceSignIns(source: ManagedSource, text: string, region?: string): SourceCredential[] {
  return parseStored(source, text, region, false)
}

/**
 * Parse a store file, keeping the internal `explicit` marker that records how the
 * copy was obtained. Imports never set it: the flag describes this store's own
 * history, not something a file being imported can claim.
 */
function parseStored(source: ManagedSource, text: string, region: string | undefined, stored: boolean): StoredCredential[] {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('Account import is not valid JSON') }
  const envelope = parsed as { credentials?: unknown } | null
  const values = Array.isArray(parsed) ? parsed : Array.isArray(envelope?.credentials) ? envelope.credentials : [parsed]
  return values.map(raw => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Account import contains an invalid credential')
    const value = raw as Record<string, unknown>
    const explicit = stored && value['explicit'] === true ? { explicit: true } : {}
    const refreshToken = typeof value['refresh_token'] === 'string' ? value['refresh_token']
      : typeof value['refreshToken'] === 'string' ? value['refreshToken'] : undefined
    const refreshExpiresAtMs = sourceExpiryMs(value['refreshExpiresAtMs'] ?? value['refreshTokenExpiresAt']
      ?? value['refresh_token_expires_at'])
    if (source === 'qoder') {
      const bucket = value['region'] ?? region
      if (bucket !== 'cn' && bucket !== 'global') throw new Error('Qoder account region must be cn or global')
      const credential = parseQoderAuthSession(JSON.stringify({
        ...value,
        user: value['user'] ?? { id: value['userID'] ?? value['user_id'], name: value['name'] ?? value['user_name'], email: value['email'] },
        expiresAt: value['expiresAtMs'] ?? value['expiresAt'] ?? value['expires_at'],
      }))
      if (!credential || !credential.token.trim() || !credential.userID.trim()) throw new Error('Qoder import needs a token and user ID')
      const machineID = value['machineID'] ?? value['machineId'] ?? value['machine_id']
      return {
        ...credential, region: bucket, refreshToken, refreshExpiresAtMs, ...explicit,
        ...(typeof machineID === 'string' && machineID.trim() !== '' ? { machineID } : {}),
      }
    }
    const edition = value['edition'] ?? (region === 'ai' ? 'sg' : 'cn')
    if (!['cn', 'sg', 'solo', 'solo-sg'].includes(String(edition))) throw new Error('Trae account edition is invalid')
    const account = typeof value['account'] === 'object' && value['account'] !== null && !Array.isArray(value['account'])
      ? value['account'] as Record<string, unknown>
      : {}
    const credential = normalizeTraeCredential({
      ...value, token: value['accessToken'] ?? value['access_token'] ?? value['token'],
      expiredAt: value['expiresAtMs'] ?? value['expiredAt'] ?? value['expiresAt'] ?? value['expires_at'],
      refreshExpiredAt: value['refreshExpiresAtMs'] ?? value['refreshExpiredAt'] ?? value['refreshExpiresAt']
        ?? value['refresh_token_expires_at'],
      account: {
        ...account,
        username: account['username'] || value['accountName'] || value['user_name'] || value['username'],
        email: account['email'] || value['email'] || value['user_email'],
      },
      refreshToken: value['refreshToken'] ?? value['refresh_token'],
      userId: value['userId'] ?? value['user_id'],
    }, edition as TraeEdition, value['source'] === 'cli' ? 'cli' : 'desktop')
    if (!credential || !credential.accessToken.trim() || !credential.userId.trim()) throw new Error('Trae import needs a token and user ID')
    return { ...credential, ...explicit }
  })
}

/** Only plugin-owned copies live here; desktop discovery remains read-only. */
export class SourceSignInStore {
  private readonly directory: string
  private readonly refreshing = new Map<string, Promise<void>>()
  private readonly failures = new Map<string, { credential: SourceCredential; at: number }>()

  constructor(dataPath: string, private readonly fetchImpl: typeof fetch = fetch) {
    this.directory = join(dataPath, 'source-signins')
  }

  private file(source: ManagedSource): string { return join(this.directory, `${source}.json`) }

  async read(source: ManagedSource): Promise<SourceCredential[]> {
    let text: string
    try { text = await readFile(this.file(source), 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    try { return parseStored(source, text, undefined, true) }
    catch {
      throw Object.assign(new Error(`Saved ${source} accounts are unreadable; restore the account file from a backup or move it aside and import the accounts again`), {
        code: 'SOURCE_SIGNINS_CORRUPT',
      })
    }
  }

  private async update(source: ManagedSource, change: (entries: SourceCredential[]) => SourceCredential[]): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const file = this.file(source)
    await withFileLock(`${file}.lock`, async () => {
      const entries = change(await this.read(source))
      const temporary = `${file}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, credentials: entries }), { flag: 'wx', mode: 0o600 })
        await replaceFile(temporary, file)
      } finally {
        await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
      }
    })
  }

  /**
   * Store the copies the user supplied by import or browser authorization.
   * `explicit` keeps them ahead of automatic desktop merges: a saved token can be
   * revoked long before its recorded expiry, so a later expiry proves nothing.
   */
  save(source: ManagedSource, credentials: SourceCredential[]): Promise<SourceSignInSaveResult> {
    return this.store(source, credentials, true)
  }

  /**
   * Discovery includes dormant desktop slots as well as the current login.
   * Keep viable saved copies unless the desktop copy is demonstrably newer.
   */
  saveDiscovered(source: ManagedSource, credentials: SourceCredential[]): Promise<SourceSignInSaveResult> {
    return this.store(source, credentials, false)
  }

  private async store(source: ManagedSource, credentials: SourceCredential[], explicit: boolean): Promise<SourceSignInSaveResult> {
    // Discovery can identify a legacy desktop session by name; saved copies require a stable user ID.
    const valid = credentials.filter(item => ('token' in item ? item.userID : item.userId).trim() !== '')
    const skipped = credentials.length - valid.length
    if (explicit && skipped > 0) throw new Error('Saved accounts require a user ID')
    const copies = parseSourceSignIns(source, JSON.stringify(valid))
    const ids = new Set(copies.map(sourceSignInId))
    if (copies.length === 0) return { count: 0, skipped }
    const replaced: string[] = []
    await this.update(source, entries => {
      const merged = new Map<string, StoredCredential>(entries.map(item => [sourceSignInId(item), item]))
      for (const item of copies) {
        const id = sourceSignInId(item)
        const saved = merged.get(id)
        if (!explicit && saved && this.preferSaved(source, saved, item)) continue
        merged.set(id, explicit ? { ...item, explicit } : item)
        replaced.push(id)
      }
      return [...merged.values()]
    })
    for (const id of replaced) this.failures.delete(`${source}:${id}`)
    return { count: ids.size, skipped }
  }

  async remove(source: ManagedSource, id: string): Promise<void> {
    await this.update(source, entries => entries.filter(item => sourceSignInId(item) !== id))
    this.failures.delete(`${source}:${id}`)
  }

  private async renew(source: ManagedSource, credential: SourceCredential, signal?: AbortSignal): Promise<void> {
    const id = sourceSignInId(credential)
    const key = `${source}:${id}`
    const due = (item: SourceCredential) => !!item.refreshToken && item.expiresAtMs > 0
      && item.expiresAtMs <= Date.now() + REFRESH_MARGIN_MS
      && (!item.refreshExpiresAtMs || item.refreshExpiresAtMs > Date.now())
    if (!due(credential)) return
    const failure = this.refreshFailure(source, credential)
    if (failure && Date.now() - failure.at < REFRESH_RETRY_MS) return
    const ongoing = this.refreshing.get(key)
    if (ongoing) return ongoing
    let attempted = credential
    const attempt = withFileLock(join(this.directory, `${source}-${id}.refresh.lock`), async () => {
      signal?.throwIfAborted()
      const current = (await this.read(source)).find(item => sourceSignInId(item) === id)
      if (!current || !due(current)) return
      attempted = current
      const renewed = 'token' in current
        ? await refreshQoderSignIn(current, this.fetchImpl, signal)
        : await refreshTraeSignIn(current, this.fetchImpl, signal)
      if (sourceSignInId(renewed) !== id) throw new Error('Account authorization returned a different identity')
      await this.update(source, entries => {
        signal?.throwIfAborted()
        return entries.map(item => sourceSignInId(item) === id && accessToken(item) === accessToken(current)
          && item.refreshToken === current.refreshToken ? { ...renewed, explicit: true } : item)
      })
      this.failures.delete(key)
    }).catch(() => {
      // A failed rotation preserves the still-usable access token and remains visible on its row.
      if (signal?.aborted) return
      this.failures.set(key, { credential: attempted, at: Date.now() })
    }).finally(() => { this.refreshing.delete(key) })
    this.refreshing.set(key, attempt)
    return attempt
  }

  private refreshFailure(source: ManagedSource, credential: SourceCredential) {
    const failure = this.failures.get(`${source}:${sourceSignInId(credential)}`)
    return failure && accessToken(failure.credential) === accessToken(credential)
      && failure.credential.refreshToken === credential.refreshToken ? failure : undefined
  }

  private preferSaved(source: ManagedSource, saved: StoredCredential, desktop: SourceCredential): boolean {
    const now = Date.now()
    if (saved.expiresAtMs === 0 && desktop.expiresAtMs > now) return false
    const expired = (item: SourceCredential) => item.expiresAtMs > 0 && item.expiresAtMs <= now
    const renewable = !!saved.refreshToken && !this.refreshFailure(source, saved)
      && (!saved.refreshExpiresAtMs || saved.refreshExpiresAtMs > now)
      && (!('token' in saved) || !!saved.machineID)
    if (saved.explicit && (!expired(saved) || renewable)) return true
    if (expired(saved) !== expired(desktop)) return expired(desktop)
    return saved.expiresAtMs >= desktop.expiresAtMs
      || (!!saved.refreshToken && !desktop.refreshToken && !expired(saved))
  }

  async discover(source: ManagedSource, desktop: SourceCredential[], regions: string[], signal?: AbortSignal): Promise<SourceSignIn[]> {
    signal?.throwIfAborted()
    let saved = (await this.read(source)).filter(item => regions.includes(sourceSignInRegion(item)))
    const localById = new Map(desktop.map(item => [sourceSignInId(item), item]))
    const updatedDesktop = (item: SourceCredential) => {
      const local = localById.get(sourceSignInId(item))
      return local && !this.preferSaved(source, item, local) ? local : item
    }
    if (saved.some(item => updatedDesktop(item) !== item)) {
      await this.update(source, entries => {
        signal?.throwIfAborted()
        return entries.map(item => updatedDesktop(item))
      })
      saved = (await this.read(source)).filter(item => regions.includes(sourceSignInRegion(item)))
    }
    await Promise.all(saved.map(item => this.renew(source, item, signal)))
    signal?.throwIfAborted()
    // Re-read after renew: a concurrent deletion or re-login must win over an in-flight result.
    const stored = (await this.read(source)).filter(item => regions.includes(sourceSignInRegion(item)))
    const merged = new Map<string, SourceSignIn>()
    for (const item of desktop) {
      if (regions.includes(sourceSignInRegion(item))) merged.set(sourceSignInId(item), { ...item, local: true })
    }
    for (const item of stored) {
      const id = sourceSignInId(item)
      const local = merged.get(id)
      const preferSaved = !local || this.preferSaved(source, item, local)
      const chosen = preferSaved ? item : local!
      let account: SourceCredential = chosen
      if (local && 'token' in chosen && 'token' in local) {
        account = { ...chosen, name: chosen.name || local.name, email: chosen.email || local.email }
      } else if (local && !('token' in chosen) && !('token' in local)) {
        account = { ...chosen, accountName: chosen.accountName || local.accountName, email: chosen.email || local.email }
      }
      const { explicit: _explicit, ...row } = account as StoredCredential
      merged.set(id, {
        ...row, managed: true, local: !!local,
        ...(this.refreshFailure(source, chosen) ? { refreshError: true } : {}),
        ...('token' in chosen && chosen.refreshToken && !chosen.machineID ? { refreshErrorReason: 'missing-machine-id' as const } : {}),
      })
    }
    return [...merged.values()]
  }
}
