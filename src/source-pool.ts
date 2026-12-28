/** Trae and Qoder account ordering, credit expiry and upstream cooldowns. */

import { createHash } from 'node:crypto'
import { retryAfterHeader } from './loopback'

/** A sign-in as the gateways hand it over; only its expiry is read here. */
export interface SourceCredential {
  expiresAtMs?: number
}

/** The settings-backed readers the pool needs, owned by the plugin that hosts it. */
export interface SourcePoolHost {
  /** How long a refused sign-in is held when the upstream named no wait of its own. */
  cooldownMs(): number
  /** The account the user picked for one source region; "" means automatic. */
  preferredSourceAccount(source: string, region: string): string
  /** How one source spreads requests when no account is picked for the region. */
  sourceDistribution(source: string): string
  /** Storage key for one source region's picked account. */
  sourceRegionKey(source: string, region: string): string
}

/** A timestamped sign-in is unusable once its recorded expiry has passed. */
export function sourceCredentialExpired(credential: SourceCredential, now: number): boolean {
  const expiry = credential.expiresAtMs
  return expiry !== undefined && expiry > 0 && expiry <= now
}

/** One pool's state, and the decisions made from it. */
export interface SourcePool {
  /** account key -> the timestamp that account's soonest one-off pack runs out at. */
  sourceCreditExpiry: Map<string, number>
  /** Region key and candidate set -> how far round-robin has walked that set. */
  sourceRotation: Map<string, number>
  /** Account and token failures expire independently; renewal only clears the token failure. */
  sourceFailureHold: Map<string, { cooldownUntil: number; authenticationUntil: number }>
  sourceCredentialExpired(credential: SourceCredential, now: number): boolean
  /** The key both per-account maps are stored under. */
  accountStateKey(source: string, region: string, id: string): string
  noteSourceFailure(source: string, region: string, id: string, retryAfter?: string | null, kind?: string): void
  /** A renewed token supersedes an authentication hold, but not a quota or rate limit. */
  clearSourceAuthenticationFailure(source: string, region: string, id: string): void
  orderSourceCredentials<T extends SourceCredential>(
    source: string,
    region: string,
    credentials: readonly T[],
    idOf: (credential: T) => string,
    rotate: boolean | "peek",
  ): T[]
}

/** Stable opaque identity, independent of display names and token renewal. */
export function sourceAccountId(region: string, id: string): string {
  return createHash('sha256').update(region + "\n" + id).digest('hex')
}

/** Distinguish equal display names within the account picker. */
export function uniqueSourceLabels<T>(
  items: readonly T[],
  labelOf: (item: T) => string,
  idOf: (item: T) => string,
): string[] {
  const labels = items.map(item => labelOf(item))
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  const named = items.map((item, index) => {
    const label = labels[index]!
    if (counts.get(label) === 1) return label
    // The id is a vendor key, not display text: keep a short alphanumeric
    // suffix so the row reads as a name and the suffix still tells two apart.
    // The tail distinguishes sequential ids, whose shared prefix made the
    // suffix itself collide.
    const id = idOf(item).replace(/[^A-Za-z0-9]/gu, '').slice(-8)
    return id === '' ? label : `${label}#${id}`
  })
  const namedCounts = new Map<string, number>()
  for (const name of named) namedCounts.set(name, (namedCounts.get(name) ?? 0) + 1)
  const used = new Map([...labels, ...named].map(name => [name, '']))
  const conflicts = items.map((item, index) => ({ index, id: idOf(item) }))
    .filter(({ index, id }) => id !== '' && namedCounts.get(named[index]!) !== 1 && counts.get(labels[index]!) !== 1)
    .sort((left, right) => left.id.localeCompare(right.id))
  // Reserve existing names before sorted allocation. Generated names remember
  // their id so copies across regions keep the same label.
  for (const { index, id } of conflicts) {
    const base = `${labels[index]}#${createHash('sha256').update(id).digest('hex').slice(0, 8)}`
    let name = base
    let suffix = 2
    while (used.has(name) && used.get(name) !== id) name = `${base}-${suffix++}`
    named[index] = name
    used.set(name, id)
  }
  return named
}

/** Build the pool the Trae and Qoder gateways share, wired to the host's readers. */
export function createSourcePool(host: SourcePoolHost): SourcePool {
  /** Each region has its own holds and package deadlines. */
  function accountStateKey(source: string, region: string, id: string): string {
    return host.sourceRegionKey(source, region) + "\n" + id
  }

  /** account key -> the timestamp that account's soonest one-off pack runs out at. */
  const sourceCreditExpiry = new Map<string, number>()

  /** Unknown expiry sorts last, so it never beats a real deadline. */
  function packUrgency(source: string, region: string, id: string, now: number): number {
    const at = sourceCreditExpiry.get(accountStateKey(source, region, id))
    return at !== undefined && at > now ? at : Infinity
  }

  /** Where each source region's rotation stands. Advanced once per chat, never by a directory or health read. */
  const sourceRotation = new Map<string, number>()

  /**
   * Until when a Trae or Qoder sign-in that just failed is kept out of the lead,
   * keyed the way `sourceCreditExpiry` is.
   */
  const sourceFailureHold = new Map<string, { cooldownUntil: number; authenticationUntil: number }>()

  function noteSourceFailure(source: string, region: string, id: string, retryAfter?: string | null, kind?: string): void {
    const stated = retryAfterHeader(retryAfter)
    const waitMs = stated === undefined ? host.cooldownMs() : Number(stated) * 1000
    const key = accountStateKey(source, region, id)
    const until = Date.now() + waitMs
    const current = sourceFailureHold.get(key)
    sourceFailureHold.set(key, {
      cooldownUntil: Math.max(current?.cooldownUntil ?? 0, kind === 'authentication' ? 0 : until),
      authenticationUntil: Math.max(current?.authenticationUntil ?? 0, kind === 'authentication' ? until : 0),
    })
  }

  function clearSourceAuthenticationFailure(source: string, region: string, id: string): void {
    const key = accountStateKey(source, region, id)
    const current = sourceFailureHold.get(key)
    if (!current) return
    if (current.cooldownUntil > Date.now()) current.authenticationUntil = 0
    else sourceFailureHold.delete(key)
  }

  /** Whether one sign-in is inside the hold a failure put on it. */
  function sourceFailureActive(source: string, region: string, id: string, now: number): boolean {
    const key = accountStateKey(source, region, id)
    const hold = sourceFailureHold.get(key)
    if (!hold) return false
    if (Math.max(hold.cooldownUntil, hold.authenticationUntil) <= now) {
      sourceFailureHold.delete(key)
      return false
    }
    return true
  }


  /**
   * One source region's credentials, in the order its gateway should try them:
   * start at the picked account and wrap through discovery order, with expired
   * tokens and sign-ins the upstream just refused behind the healthy ones.
   *
   * The gateways take the first usable entry and re-read this list per request,
   * so this order is the whole of "which account serves this region" — and
   * putting a live token ahead of a dead one is what keeps a stale sign-in from
   * being the one that answers.
   *
   * A picked account is what the user asked to spend, so it leads in every mode;
   * only "automatic" leaves the choice to the usage mode. Round-robin then walks
   * the list one account per chat. `rotate` is false for model-list and health
   * reads: advancing the cursor there would make the account a chat lands on
   * depend on whichever read ran last.

   */
  function orderSourceCredentials<T extends SourceCredential>(
    source: string,
    region: string,
    credentials: readonly T[],
    idOf: (credential: T) => string,
    rotate: boolean | "peek",
  ): T[] {
    const now = Date.now()
    const stored = host.preferredSourceAccount(source, region)
    // Missing accounts leave automatic distribution in effect.
    const preferredIndex = stored === "" ? -1 : credentials.findIndex((credential) => idOf(credential) === stored)
    const preferred = preferredIndex !== -1
    const queue = preferred
      ? credentials.slice(preferredIndex).concat(credentials.slice(0, preferredIndex))
      : credentials.slice()
    const healthy: T[] = [], held: T[] = [], expired: T[] = []
    for (const credential of queue) {
      if (sourceCredentialExpired(credential, now)) expired.push(credential)
      else if (sourceFailureActive(source, region, idOf(credential), now)) held.push(credential)
      else healthy.push(credential)
    }
    const distribution = host.sourceDistribution(source)
    if (!preferred && distribution === "expiry") {
      // Credit urgency must not promote a cooling account ahead of a healthy one.
      const byUrgency = (left: T, right: T) =>
        packUrgency(source, region, idOf(left), now) - packUrgency(source, region, idOf(right), now)
      healthy.sort(byUrgency)
      held.sort(byUrgency)
    }
    const peek = rotate === "peek"
    if ((rotate !== true && !peek) || preferred || healthy.length < 2 || distribution !== "round-robin") {
      return healthy.concat(held, expired)
    }
    // Models (and image/reasoning filters) can expose different candidate sets
    // in the same region. A shared index would then keep landing on the same
    // first entries and skip the rest, so each set walks its own rotation.
    // Wrapped so `idOf` never receives the array index as a second argument.
    const key = host.sourceRegionKey(source, region) + "\n" + JSON.stringify(healthy.map(item => idOf(item)))
    const step = (sourceRotation.get(key) ?? 0) % healthy.length
    // A preview names the account this request would use without consuming the
    // turn: a panel read must not decide which account the next chat lands on.
    if (!peek) sourceRotation.set(key, step + 1)
    return healthy.slice(step).concat(healthy.slice(0, step), held, expired)
  }

  return {
    sourceCreditExpiry,
    sourceRotation,
    sourceFailureHold,
    sourceCredentialExpired,
    accountStateKey,
    noteSourceFailure,
    clearSourceAuthenticationFailure,
    orderSourceCredentials,
  }
}
