/**
 * Trae SOLO ↔ OpenAI relay translation.
 *
 * The layer that makes a Trae model answer an OpenAI client: it translates the
 * request envelope, then translates the answer back. `src/shim.ts` — which is
 * bound to the WorkBuddy pool, upstream client and catalog — is untouched by
 * this.
 */
import type { TraeStreamEvent } from './trae-sse'
import { SseDecoder, decodeTraeEvent } from './trae-sse'
import { brokenFrameData, bridgeOpenAIStream, cancelReader, PEEK_MAX_BYTES, PEEK_MAX_CHUNKS, redactSecrets, replaySource, retryAfterHeader, withRelayStream, type ReplayReadResult } from './loopback'
import { readErrorBody } from './upstream'

/** What the gateway must answer when Trae refuses inside the stream. */
export interface TraeFailure {
  code?: number
  message: string
  extra?: unknown
}

export type TraeRelayErrorKind = 'hard_credit' | 'soft_rate' | 'authentication' | 'client' | 'server'

/**
 * The failure class of a refused peek, carried on the response the peek returns.
 *
 * A status code alone cannot separate "this sign-in answered nothing" from "the
 * service is down for everyone": both are 502, and only the first belongs to
 * the account. The gateway reads the class from this header.
 */
export const TRAE_FAILURE_KIND_HEADER = 'x-wtq-failure-kind'

/** Let immediate refusals win before forwarding a queued turn's heartbeats. */
const PEEK_OUTPUT_GRACE_MS = 1_000

/**
 * Words a Trae refusal uses for a sign-in the upstream no longer accepts.
 *
 * Trae answers a stale login inside the stream, on the same `event: error`
 * frame a bad request uses, and it often carries no code at all — the sentence
 * is the whole refusal. Matching only on the code answered those as a 502
 * server failure, which is the one class the gateway does not rotate on, so
 * every request paid one round trip and the healthy sign-ins beside it were
 * never tried. The Qoder path in this same plugin classifies the identical
 * frame as an authentication failure.
 *
 * The list is English because those are the sentences this plugin has seen on
 * the wire. A code-less refusal in any other language falls to the `server`
 * class below: the turn is answered 502 and no account is cooled. Widening the
 * list needs a captured frame, because a phrase that also appears in a real
 * outage would cool healthy sign-ins.
 */
const TRAE_SIGN_IN_PATTERN = /login expired|not logged in|unauthori[sz]ed|invalid token|token.*(expire|invalid)|\b9095\b/i

interface OpenAIToolCallDelta {
  index: number
  id?: string
  type?: 'function'
  function?: { name?: string; arguments?: string }
}

/** Trae's tool calls arrive under either `function_call` or `function`. */
export function normalizeTraeToolCalls(value: unknown): OpenAIToolCallDelta[] {
  if (!Array.isArray(value)) return []
  const calls: OpenAIToolCallDelta[] = []
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue
    const record = raw as Record<string, unknown>
    const rawFunction = typeof record['function_call'] === 'object' && record['function_call'] !== null
      ? record['function_call'] as Record<string, unknown>
      : typeof record['function'] === 'object' && record['function'] !== null
        ? record['function'] as Record<string, unknown>
        : {}
    const fn: { name?: string; arguments?: string } = {
      ...typeof rawFunction['name'] === 'string' ? { name: rawFunction['name'] } : {},
      ...typeof rawFunction['arguments'] === 'string' ? { arguments: rawFunction['arguments'] } : {},
    }
    calls.push({
      index: typeof record['index'] === 'number' ? record['index'] : calls.length,
      ...typeof record['id'] === 'string' ? { id: record['id'] } : {},
      ...record['type'] === 'function' ? { type: 'function' as const } : {},
      ...Object.keys(fn).length === 0 ? {} : { function: fn },
    })
  }
  return calls
}

/**
 * A code wherever the frame chose to put it: top level, or one level down.
 *
 * The nested containers spell it as a string (`"errorCode": "1005"`), so both
 * spellings are read; the floor below is what keeps a success-range code from
 * counting as a refusal.
 */
function numericCodeOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return numeric
  }
  return undefined
}

/** A JSON document a frame hid inside its `message` field. */
function embeddedJson(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch { /* not a document; the text stays the message */ }
  return undefined
}

/**
 * Recognise the failure Trae hides in an otherwise healthy stream.
 *
 * The shape decides, not the event name. A refusal has arrived as `event:
 * error`, as a bare top-level `code`, nested under `error`/`details`, as a JSON
 * document inside `message`, and on the `output` and `done` event names - which
 * the shape decoder files as an empty delta and a terminator, so a refusal that
 * arrived either way was answered with an empty 200 turn and no error at all.
 *
 * Two boundaries keep the widening honest. A frame that already carries output
 * is content, whatever else it says: the peek stops at the first byte of a
 * reply, and a refusal only counts when the turn produced nothing. And a bare
 * code in the 400..1004 band counts for nothing on its own - Trae's business
 * codes start at 1005 and its wire errors sit at 4000 and above, while that
 * band is where bookkeeping frames carry codes that are not refusals, so a code
 * there needs a message to name the failure. Bookkeeping frames themselves
 * (usage, queue, progress) are never refusals.
 */
export function traeFailureOf(decoded: TraeStreamEvent): TraeFailure | undefined {
  if (decoded.type === 'usage' || decoded.type === 'queue' || decoded.type === 'progress') return undefined
  if (decoded.type === 'delta' && (decoded.text !== ''
    || (decoded.reasoning !== undefined && decoded.reasoning !== '')
    || normalizeTraeToolCalls(decoded.toolCalls).length > 0)) return undefined
  const payload = decoded.type === 'unknown'
    ? decoded.data as Record<string, unknown> | undefined
    : decoded.raw
  if (payload === undefined) return undefined
  const eventName = decoded.event
  let code = numericCodeOf(payload['code'])
  let message = typeof payload['message'] === 'string' ? payload['message'] : ''
  let extra = payload['extra']
  // Whether the words came from an error-shaped place. A frame that names its
  // own error is a refusal whatever else it carries, while a bare `message` is
  // too generic to be one on its own.
  let named = false
  // A container that arrived as a bare string is the message. Trae spells a
  // refusal `{"error":"Login expired"}` as often as it spells one with a code,
  // and reading only the object form let those through as an empty turn.
  const flat = typeof payload['error'] === 'string' ? payload['error']
    : typeof payload['details'] === 'string' ? payload['details']
      : undefined
  if (message === '' && flat !== undefined && flat.length > 0) {
    message = flat
    named = true
  }
  if (code === undefined) {
    for (const container of [payload['error'], payload['details']]) {
      if (typeof container !== 'object' || container === null || Array.isArray(container)) continue
      const record = container as Record<string, unknown>
      const found = numericCodeOf(record['code'] ?? record['errorCode'])
      if (found === undefined && (message !== '' || typeof record['message'] !== 'string')) continue
      if (found !== undefined) code = found
      if (message === '' && typeof record['message'] === 'string') {
        message = record['message']
        named = true
      }
      if (extra === undefined) extra = record['extra']
      if (found !== undefined) break
    }
  }
  if (code === undefined && message !== '') {
    const embedded = embeddedJson(message)
    if (embedded !== undefined) {
      code = numericCodeOf(embedded['code'] ?? embedded['errorCode'])
      if (code === undefined) {
        // The document hid its error as a string rather than a code: the same
        // spelling the outer frame uses, one layer down.
        const nested = typeof embedded['error'] === 'string' ? embedded['error']
          : typeof embedded['details'] === 'string' ? embedded['details']
            : undefined
        if (nested !== undefined && nested.length > 0) {
          message = nested
          named = true
        }
      }
      if (code !== undefined && typeof embedded['message'] === 'string') message = embedded['message']
    }
  }
  // A keepalive that happens to carry `code: 0`, or a success-range code, is an
  // acknowledgement rather than a refusal.
  if (code !== undefined && code < 400) code = undefined
  // A code in the undocumented band needs words to be a refusal; above it the
  // code is Trae's own and speaks for itself.
  if (code !== undefined && code < 1005 && message.trim() === '') code = undefined
  if (eventName !== 'error' && code === undefined && !named) return undefined
  return {
    ...code === undefined ? {} : { code },
    message,
    ...extra === undefined ? {} : { extra },
  }
}

/**
 * The wait a Trae failure asks for, when it asks.
 *
 * A queue or limit frame carries it inside its message as a JSON document, the
 * same envelope Qoder uses. Reading it is what lets a queued Trae account be
 * answered 429 with the wait and rotated past, instead of a 502 that ends the
 * turn.
 */
export function traeRetryAfterSeconds(failure: TraeFailure): number | undefined {
  const embedded = embeddedJson(failure.message)
  const direct = Number(embedded?.['retryAfterSeconds'])
  if (Number.isFinite(direct) && direct > 0) return direct
  const extra = typeof failure.extra === 'object' && failure.extra !== null
    ? failure.extra as Record<string, unknown>
    : undefined
  const nested = Number(extra?.['retryAfterSeconds'])
  return Number.isFinite(nested) && nested > 0 ? nested : undefined
}

/**
 * A readable message for a failure. Trae's own text is often a generic apology
 * that contradicts the code, so it rides along as detail rather than becoming
 * the message.
 */
export function describeTraeFailure(failure: TraeFailure): string {
  const parts: string[] = []
  if (failure.code !== undefined) parts.push(`code ${failure.code}`)
  if (failure.extra !== undefined) {
    const extra = typeof failure.extra === 'string' ? failure.extra : JSON.stringify(failure.extra)
    if (extra !== '') parts.push(extra.slice(0, 200))
  }
  const detail = failure.message.trim()
  // Redacted here, at the one function that assembles this text, because the
  // frame it builds is sent straight to the client: an upstream error frame
  // that quotes the request it was sent carries the credential in `message`,
  // and `extra` is an opaque diagnostic object that may carry it too.
  //
  // The leading separator is dropped when there is nothing in front of it: a
  // refusal with no code and no extra would otherwise be assembled as
  // " · upstream: ...", and that stray bullet reaches the client in the error
  // frame and in the peeked 502 body.
  const head = parts.join(' · ')
  const text = detail === '' ? head : head === '' ? `upstream: ${detail}` : `${head} · upstream: ${detail}`
  // A refusal with neither a code nor words still has to say something: an
  // empty message left the client with an error frame that named nothing at
  // all, and the log with nothing to read either.
  return redactSecrets(text === '' ? 'Trae SOLO refused the request' : text)
}

/**
 * HTTP status + error kind for an in-stream failure.
 *
 * `1005` is a subscription gate: 402 is what makes a client stop rather than
 * retry, and it is truthful.
 *
 * Everything else follows the class of Trae's own code. Trae reports its
 * outages inside the stream, on the same `event: error` frame a bad request
 * uses, so flattening all of them to 400 told a client that a dead upstream was
 * its own fault - and a client retries 5xx, never 400. The codes are >= 4000 on
 * the wire, so the leading digit is the class. A frame with no code at all is
 * upstream's fault too: there is no client mistake the gateway could name.
 */
export function classifyTraeFailure(failure: TraeFailure): { status: number; kind: TraeRelayErrorKind; retryAfterSeconds?: number } {
  if (failure.code === 1005) return { status: 402, kind: 'hard_credit' }
  const code = failure.code
  // A queue or limit frame names its own wait, inside its message as a JSON
  // document. Answering it as a server failure told the client to retry at once
  // and kept this sign-in out of the rotation, where the Qoder path answers
  // 429 with the wait and moves to the next one.
  const retryAfterSeconds = traeRetryAfterSeconds(failure)
  if (retryAfterSeconds !== undefined) return { status: 429, kind: 'soft_rate', retryAfterSeconds }
  // Read before the code bands: a code-less frame whose sentence names the
  // sign-in is the same refusal a 401 carries, and it is the shape Trae uses
  // most often for one.
  if (TRAE_SIGN_IN_PATTERN.test(`${code ?? ''} ${failure.message}`)) {
    return { status: 401, kind: 'authentication' }
  }
  if (code === undefined) return { status: 502, kind: 'server' }
  if (code >= 5000) return { status: 502, kind: 'server' }
  if (code >= 4290 && code < 4300) return { status: 429, kind: 'client' }
  return { status: 400, kind: 'client' }
}

export interface TraeRelayOptions {
  /** Injected for reproducible chunk ids. */
  id?: string
  created?: number
  /**
   * Told about a failure that arrived after output had already started.
   *
   * The stream itself ends in a shape the client can finish on, so the error
   * never reaches it as a stream error and would otherwise leave nothing
   * behind at all. This is how the gateway still records it.
   */
  onFailure?: (error: unknown) => void
  /**
   * How long a refusal body may take to read before the socket is dropped.
   *
   * The shipped bound is ten seconds; this seam exists so the check that the
   * bound is real does not have to sit it out.
   */
  refusalReadMs?: number
}

/**
 * Translate a Trae byte stream into an OpenAI chat-completion SSE stream.
 *
 * Terminal behaviour is the part worth stating: Trae may send both an `event:
 * done` and a trailing `[DONE]`, so exactly one finish chunk goes out; a clean
 * EOF with no done event still gets one, because a client waits for a non-null
 * `finish_reason` before it stops; and exactly one `data: [DONE]` closes it.
 */
export function bridgeTraeStream(
  source: ReadableStream<Uint8Array>,
  model: string,
  options: TraeRelayOptions = {},
): ReadableStream<Uint8Array> {
  const sse = new SseDecoder()
  return bridgeOpenAIStream(source, model, options, function* (text, eof) {
    const events = sse.push(text)
    if (eof) events.push(...sse.finish())
    for (const event of events) {
      if (event.data === '[DONE]') {
        yield 'done'
        return
      }
      const decoded = decodeTraeEvent(event)
      const failure = traeFailureOf(decoded)
      if (failure !== undefined) {
        // The gateway uses this frame to classify a refusal after output began.
        throw Object.assign(new Error(describeTraeFailure(failure)), { traeFailure: failure })
      }
      if (decoded.type === 'unknown') {
        yield brokenFrameData(decoded.data) ? 'unreadable' : 'keepalive'
      } else if (decoded.type === 'delta') {
        const delta: Record<string, unknown> = {}
        if (decoded.text !== '') delta['content'] = decoded.text
        if (decoded.reasoning) delta['reasoning_content'] = decoded.reasoning
        const calls = normalizeTraeToolCalls(decoded.toolCalls)
        if (decoded.toolCalls !== undefined && (!Array.isArray(decoded.toolCalls) || calls.length !== decoded.toolCalls.length)) {
          yield 'unreadable'
        }
        if (calls.length > 0) delta['tool_calls'] = calls
        if (Object.keys(delta).length > 0) yield { delta }
        else if (!decoded.finishReason) yield 'keepalive'
        if (decoded.finishReason) yield { finish: decoded.finishReason }
      } else if (decoded.type === 'done') {
        yield { finish: decoded.finishReason }
      } else if (decoded.type === 'usage') {
        // Trae cache reads are already included in prompt_tokens.
        const details = {
          ...decoded.cacheReadTokens === undefined ? {} : { cached_tokens: decoded.cacheReadTokens },
          ...decoded.cacheWriteTokens === undefined ? {} : { cache_write_tokens: decoded.cacheWriteTokens },
        }
        yield { usage: {
          ...decoded.inputTokens === undefined ? {} : { prompt_tokens: decoded.inputTokens },
          ...decoded.outputTokens === undefined ? {} : { completion_tokens: decoded.outputTokens },
          ...decoded.totalTokens === undefined ? {} : { total_tokens: decoded.totalTokens },
          ...Object.keys(details).length === 0 ? {} : { prompt_tokens_details: details },
        } }
      } else yield 'keepalive'
    }
  })
}

/**
 * Turn one gateway response into something an OpenAI client can consume.
 *
 * A non-2xx answer becomes a JSON error. A 2xx answer is peeked briefly: a
 * failure that arrives before any output is turned into a real HTTP error
 * rather than a 200 stream that ends empty, and everything peeked is replayed
 * so no output is lost.
 */
export async function openTraeResponse(
  response: Response,
  model: string,
  options: TraeRelayOptions = {},
): Promise<Response> {
  if (!response.ok) {
    // The upstream's own HTTP status is already meaningful (401 means the
    // sign-in died, 429 a rate limit) and flattening it through the in-stream
    // code classifier would throw that away.
    //
    // The body is read to a bound rather than with `text()`: an error page that
    // is huge, or one whose socket never closes, would otherwise hold this turn
    // (and the account's whole timeout budget) before the 1024-byte preview was
    // even cut. Qoder's relay reads its refusals the same way.
    const detail = await readErrorBody(response, 1024, undefined, options.refusalReadMs)
    return Response.json(
      {
        error: {
          // Redacted here as well as by the gateway's writer: an echoed request
          // in this body carries the header that was sent to Trae, and this
          // response is a value other code paths may read directly.
          message: detail === '' ? `Trae SOLO returned HTTP ${response.status}` : redactSecrets(detail),
          type: 'upstream_error',
          code: response.status,
        },
      },
      { status: response.status },
    )
  }
  const source = response.body
  if (source === null) {
    return Response.json(
      { error: { message: `Trae SOLO response ${response.status} carried no body`, type: 'upstream_error', code: 502 } },
      { status: 502, headers: { [TRAE_FAILURE_KIND_HEADER]: 'empty_stream' } },
    )
  }
  const reader = source.getReader()
  const decoder = new TextDecoder()
  const sse = new SseDecoder()
  const buffered: Uint8Array[] = []
  let bufferedBytes = 0
  let sawOutput = false
  let sawFrame = false
  let failure: TraeFailure | undefined
  let ended = false
  let terminal = false
  let graceDeadline = 0
  let pendingRead: Promise<ReplayReadResult> | undefined
  const inspect = (events: ReturnType<SseDecoder['push']>): void => {
    for (const event of events) {
      sawFrame = true
      const decoded = decodeTraeEvent(event)
      if (graceDeadline === 0 && (decoded.type === 'queue' || decoded.type === 'progress')) {
        graceDeadline = Date.now() + PEEK_OUTPUT_GRACE_MS
      }
      terminal ||= decoded.type === 'done' || (decoded.type === 'delta' && decoded.finishReason !== undefined)
      if (decoded.type === 'delta' && (decoded.text !== ''
        || (decoded.reasoning !== undefined && decoded.reasoning !== '')
        || normalizeTraeToolCalls(decoded.toolCalls).length > 0)) sawOutput = true
      failure ??= traeFailureOf(decoded)
      if (sawOutput || failure !== undefined || terminal) break
    }
  }
  try {
    while (buffered.length < PEEK_MAX_CHUNKS && bufferedBytes < PEEK_MAX_BYTES) {
      const read = reader.read()
      pendingRead = read
      // The relay owns this read after the grace ends, including its rejection.
      read.catch(() => {})
      let timer: ReturnType<typeof setTimeout> | undefined
      let next: ReplayReadResult | undefined
      try {
        next = graceDeadline === 0 ? await read : await Promise.race([
          read,
          new Promise<undefined>(resolve => {
            timer = setTimeout(() => resolve(undefined), Math.max(0, graceDeadline - Date.now()))
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      if (next === undefined) break
      pendingRead = undefined
      if (next.done) {
        ended = true
        // Flush the tail: a stream cut off before its blank line holds exactly
        // the failure this peek exists to catch, and `push` alone never
        // dispatches it. The decoder is flushed first for the same reason the
        // relay's is: bytes of a split character would otherwise be dropped
        // before the tail they belong to is read.
        const rest = decoder.decode()
        inspect(rest === '' ? sse.finish() : [...sse.push(rest), ...sse.finish()])
        break
      }
      buffered.push(next.value)
      bufferedBytes += next.value.byteLength
      inspect(sse.push(decoder.decode(next.value, { stream: true })))
      if (sawOutput || failure !== undefined || terminal) break
    }
  } catch (error: unknown) {
    // Both `reader.read()` and `SseDecoder.push` throw - the latter by design on
    // an over-long line. Without this the reader was never cancelled, so the
    // upstream socket stayed open until its own idle timeout while the caller
    // saw a 500 that named a parse failure rather than the truncated read.
    cancelReader(reader)
    throw error
  }
  // Nothing has been forwarded yet, so a failure found here can still become a
  // real status code. Once output has started, the stream is already committed.
  if (failure !== undefined && !sawOutput) {
    // A host's capture clone can keep tee cancellation pending until EOF.
    cancelReader(reader)
    const { status, kind, retryAfterSeconds } = classifyTraeFailure(failure)
    const wait = retryAfterHeader(retryAfterSeconds)
    return Response.json(
      { error: { message: describeTraeFailure(failure), type: 'upstream_error', code: kind === 'hard_credit' ? 402 : status } },
      {
        status,
        headers: {
          [TRAE_FAILURE_KIND_HEADER]: kind,
          ...wait === undefined ? {} : { 'Retry-After': wait },
        },
      },
    )
  }
  // Comments and whitespace produce no SSE event.
  if (ended && !sawFrame) {
    reader.releaseLock()
    return Response.json(
      { error: { message: 'Trae SOLO returned an empty answer stream', type: 'upstream_error', code: 502 } },
      { status: 502, headers: { [TRAE_FAILURE_KIND_HEADER]: 'empty_stream' } },
    )
  }
  const replayed = replaySource(buffered, reader, ended, pendingRead)
  const relay = bridgeTraeStream(replayed, model, options)
  return withRelayStream(new Response(relay, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  }), relay)
}
