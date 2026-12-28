/**
 * Loopback OpenAI-compatible endpoint with multi-account failover.
 *
 * The pi-ai provider points here. Each chat request acquires an account from
 * the pool; when the upstream answers with a rate limit, the shim cools that
 * account down, takes the next one, and retries in the same request — so a
 * `429 soft_rate` never reaches the user as a turn failure.
 *
 * Security model: the server binds 127.0.0.1 only, rejects a non-loopback Host
 * or Origin, and caps the body. The bearer header is not a credential here — the
 * real token comes from the pool — so it is only required to have the Bearer
 * shape. The guards follow corrinehu/dsh-workbuddy-connect (MIT, Copyright
 * (c) 2026 Corrine Hu), which designed and validated them.
 *
 * @module dsh-wtq-pool/shim
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { POOL_HOLD_MS, type WorkBuddyAccount, type WorkBuddyAccountPool } from './accounts'
import type { WorkBuddyCatalog, WorkBuddyModelInfo } from './catalog'
import { chatHostOf, classifyUpstreamError, isHardCreditText, parseRateLimitReset, retryAfterSeconds, WorkBuddyUpstreamClient, type ChatStreamResult, type UpstreamErrorKind, type WorkBuddyRegion } from './upstream'
import { SseDecoder, type SseEvent } from './trae-sse'

export interface ShimLogger {
  info?(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export interface WorkBuddyShim {
  ready: Promise<void>
  baseUrl(): string
  /** The bound loopback port; 0 until `ready` resolves. */
  port(): number
  close(): Promise<void>
}

export interface WorkBuddyShimOptions {
  pool: WorkBuddyAccountPool
  client: WorkBuddyUpstreamClient
  catalog: WorkBuddyCatalog
  logger?: ShimLogger
  /**
   * Restrict this shim to one gateway. Two shims run side by side — one
   * per region — and each must only ever draw accounts that belong to its
   * own gateway. Absent means "every account" (a single-region deployment).
   */
  region?: WorkBuddyRegion
  /**
   * Preferred loopback port, tried at listen time. The host reads this
   * provider's base URL out of the manifest before the plugin process starts,
   * so the address has to be stable across restarts — an ephemeral port would
   * leave the published provider row pointing at nothing. 0 (the default)
   * asks the OS for any free port, which is what tests want.
   */
  port?: number
  /**
   * Ids this run publishes. Discovery lists these and no others.
   * Absent means the whole directory.
   */
  listedIds?: () => readonly string[]
}

/**
 * Loopback guards, the request body bound and the server shell live in
 * `./loopback` — one copy, shared with the Trae and Qoder gateways.
 */
import { boundedRetryAfterSeconds, cancelReader, channelCheckRefusal, createLoopbackServer, guardsPass, isJsonContentType, listedModels, openAIFinishReason, PEEK_MAX_BYTES, PEEK_MAX_CHUNKS, readRequestBody, redactSecrets, relayStreamOf, requestPathname, safeMessage, ToolArgumentProgress, truncatedStreamReason, unapprovedChannelRefusal, writeChunk, writeJson, writeOpenAIError } from './loopback'
import { LOG_PREFIX, accountLogTag } from './log'

interface CompletionFrame {
  error?: unknown
  choices?: Array<{
    index?: unknown
    finish_reason?: unknown
    delta?: { content?: unknown; tool_calls?: unknown }
  }>
}

function completionFrame(data: string): CompletionFrame | undefined {
  try { return JSON.parse(data) ?? undefined } catch { return undefined }
}

function eventWithData(raw: string, data: string, finishTail: boolean): Buffer {
  const separator = /\r\n|\r|\n/.exec(raw)?.[0] ?? '\n'
  const replacement = data.split('\n').map(line => 'data: ' + line).join(separator)
  const lines = raw.split(/\r\n|\r|\n/)
  const output: string[] = []
  let replaced = false
  for (const line of lines) {
    if (line === 'data' || line.startsWith('data:')) {
      if (!replaced) output.push(replacement)
      replaced = true
    } else {
      output.push(line)
    }
  }
  let frame = replaced ? output.join(separator) : replacement
  if (finishTail && !/(?:\r\n|\r|\n){2}$/u.test(frame)) frame += separator + separator
  return Buffer.from(frame)
}
/** HTTP status each upstream failure class surfaces as. */
const KIND_STATUS: Readonly<Record<UpstreamErrorKind, number>> = {
  hard_credit: 402,
  soft_rate: 429,
  session_dead: 401,
  waf_block: 502,
  not_found: 404,
  server: 502,
  client: 400,
  model_tier: 400,
  account_restricted: 403,
  transport: 502,
  aborted: 499,
}

/**
 * How long one account keeps a model it is not entitled to out of rotation.
 *
 * A plan does not change inside a working day, and the upstream names no
 * window of its own. A day is long enough that the gate costs one refusal per
 * account per day, and short enough that a plan bought later comes back
 * without a restart.
 */
const MODEL_TIER_HOLD_MS = 24 * 60 * 60 * 1000

/**
 * How many accounts one request may lose to a transport failure.
 *
 * Rotation is still worth one retry: a global pool can hold sign-ins served by
 * different gateways, so one unreachable host says nothing about the next
 * account. A host-wide outage, however, would otherwise cost one headers
 * timeout per sign-in before the client saw an answer, so the second failure
 * ends the turn.
 */
const MAX_TRANSPORT_ATTEMPTS = 2

/**
 * How many accounts one request may lose to a 200 that ended before its first
 * byte.
 *
 * Not a small fixed number: an empty stream is an *answer*, so the host is
 * reachable and the account behind the next one is worth trying. Two dead
 * streams in a row used to end the turn through the transport cap and left a
 * healthy third account untried. The bound is the pool's own size, so every
 * account gets its turn once and the loop still cannot walk forever.
 */
const emptyStreamAttemptsFor = (poolSize: number): number => Math.max(3, poolSize)

/**
 * The business code an account-level 200 envelope carries.
 *
 * `classifyUpstreamError` only reads codes on the statuses the upstream uses
 * for failures, so a refusal wearing a 200 was classed `client` and answered as
 * a one-off 502. These are the codes that make it the same account property a
 * non-200 answer would carry.
 */
function classifyEnvelopeCode(code: string | undefined, text: string): UpstreamErrorKind | undefined {
  if (code === '6004') return 'soft_rate'
  if (code === '11158') return 'model_tier'
  if (code === '11140') return 'account_restricted'
  if (code === '12153') return 'session_dead'
  if (isHardCreditText(text)) return 'hard_credit'
  // A prose-only refusal carries no business code; the status is 200, so the
  // shared classifier would otherwise only see success. Its 200 branch already
  // knows the limit and session sentences the older deployments send.
  const kind = classifyUpstreamError(200, text)
  return kind === 'client' ? undefined : kind
}


/**
 * The upstream a sign-in's chat traffic goes to.
 *
 * Transport failures are a property of the host, not of the account: a pool can
 * hold sign-ins served by different gateways, and one unreachable host says
 * nothing about the next one. The sign-in domain is not the chat host (every CN
 * spelling lands on one gateway, and each international brand has its own), so
 * the host is read from the same mapping the request itself uses.
 */
function upstreamHostOf(account: WorkBuddyAccount): string {
  return chatHostOf(account.credential)
}

const EMPTY_STREAM_REFUSAL = 'workbuddy returned an empty answer stream'

/**
 * Read enough of a 200 body to tell an SSE stream from a refusal wearing a 200.
 *
 * WorkBuddy answers a refusal with a JSON envelope and an upstream hiccup can
 * end the body before the first frame; both leave the status code claiming
 * success. The head is what decides: a body that opens with `{` or `[` is the
 * envelope, a body that already ended empty is no answer at all, and anything
 * else is relayed as the stream it claims to be.
 *
 * The bytes the peek took are returned so the relay can put them back in front.
 */
async function peekAnswerHead(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<{ head: Uint8Array[]; ended: boolean; refusal?: string; code?: string; body?: string }> {
  const head: Uint8Array[] = []
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  let ended = false
  let jsonLooking = false
  for (;;) {
    const next = await reader.read()
    if (next.done) {
      ended = true
      break
    }
    head.push(next.value)
    bytes += next.value.byteLength
    text += decoder.decode(next.value, { stream: true })
    const trimmed = text.replace(/^\uFEFF/, '').trimStart()
    if (trimmed === '') {
      // Nothing but whitespace so far: keep reading within the same bounds the
      // sibling gateways peek with, so a silent upstream cannot park the turn.
      if (bytes >= PEEK_MAX_BYTES || head.length >= PEEK_MAX_CHUNKS) break
      continue
    }
    jsonLooking = trimmed.startsWith('{') || trimmed.startsWith('[')
    if (!jsonLooking) break
    // An envelope is read whole before it is judged, bounded: one that never
    // ends is reported as a refusal rather than relayed as a stream.
    if (ended || bytes >= PEEK_MAX_BYTES / 8 || head.length >= PEEK_MAX_CHUNKS) break
  }
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  if (trimmed === '' && ended) {
    return { head, ended, refusal: EMPTY_STREAM_REFUSAL }
  }
  if (!jsonLooking) return { head, ended }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    const code = parsed['code'] ?? parsed['errCode'] ?? parsed['errorCode']
    const msg = parsed['msg'] ?? parsed['message'] ?? parsed['error']
    const detail = typeof msg === 'string' && msg.trim() !== '' ? msg.trim() : ''
    const named = code === undefined || code === null || code === 0 || code === '0' ? '' : `code ${String(code)}`
    const sentence = [named, detail].filter(part => part !== '').join(' · ')
    return {
      head,
      ended,
      // The raw envelope is kept for the reset-time reader: `refusal` is a
      // rewritten sentence, so a structured `resetAt` field would be lost before
      // the rate-limit branch could see it.
      body: trimmed,
      refusal: sentence === ''
        ? 'workbuddy answered 200 with a JSON body where a stream was expected'
        : `workbuddy answered 200 with ${sentence}`,
      ...named === '' ? {} : { code: String(code) },
    }
  } catch {
    return {
      head,
      ended,
      body: trimmed,
      refusal: `workbuddy answered 200 with a body that is neither a stream nor an envelope: ${safeMessage(trimmed.slice(0, 200))}`,
    }
  }
}

/**
 * The effort to put back on a request that carries none.
 *
 * Some providers treat the field as mandatory and reject the whole request
 * without it (`glm-5.1` answers HTTP 400 / 11133 "the request parameters were
 * rejected by the model provider", although the same request with `off` or any
 * rung of its ladder is served). The model's own declared default is what a
 * client that expresses no preference should get.
 *
 * A default outside the model's own ladder is not sent: answering the refusal
 * with a level the upstream also refuses would spend a second call to produce
 * the same error.
 */
function declaredEffortOf(catalog: WorkBuddyCatalog, modelId: string): string | undefined {
  const model = rosterFor(catalog).find((entry) => entry.id === modelId)
  const effort = model?.defaultThinkingLevel
  if (effort === undefined || effort === '') return undefined
  const supported = model?.supportedEfforts
  if (supported !== undefined && supported.length > 0 && !supported.includes(effort)) return undefined
  return effort
}

/**
 * The roster a request may target: the user's selection, else the whole catalog.
 *
 * A switch that turned every model off leaves `visible()` empty while the models
 * are still callable, so the full roster is the fallback.
 */
function rosterFor(catalog: WorkBuddyCatalog): readonly WorkBuddyModelInfo[] {
  const visible = catalog.visible()
  if (visible.length > 0) return visible
  return catalog.current()
}

/** The same body with `reasoning_effort` filled in, when it names no effort yet. */
function withReasoningEffort(prepared: string, effort: string): string | undefined {
  let body: unknown
  try {
    body = JSON.parse(prepared)
  } catch {
    return undefined
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const request = body as Record<string, unknown>
  // An empty string is "no preference" spelled differently, not a named level.
  const named = request['reasoning_effort']
  if (typeof named === 'string' && named !== '') return undefined
  request['reasoning_effort'] = effort
  return JSON.stringify(request)
}

/**
 * The upstream's code for "the request parameters were rejected by the model
 * provider": the refusal `glm-5.1` answers a request that carries no effort
 * with. It is a general invalid-parameter code, not an effort-specific one, so
 * the retry it triggers is gated on the request having named no effort at all -
 * that is the one parameter this plugin can tell is missing.
 */
const PARAMETER_REJECTION = /"code"\s*:\s*"?11133\b/

/** True when an upstream failure body means the request overran the model's
 *  context window (OpenAI `context_length_exceeded`, WorkBuddy code 11115 /
 *  "input length too long"). Surfaced as a friendly hint, never auto-truncated. */
function isContextTooLong(body: string): boolean {
  if (body.includes('context_length_exceeded')) return true
  if (body.includes('input length too long')) return true
  if (body.includes('"code":11115')) return true
  if (/exceeds?\s+(the\s+)?(model\s+)?context\s+(window|limit)/iu.test(body)) return true
  return false
}

/**
 * How long a spent or dead session is held out of rotation.
 *
 * `penalize` takes an absolute reset rather than a duration, and the duration
 * itself lives with the pool that owns the hold: see `POOL_HOLD_MS` in
 * `./accounts`. Handing the duration straight to `penalize` once put the reset
 * in 1970, which reads as already past and falls back to the configured
 * cooldown, so the hold never took effect at all.
 */
const holdUntil = (): number => Date.now() + POOL_HOLD_MS

/** Turn an upstream `Retry-After` (seconds) into the absolute reset `penalize` wants. */
function resetFromRetryAfter(seconds: number | undefined): number | undefined {
  if (seconds === undefined) return undefined
  return Date.now() + seconds * 1000
}

/** What a gateway with no usable account answers, and why. */
export interface UnavailableAnswer {
  status: number
  code: string
  detail: string
  /** Present only for a rate limit, which is the only reason with a deadline. */
  retryAfterSeconds?: number
}

/**
 * The answer for a gateway whose every account is present but none is usable.
 *
 * The status follows the reason, not the timestamps. A `session` hold also
 * writes a cooldown, so answering 429 whenever every reset sat in the future
 * told the user to wait out a rate limit when the remedy was to sign in again,
 * and put every other remedy below it out of reach.
 *
 * The remedy is the message: every reason here needs a different one, so the
 * answer names the reason that applies rather than sending the user to a
 * setting that was never the problem.
 *
 * A deadline travels with any answer that contains a rate-limited account, not
 * only with the 429: the host keeps `Retry-After` on a 5xx too, and a mixed pool is
 * the one case where waiting is part of the remedy for a request that will
 * otherwise succeed a minute later. Each host then clamps that wait to its own
 * retry budget, so a long deadline shortens rather than being ignored.
 */
export function unavailableAnswer(
  pool: Pick<WorkBuddyAccountPool, 'unavailableReason'>,
  live: readonly WorkBuddyAccount[],
  now: number,
  modelId: string,
  failures?: ReadonlyMap<UpstreamErrorKind, string>,
): UnavailableAnswer {
  // Only a uniform failure can refine the pool's reason on the discovering turn.
  const cause = failures?.size === 1 ? failures.keys().next().value : undefined
  const reasons = live.map(account => pool.unavailableReason(account.id, now, modelId))
  const only = new Set(reasons).size === 1 ? reasons[0] : undefined
  const limited = live.filter((_, index) => reasons[index] === 'rate-limited')
  // Bounded like every other Retry-After this plugin sends: a hold can
  // legitimately last a day, and handing that to the caller parks it for the
  // whole window on the strength of one number.
  const retryAfterSeconds = limited.length === 0
    ? undefined
    : boundedRetryAfterSeconds(Math.ceil((Math.min(...limited.map(account => Math.max(
      account.cooldownUntilMs,
      account.modelCooldowns[modelId] ?? 0,
    ))) - now) / 1000))
  if (only === 'rate-limited') {
    return { status: 429, code: 'soft_rate', detail: `every account is rate-limited for model ${modelId}`, retryAfterSeconds }
  }
  if (only === 'plan') {
    return {
      status: 400,
      code: 'model_tier',
      detail: `no WorkBuddy account has model ${modelId} in its plan; pick another model, or add an account whose plan includes it`,
    }
  }
  // Transport failures are skipped for this request only. A mixed pool still
  // needs the same answer (and retry window) as the next request.
  if (only === null && cause === 'transport') {
    return {
      status: KIND_STATUS.transport,
      code: 'transport',
      detail: `WorkBuddy could not deliver a response for model ${modelId}; retry the request. ${failures?.get(cause)}`,
    }
  }
  if (only === 'server') {
    if (cause === 'waf_block') {
      return {
        status: KIND_STATUS.waf_block,
        code: 'waf_block',
        detail: 'the upstream gateway (WAF) blocked the request; wait for the block to clear, or change network',
      }
    }
    return {
      status: cause === 'server' ? KIND_STATUS.server : 503,
      code: 'server',
      detail: `every WorkBuddy account is cooling after upstream server errors for model ${modelId}; retry shortly`,
    }
  }
  if (only === 'on hold' && cause === 'hard_credit') {
    return {
      status: KIND_STATUS.hard_credit,
      code: 'hard_credit',
      detail: `every WorkBuddy account is out of credits for model ${modelId}; top up the account, or add another account`,
    }
  }
  if (only === 'restricted by the upstream') {
    return {
      status: 403,
      code: 'account_restricted',
      detail: 'every WorkBuddy account was restricted by the upstream; appeal the restriction in the WorkBuddy console, or add another account',
    }
  }
  const detail = only === 'sign-in expired'
    ? 'every WorkBuddy sign-in for this gateway has expired; sign in again in the desktop app'
    : only === 'sign-in refused'
      ? 'every WorkBuddy sign-in was refused by the upstream; sign in again in the desktop app'
      : only === 'on hold'
        ? `every WorkBuddy account is out of credits or otherwise on hold for model ${modelId}`
        : only === 'under its credit reserve'
          ? 'no account is available within its configured credit reserve'
          : `no WorkBuddy account is available for model ${modelId}`
  if (only === 'sign-in refused' && cause === 'session_dead') {
    return { status: KIND_STATUS.session_dead, code: 'session_dead', detail }
  }
  return { status: 503, code: 'accounts_unavailable', detail, retryAfterSeconds }
}

export function createWorkBuddyShim(options: WorkBuddyShimOptions): WorkBuddyShim {
  const { pool, client, catalog } = options
  const region = options.region
  const logger = options.logger

  const server = createLoopbackServer({ port: options.port, label: 'workbuddy shim', handle, logger })
  const ready = server.ready

  function servedModels() {
    return listedModels(rosterFor(catalog), options.listedIds?.() ?? [])
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!guardsPass(req, res)) return
    const url = requestPathname(req.url)
    if (req.method === 'GET' && (url === '/healthz' || url === '/healthz/')) {
      writeJson(res, 200, { ok: true, pool: pool.status() })
      return
    }
    if (req.method === 'GET' && (url === '/v1/models' || url === '/v1/models/')) {
      writeJson(res, 200, {
        object: 'list',
        data: servedModels().map(model => ({
          id: model.id,
          object: 'model',
          created: 0,
          owned_by: 'workbuddy',
        })),
      })
      return
    }
    if (req.method === 'POST' && (url === '/v1/chat/completions' || url === '/v1/chat/completions/')) {
      await chatCompletions(req, res)
      return
    }
    writeOpenAIError(res, 404, 'not_found', `no such route: ${req.method} ${url}`)
  }

  /**
   * Serve one chat completion, rotating accounts on rate limits.
   *
   * A rate-limited account is cooled for exactly the window the upstream
   * reports (when parseable) and the next account is tried immediately, so a
   * pool with any healthy member never surfaces a 429 to the caller.
   */
  async function chatCompletions(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isJsonContentType(req)) {
      writeOpenAIError(res, 415, 'unsupported_media_type', 'Content-Type must be application/json')
      return
    }

    // The controller is armed before the body is read, and watches the RESPONSE
    // stream rather than the request: `req` emits `close` as soon as the body
    // has been read, which is true of every normal request too, so listening
    // there cannot tell "the client went away" from "we have the body". `res`
    // closing is the client no longer waiting, and an upstream call that outlives
    // it keeps spending the account's credits for output nobody receives.
    const controller = new AbortController()
    res.on('close', () => controller.abort())

    const raw = (await readRequestBody(req)).toString('utf8')
    let body: { model?: unknown; messages?: unknown } | null
    try {
      body = JSON.parse(raw)
    } catch {
      writeOpenAIError(res, 400, 'invalid_request_error', 'body is not valid JSON')
      return
    }
    const modelId = typeof body?.model === 'string' ? body.model.trim() : ''
    if (modelId === '') {
      writeOpenAIError(res, 400, 'invalid_request_error', 'model is required')
      return
    }
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      writeOpenAIError(res, 400, 'invalid_request_error', 'messages must be a non-empty array')
      return
    }
    // The static fallback can omit a saved model until the first live directory arrives.
    if (!servedModels().some(model => model.id === modelId) && catalog.hasLiveRoster()) {
      writeOpenAIError(res, 404, 'not_found', `model not in the WorkBuddy directory: ${modelId}`)
      return
    }

    // Use the same model for the upstream request and per-model account limits.
    let prepared = client.prepareChatBody(body.model === modelId ? raw : JSON.stringify({ ...body, model: modelId }))

    const skipped = new Set<string>()
    const failures = new Map<UpstreamErrorKind, string>()
    let tried = 0
    let transportAttempts = 0
    /** Hosts that failed transport in this request; one failure condemns none of the others. */
    const transportHosts = new Set<string>()
    /** Whether any eligible account this request has not tried belongs to a host that has not failed. */
    const hasUntriedHost = (): boolean => {
      for (const peer of pool.available(Date.now(), modelId, region)) {
        if (!skipped.has(peer.id) && !transportHosts.has(upstreamHostOf(peer))) return true
      }
      return false
    }
    /**
     * Stop trying accounts served by a host that has already timed out.
     *
     * Used only once the transport cap is reached and another host is still
     * waiting: the first failure gets one retry, and after that a peer on the
     * same host only pays the same timeout again while a healthy account behind
     * it waits. A single-host pool never reaches this branch because no other
     * host is left to justify it.
     */
    const skipHost = (host: string): void => {
      for (const peer of pool.list(region)) {
        if (upstreamHostOf(peer) === host) skipped.add(peer.id)
      }
    }
    /**
     * Record one transport failure and answer whether the turn is spent.
     *
     * Up to the cap the next account gets its turn, including a peer on the
     * same host. Past the cap another host still waiting is what keeps the turn
     * alive, and the failed host's remaining peers are skipped so the healthy
     * host is reached without paying their timeouts first.
     */
    const transportSpent = (host: string): boolean => {
      transportHosts.add(host)
      transportAttempts += 1
      if (transportAttempts < MAX_TRANSPORT_ATTEMPTS) return false
      if (!hasUntriedHost()) return true
      skipHost(host)
      return false
    }
    // A 200 whose body ended before its first byte says the upstream answered
    // and then cut the answer off, which is not the host being unreachable. It
    // gets its own count for two reasons: the two failures need opposite
    // remedies, and sharing the transport cap let two dead streams in a row end
    // the turn without ever trying the healthy account behind them (three
    // accounts, two empties: answered 502, never served).
    let emptyStreams = 0
    // Accounts whose sign-in was successfully refreshed once during this
    // request. A second session-dead answer after that refresh is the sign-in
    // itself, not a stale token: retrying it again only rotated the refresh
    // token and spent another attempt on the same account.
    const refreshedSessions = new Set<string>()
    // A retry prefers the same account without advancing round-robin.
    let retryAccountId: string | undefined
    const eligibleAccount = (id: string) =>
      pool.available(Date.now(), modelId, region).find(candidate => candidate.id === id)

    // First acquisition discovers a cold pool before its size sets retry limits.
    if (controller.signal.aborted) return
    const firstAccount = await pool.acquire(modelId, region, skipped)
    const poolSize = pool.list(region).length
    const maxAttempts = Math.max(8, poolSize * 2 + 2)
    const maxEmptyStreams = emptyStreamAttemptsFor(poolSize)
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (controller.signal.aborted) return

      const accountId = attempt === 0 ? firstAccount?.id
        : retryAccountId ?? (await pool.acquire(modelId, region, skipped))?.id
      retryAccountId = undefined
      if (controller.signal.aborted) return
      if (accountId === undefined) break
      // Acquiring, refreshing or awaiting a refusal can race a roster change.
      const account = eligibleAccount(accountId)
      if (account === undefined) continue
      tried += 1

      const credential = account.credential
      let result = await client.chatStream(credential, prepared, controller.signal)
      if (result.ok) {
        // The attached relay stream, not `response.body`: see `relayStreamOf`.
        const reader = relayStreamOf(result.response).getReader()
        if (controller.signal.aborted) {
          cancelReader(reader)
          return
        }
        const cancel = (): void => { void reader.cancel().catch(() => {}) }
        res.once('close', cancel)
        let sawFinish = false
        let expectsTool = false
        let sawOutput = false
        let unreadableFrame = false
        const toolArguments = new ToolArgumentProgress()
        const toolChoices = new Set<number>()
        const pendingTools: Uint8Array[] = []
        let envelopeFailure: Extract<ChatStreamResult, { ok: false }> | undefined
        const headers = result.response.headers
        // A read that died before any byte was written. The relay cannot answer
        // this in-band because no header has been sent yet; the outer loop is
        // where the next account lives.
        let headFailure: string | undefined
        let headIsEmptyStream = false
        const decoder = new TextDecoder()
        const frames: Array<{ raw: string; event: SseEvent | undefined }> = []
        const sse = new SseDecoder((raw, event) => frames.push({ raw, event }))
        const finishChunk = (reason: string): Buffer => Buffer.from(`data: ${JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: reason }],
        })}\n\n`)

        // Preserve the wire frames but release tool calls only after validation.
        const finishTurn = async (completed: boolean, chunk?: Uint8Array): Promise<void> => {
          if (sawFinish && !unreadableFrame) return
          const reason = truncatedStreamReason({
            output: sawOutput, completed, unreadableFrame, openToolArguments: toolArguments.incomplete(expectsTool),
          })
          if (reason !== undefined) throw new Error(reason)
          for (const tool of pendingTools) await writeChunk(res, tool)
          pendingTools.length = 0
          await writeChunk(res, chunk ?? finishChunk(openAIFinishReason(undefined, toolChoices.size > 0)))
          sawFinish = true
        }

        const startStream = (): void => {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
          })
          // Headers before the first token: Node holds them until the first body
          // write, so a slow or queued upstream showed the client no response at
          // all until it produced something. A 200 whose body is not a stream is
          // decided before this, so that answer still reaches the caller as a
          // status and a sentence instead of a stream that never starts.
          res.flushHeaders()
        }
        const failInBand = (chunk: Uint8Array): void => {
          if (controller.signal.aborted || !res.writable) return
          res.write(chunk)
          if (!sawFinish) res.write(finishChunk('stop'))
          res.end('data: [DONE]\n\n')
        }

        const relayFrames = async (finishTail = false): Promise<boolean> => {
          for (const { raw, event } of frames.splice(0)) {
            const chunk = Buffer.from(finishTail ? raw + '\n\n' : raw)
            if (event === undefined) {
              await writeChunk(res, chunk)
              continue
            }
            if (event.data === '[DONE]') {
              await finishTurn(true)
              res.end(chunk)
              return true
            }
            if (event.event !== 'error' && event.data.trim() === '') continue
            const frame = completionFrame(event.data)
            if (frame === undefined) {
              unreadableFrame = true
              await finishTurn(false)
              return true
            }
            if (event.event === 'error' || frame.error != null) {
              // A refusal may echo credentials and carry an empty finish choice.
              const data = frame.choices ? JSON.stringify({ ...frame, choices: [] }) : event.data
              failInBand(eventWithData(raw, redactSecrets(data), finishTail))
              return true
            }
            if (!Array.isArray(frame.choices) || frame.choices.length === 0) {
              await writeChunk(res, chunk)
              continue
            }
            if (sawFinish) continue
            let hasTools = false
            let finished = false
            let changed = false
            for (const [position, choice] of frame.choices.entries()) {
              const index = typeof choice?.index === 'number' && Number.isInteger(choice.index) ? choice.index : position
              const delta = choice?.delta
              if (typeof delta?.content === 'string' && delta.content !== '') sawOutput = true
              if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length === 0) {
                delete delta.tool_calls
                changed = true
              }
              if (toolArguments.add(delta?.tool_calls)) {
                hasTools = true
                sawOutput = true
                toolChoices.add(index)
              }
              const finish = choice?.finish_reason
              if (typeof finish !== 'string' || finish === '' || finish === 'null') continue
              finished = true
              if (finish === 'tool_calls') expectsTool = true
              if (finish === 'stop' && toolChoices.has(index)) {
                choice.finish_reason = 'tool_calls'
                changed = true
              }
            }
            // Text and reasoning can share a tool or finish frame. Deliver them before tool validation.
            if (hasTools || (finished && (pendingTools.length > 0 || expectsTool))) {
              const immediate = []
              for (const [position, choice] of frame.choices.entries()) {
                if (!choice?.delta) continue
                const { tool_calls, ...delta } = choice.delta
                if (Object.keys(delta).length === 0) continue
                immediate.push({ index: choice.index ?? position, delta, finish_reason: null })
                choice.delta = { tool_calls }
              }
              if (immediate.length > 0) {
                const content = { ...frame, choices: immediate, usage: undefined }
                await writeChunk(res, eventWithData(raw, JSON.stringify(content), finishTail))
                changed = true
              }
            }
            const outgoing = changed ? eventWithData(raw, JSON.stringify(frame), finishTail) : chunk
            if (finished) await finishTurn(true, outgoing)
            else if (hasTools) pendingTools.push(outgoing)
            else await writeChunk(res, outgoing)
          }
          return false
        }

        const relayLoop = async (): Promise<void> => {
          // A 200 is not a promise that an answer follows. Read the head before
          // answering: an empty body, or the JSON envelope a channel check
          // answers with, otherwise reached the client framed as a turn that
          // never started, and the refusal sentence reached nobody.
          let head: Uint8Array[] = []
          let ended = false
          try {
            const peeked = await peekAnswerHead(reader)
            if (controller.signal.aborted) return
            head = peeked.head
            ended = peeked.ended
            if (peeked.refusal !== undefined) {
              // A 200 whose body ended before the first byte is the same
              // pre-first-byte failure as a reset: no header was sent, so the
              // next account can still take the turn.
              if (peeked.ended && peeked.refusal === EMPTY_STREAM_REFUSAL) {
                headFailure = peeked.refusal
                headIsEmptyStream = true
                logger?.warn?.(`${LOG_PREFIX}: ${accountLogTag(account.label)} answered 200 with an empty stream; rotating`)
                return
              }
              logger?.warn?.(`${LOG_PREFIX}: ${accountLogTag(account.label)} answered 200 with no stream`)
              // A prompt-screen refusal is the request's, not the account's:
              // rotating spends every sign-in and still answers the same way.
              if (peeked.code === '11128' || unapprovedChannelRefusal(peeked.refusal) !== undefined) {
                writeOpenAIError(res, 400, 'upstream_channel_check', channelCheckRefusal())
                return
              }
              const envelopeKind = classifyEnvelopeCode(peeked.code, peeked.refusal)
              // A 200 envelope can still be an account-level refusal (a rate
              // limit, a spent balance, a dead session, the 11158 plan gate).
              // Answering it as one upstream 502 skipped rotation and left the
              // account at the head of the queue, so the next request hit the
              // same refusal while healthy accounts sat idle.
              if (envelopeKind === 'soft_rate' || envelopeKind === 'hard_credit'
                || envelopeKind === 'session_dead' || envelopeKind === 'account_restricted'
                || envelopeKind === 'model_tier') {
                // Apply the same account and session rules as an HTTP refusal.
                envelopeFailure = {
                  ok: false, status: 200, kind: envelopeKind,
                  message: peeked.body ?? peeked.refusal,
                  retryAfter: retryAfterSeconds(headers),
                }
                return
              }
              writeOpenAIError(res, 502, 'upstream_error', peeked.refusal)
              return
            }
          } catch (error: unknown) {
            // A stream that dies before its first byte has not committed a 200:
            // no header has been written, so this is still an account attempt
            // that can fail over. Answering it in-band ended the turn on the
            // first sign-in even when a healthy one was queued behind it.
            headFailure = safeMessage(error)
            logger?.warn?.(`${LOG_PREFIX}: ${accountLogTag(account.label)} failed before its first byte; rotating`)
            return
          }
          logger?.info?.(`${LOG_PREFIX}: served by ${accountLogTag(account.label)}`)
          startStream()
          let headIndex = 0
          try {
            for (;;) {
              // The bytes the peek already took are replayed first, in order.
              const replayed = headIndex < head.length ? head[headIndex++] : undefined
              const { done, value } = replayed !== undefined
                ? { done: false, value: replayed }
                : ended ? { done: true, value: undefined } : await reader.read()
              if (done || value === undefined) break
              if (!res.writable) return
              sse.push(decoder.decode(value, { stream: true }))
              if (await relayFrames()) return
            }
            const rest = decoder.decode()
            if (rest !== '') sse.push(rest)
            sse.finish()
            if (await relayFrames(true)) return
            if (controller.signal.aborted) return
            await finishTurn(false)
            res.end('data: [DONE]\n\n')
          } catch (error: unknown) {
            if (controller.signal.aborted) return
            logger?.warn?.(LOG_PREFIX + ': upstream stream failed mid-flight', error instanceof Error ? error.name : 'unknown error')
            failInBand(Buffer.from(`data: ${JSON.stringify({
              error: { message: safeMessage(error), type: 'upstream_error' },
            })}\n\n`))
          }
        }
        try {
          await relayLoop()
        } finally {
          res.off('close', cancel)
          cancelReader(reader)
        }
        if (headFailure !== undefined) {
          // Still before the first client byte: the account is skipped for this
          // request and the next one gets the turn. The two causes are counted
          // apart: a transport failure means the host never answered twice, and
          // stopping there saves one timeout per sign-in; an empty stream means
          // the host answered and cut the answer off, which says nothing about
          // the accounts behind it, so it must not end the turn early.
          failures.set('transport', headFailure.slice(0, 200))
          skipped.add(account.id)
          let spent: boolean
          if (headIsEmptyStream) {
            emptyStreams += 1
            spent = emptyStreams >= maxEmptyStreams
          } else {
            // The cap keeps a host-wide outage from costing one timeout per
            // sign-in, but it must not strand a healthy account behind an
            // unreachable host: a pool can hold sign-ins served by different
            // gateways, so a host that has not failed yet earns one more turn.
            spent = transportSpent(upstreamHostOf(account))
          }
          if (spent) break
          continue
        }
        if (envelopeFailure === undefined) return
        result = envelopeFailure
      }

      if (result.kind === 'session_dead') {
        const current = eligibleAccount(accountId)
        if (current === undefined) continue
        // A rescan can replace the sign-in during either the chat or the refresh.
        const needsRefresh = current.credential.accessToken === credential.accessToken && !refreshedSessions.has(accountId)
        const outcome = needsRefresh ? await pool.refreshAccountOutcome(accountId) : undefined
        const latest = needsRefresh ? eligibleAccount(accountId) : current
        if (latest === undefined) continue
        if (outcome === 'refreshed' || latest.credential.accessToken !== credential.accessToken) {
          refreshedSessions.add(accountId)
          retryAccountId = accountId
          continue
        }
        if (outcome === 'failed') {
          // A failed refresh endpoint leaves this sign-in usable on later turns.
          logger?.warn?.(`${LOG_PREFIX}: ${accountLogTag(account.label)} could not refresh its sign-in; trying the next account without holding it`)
          skipped.add(accountId)
          failures.set('transport', 'could not refresh the sign-in')
          continue
        }
      }
      if (result.kind === 'client' && PARAMETER_REJECTION.test(result.message) && !controller.signal.aborted) {
        const effort = declaredEffortOf(catalog, modelId)
        const fallback = effort === undefined ? undefined : withReasoningEffort(prepared, effort)
        if (fallback !== undefined) {
          logger?.info?.(`${LOG_PREFIX}: ${modelId} refused a request that named no effort; retrying with the model's declared default`)
          prepared = fallback
          retryAccountId = accountId
          continue
        }
      }
      if (result.kind === 'client' || result.kind === 'not_found' || result.kind === 'aborted') {
        if (isContextTooLong(result.message)) {
          writeOpenAIError(
            res,
            400,
            'context_length_exceeded',
            `the conversation exceeds ${modelId}'s context window. Shorten the conversation, start a new chat, or pick a model with a larger window (e.g. hy4-preview).`,
          )
          return
        }
        const unapproved = unapprovedChannelRefusal(result.message)
        if (unapproved !== undefined) {
          writeOpenAIError(res, 400, 'upstream_channel_check', unapproved)
          return
        }
        writeOpenAIError(
          res,
          KIND_STATUS[result.kind],
          result.kind,
          `workbuddy upstream ${result.kind} (http ${result.status}); attempts: ${tried}; ${result.message.slice(0, 400)}`,
        )
        return
      }

      failures.set(result.kind, result.message.slice(0, 200))
      if (result.kind === 'transport') {
        skipped.add(account.id)
        // Same rule as the pre-first-byte branch: the cap stops a host-wide
        // outage from costing a timeout per sign-in, while an untried host
        // still gets its turn.
        if (transportSpent(upstreamHostOf(account))) break
        logger?.warn?.(`${LOG_PREFIX}: ${accountLogTag(account.label)} transport failure; rotating`)
        continue
      }

      if (result.kind === 'soft_rate') {
        // Cool only this model on this account; the account's other models stay
        // usable (the upstream explicitly allows switching to another model).
        // The later of the upstream's own `Retry-After` and its body reset is
        // the one that keeps the account out for the whole window. Taking a
        // shorter body value over a longer header brought it back while the
        // limit was still standing.
        //
        // A body reset that has already passed is not an answer, though — it is
        // a stale or clock-skewed timestamp, and taking it over a live header
        // dropped the account onto the 60 s default while the upstream had
        // named a window of minutes.
        const bodyReset = parseRateLimitReset(result.message)
        const headerReset = resetFromRetryAfter(result.retryAfter)
        const resetAtMs = bodyReset !== undefined && bodyReset > Date.now()
          ? (headerReset === undefined ? bodyReset : Math.max(bodyReset, headerReset))
          : headerReset
        pool.penalize(account.id, resetAtMs, modelId)
      } else if (result.kind === 'model_tier') {
        // The plan gate clears only when the subscription changes, so this model
        // stays out of this account's rotation for a day rather than for the
        // upstream's rate-limit window. The account itself is not cooled: it
        // serves every other model, and parking it would take those away too.
        pool.blockModel(account.id, modelId, Date.now() + MODEL_TIER_HOLD_MS)
      } else if (result.kind === 'account_restricted') {
        // The vendor restricted this account, and no retry with the same sign-in
        // lifts it. It takes the hold rather than a cooldown: the window is a
        // guess at when an operator might revisit the appeal, not a limit that
        // expires, and the pool reports the reason rather than "rate-limited".
        pool.penalize(account.id, holdUntil(), undefined, 'restricted')
      } else if (result.kind === 'hard_credit' || result.kind === 'session_dead') {
        // A spent account and a dead session do not come back on their own: the
        // credit balance has to change, or the user has to sign in again. The
        // default cooldown window is sized for a limit that expires, and the
        // two-hour cap above it exists to bound a mis-parsed reset, so this
        // hold names itself as one and is held until the next balance read or a
        // manual cooldown reset rather than returning to the head of the queue
        // every minute.
        //
        // The reason travels with the hold because only one of the two clears on
        // a balance read: a probe that finds credits says nothing about a
        // sign-in the upstream still refuses, and releasing both let a 401'ing
        // account back to the head of the queue on every probe cycle.
        pool.penalize(
          account.id,
          holdUntil(),
          undefined,
          result.kind === 'hard_credit' ? 'spent' : 'session',
        )
      } else {
        // A 5xx or a WAF page is not a frequency wall: it takes the configured
        // window on this account without inflating the limit-hit count or
        // stretching the next rate limit's backoff.
        pool.penalize(account.id, undefined, undefined, false, 'server')
      }
      logger?.warn(
        `${LOG_PREFIX}: ${accountLogTag(account.label)} ${result.kind} on ${modelId} ` +
          `(attempt ${attempt + 1}/${maxAttempts}); rotating`,
      )
    }

    const accounts = pool.list(region)
    if (accounts.length === 0) {
      writeOpenAIError(
        res,
        401,
        'not_signed_in',
        'no WorkBuddy credential found; sign in on the desktop app (or set WORKBUDDY_AUTH_FILE)',
      )
      return
    }
    const live = accounts.filter(account => !pool.isDisabled(account.id))
    if (live.length === 0) {
      writeOpenAIError(
        res,
        403,
        'accounts_switched_off',
        'every account for this gateway is switched off in the plugin panel; switch one back on',
      )
      return
    }
    const answer = unavailableAnswer(pool, live, Date.now(), modelId, failures)
    if (answer.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(answer.retryAfterSeconds))
    writeOpenAIError(res, answer.status, answer.code, answer.detail)
  }

  return {
    ready,
    port: server.port,
    baseUrl: server.baseUrl,
    close: server.close,
  }
}
