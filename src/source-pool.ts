/**
 * The account pool the Trae and Qoder gateways share.
 *
 * `WorkBuddyAccountPool` cools an account the moment the upstream refuses it, so
 * the next request never pays the same failure twice. The two source gateways
 * rotate only inside one request: nothing remembered a spent allowance, and
 * with a single sign-in every request paid one failed round trip before the
 * upstream's own answer, while the client was being told to wait hours. The
 * wait the upstream states is honoured; anything else takes the user's own
 * cooldown setting, the same pace the pool uses for a soft limit.
 *
 * The plugin owns the settings each of those decisions reads, so they are handed
 * in once rather than reached for: the pool itself stays a plain function of its
 * arguments plus the state below, which is what lets a check drive it directly.
 *
 * @module dsh-wtq-pool/source-pool
 */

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

/** One pool's state, and the decisions made from it. */
export interface SourcePool {
  /** account key -> the timestamp that account's soonest one-off pack runs out at. */
  sourceCreditExpiry: Map<string, number>
  /** region key -> how far round-robin has walked that region's live accounts. */
  sourceRotation: Map<string, number>
  /** account key -> the timestamp that account's failure hold ends at. */
  sourceFailureHold: Map<string, number>
  sourceCredentialExpired(credential: SourceCredential, now: number): boolean
  /** The key both per-account maps are stored under. */
  accountStateKey(source: string, region: string, id: string): string
  noteSourceFailure(source: string, region: string, id: string, retryAfter?: string | null): void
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
    return typeof at === "number" && at > now ? at : Infinity
  }

  /** Where each source region's rotation stands. Advanced once per chat, never by a directory or health read. */
  const sourceRotation = new Map<string, number>()

  /**
   * Until when a Trae or Qoder sign-in that just failed is kept out of the lead,
   * keyed the way `sourceCreditExpiry` is.
   */
  const sourceFailureHold = new Map<string, number>()

  function noteSourceFailure(source: string, region: string, id: string, retryAfter?: string | null): void {
    const stated = retryAfterHeader(retryAfter)
    const waitMs = stated === undefined ? host.cooldownMs() : Number(stated) * 1000
    sourceFailureHold.set(accountStateKey(source, region, id), Date.now() + waitMs)
  }

  /** Whether one sign-in is inside the hold a failure put on it. */
  function sourceFailureActive(source: string, region: string, id: string, now: number): boolean {
    const key = accountStateKey(source, region, id)
    const until = sourceFailureHold.get(key)
    if (until === undefined) return false
    if (until <= now) {
      sourceFailureHold.delete(key)
      return false
    }
    return true
  }


  /** A sign-in with no expiry is still usable. Only a timestamp that has passed is dead. */
  function sourceCredentialExpired(credential: SourceCredential, now: number): boolean {
    return typeof credential.expiresAtMs === "number" && credential.expiresAtMs > 0 && credential.expiresAtMs <= now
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
    const rank = (credential: T): number => {
      const expired = sourceCredentialExpired(credential, now) ? 1 : 0
      // A sign-in the upstream just refused is tried last among the live ones:
      // the request still falls back to it when it is all there is, but a
      // healthy one answers first instead of every request paying the failure.
      const held = expired === 0 && sourceFailureActive(source, region, idOf(credential), now) ? 1 : 0
      return expired * 2 + held
    }
    const ordered = queue.sort((left, right) => rank(left) - rank(right))
    if (!preferred && host.sourceDistribution(source) === "expiry") {
      const live = ordered.filter((credential) => !sourceCredentialExpired(credential, now))
      const rest = ordered.filter((credential) => sourceCredentialExpired(credential, now))
      // Urgency decides the order, but only among the accounts that can still
      // answer: a sign-in the upstream just refused is demoted by `rank` for the
      // same reason it is kept out of the rotation, and re-sorting the whole
      // live set by pack urgency put it straight back in the lead whenever it
      // happened to hold the soonest-expiring pack.
      const healthy = live.filter((credential) => !sourceFailureActive(source, region, idOf(credential), now))
      const held = live.filter((credential) => sourceFailureActive(source, region, idOf(credential), now))
      const byUrgency = (left: T, right: T) =>
        packUrgency(source, region, idOf(left), now) - packUrgency(source, region, idOf(right), now)
      healthy.sort(byUrgency)
      held.sort(byUrgency)
      return healthy.concat(held, rest)
    }
    // Rotation may only shuffle the accounts that can still answer: leading with
    // an expired token would spend the request on a failure first. A sign-in the
    // upstream just refused is demoted by `rank` for the same reason, so it stays
    // out of the shuffled segment entirely rather than being shuffled back into
    // the lead on the turn the cursor lands on it.
    const live = ordered.filter((credential) => !sourceCredentialExpired(credential, now))
    const peek = rotate === "peek"
    if ((rotate !== true && !peek) || preferred || live.length < 2 || host.sourceDistribution(source) !== "round-robin") return ordered
    const healthy = live.filter((credential) => !sourceFailureActive(source, region, idOf(credential), now))
    const held = live.filter((credential) => sourceFailureActive(source, region, idOf(credential), now))
    if (healthy.length < 2) return ordered
    const key = host.sourceRegionKey(source, region)
    const step = (sourceRotation.get(key) ?? 0) % healthy.length
    // A preview names the account this request would use without consuming the
    // turn: a panel read must not decide which account the next chat lands on.
    if (!peek) sourceRotation.set(key, step + 1)
    const rest = ordered.filter((credential) => sourceCredentialExpired(credential, now))
    return healthy.slice(step).concat(healthy.slice(0, step), held, rest)
  }

  return {
    sourceCreditExpiry,
    sourceRotation,
    sourceFailureHold,
    sourceCredentialExpired,
    accountStateKey,
    noteSourceFailure,
    orderSourceCredentials,
  }
}
