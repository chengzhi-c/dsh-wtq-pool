/** Shared HTTP guards, response handling and error redaction for the gateways and DSH panel. */

import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import { LOG_PREFIX } from './log'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/** Strip the port, and unwrap an IPv6 bracket, so only the host name remains. */
function hostnameOfHost(host: string): string {
  let hostname = host.trim().toLowerCase()
  if (hostname.startsWith('[')) {
    const end = hostname.indexOf(']')
    return end === -1 ? hostname : hostname.slice(0, end + 1)
  }
  // A bare IPv6 literal carries its own colons and no port, so the port-stripping
  // below would otherwise eat everything after the first one and answer with a
  // fragment nothing matches. `::1` is the spelling a hand-written client sends.
  if (hostname.split(':').length > 2) return hostname
  const colon = hostname.lastIndexOf(':')
  if (colon !== -1 && /^\d+$/.test(hostname.slice(colon + 1))) hostname = hostname.slice(0, colon)
  return hostname
}

/** Host must name loopback; drops DNS-rebinding attempts before routing. */
export function hostIsLoopback(host: string | undefined): boolean {
  if (host === undefined || host.trim() === '') return false
  return LOOPBACK_HOSTS.has(hostnameOfHost(host))
}

/**
 * The pathname of a request target.
 *
 * `req.url` keeps the query string and may be an absolute-form proxy target;
 * routing compared it whole, so `?api-version=…` or `GET http://host/v1/…`
 * answered 404 on every route.
 */
export function requestPathname(raw: string | undefined): string {
  if (raw === undefined || raw === '') return '/'
  try {
    return new URL(raw, 'http://127.0.0.1').pathname
  } catch {
    return '/'
  }
}

/** A present Origin must be loopback; non-browser clients send none and pass. */
export function originIsLoopback(origin: string | undefined): boolean {
  if (origin === undefined || origin.trim() === '') return true
  try {
    const { hostname } = new URL(origin)
    return LOOPBACK_HOSTS.has(hostname)
  } catch {
    return false
  }
}

/** Chat POSTs must carry a JSON body type (blocks simple-request CSRF). */
export function isJsonContentType(req: IncomingMessage): boolean {
  const type = req.headers['content-type']
  return typeof type === 'string' && type.trim().toLowerCase().startsWith('application/json')
}

/**
 * Host-managed connections may omit authorization or use a sentinel; manually
 * configured providers send their own bearer. Vendor credentials come from
 * the pool, while the loopback Host / Origin guards restrict access.
 */
export function bearerAccepted(req: IncomingMessage): boolean {
  const header = req.headers.authorization
  if (typeof header !== 'string') return true
  return /^Bearer\s+(.+)$/i.test(header.trim())
}

export function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    // A client that sniffs the body instead of the header can be talked into
    // reading JSON as markup; every other writer here says so.
    'X-Content-Type-Options': 'nosniff',
    // Nothing any of these routes answers is cacheable: a panel document, a
    // model list and an error are all reads of live state.
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/**
 * An error's text, redacted and bounded, for anything that leaves the process.
 *
 * One copy for the log path and the client path: two copies of a redaction
 * rule are two chances to drift, and the panel's copy had already drifted from
 * the host entry's on the plain-object case.
 */
export function safeMessage(error: unknown): string {
  const text = error && typeof error === 'object' && 'message' in error && (error as { message?: unknown }).message
    ? String((error as { message: unknown }).message)
    : String(error)
  return redactSecrets(text).slice(0, 500)
}

/** The error shape every OpenAI-compatible client expects. */
export function writeOpenAIError(res: ServerResponse, status: number, kind: string, message: string): void {
  writeJson(res, status, { error: { message: redactSecrets(message), type: kind, code: kind } })
}

/**
 * The names whose value is a credential on its own, with nothing before it.
 *
 * `authorization` and the `x-…` header names are deliberately absent: their
 * value starts with a scheme word (`Bearer`, `Cloud-IDE-JWT`), and a rule that
 * treated the whole value as the credential would consume the scheme and print
 * the token after it. The scheme rule in `REDACTIONS` covers those, and it runs
 * on text the array scan has already cleared.
 */
const BARE_CREDENTIAL_KEYS =
  'access_?token|refresh_?token|id_?token|auth_?token|oauth_?token|api_?key|secret|token|' +
  'uid|uin|user[-_]?id|machine[-_]?id|device[-_]?id|x-enterprise-id|x-tenant-id|cookie|set-cookie'

/**
 * Every name whose value is a credential, in any of the shapes it takes.
 *
 * One list for the array scan and the bare rule, so a name cannot fall out of
 * one and leak what the other still covers. The array form has no scheme word
 * and no value that is not a credential, so it takes the whole set.
 */
const CREDENTIAL_KEYS =
  `${BARE_CREDENTIAL_KEYS}|authorization|x-ide-token|x-refresh-token|x-api-key|` +
  'x-cloudide-token|cloud-ide-jwt|cosy-key|cosy-machinetoken|cosy-machineid|cosy-user|' +
  'x-user-id|x-device-id|x-machine-id|x-uid'

/** The key, its separator and the optional JSON escaping a quoted echo adds. */
const CREDENTIAL_KEY_PREFIX = `(?:\\\\{0,2}["']?)\\b(?:${CREDENTIAL_KEYS})(?:\\\\{0,2}["']?\\s*[:=]\\s*)`

/** Where a credential value begins, when that value is an array. */
const CREDENTIAL_ARRAY_OPEN = new RegExp(`(${CREDENTIAL_KEY_PREFIX})\\\\?\\[`, 'gi')

/**
 * A field whose name says it is a credential, and its value.
 *
 * The key and both quotes may carry JSON escaping, because an upstream that
 * quotes the request it was sent nests the credential one escape layer down
 * (`{\"accessToken\":\"…\"}`) — the shape Trae's and Qoder's 401 bodies
 * actually take. The value class carries the base64 punctuation (`+ / =`)
 * and the dot, or a real token would be redacted only up to its first such
 * character and the tail would still reach the client.
 *
 * The value must be at least six characters. A credential can be numeric, so
 * this rule does not require a letter; the field name is the signal. Business
 * codes such as `"code":6004` and `code=11115` stay readable because `code` is
 * deliberately absent from the key list.
 */
const BARE_CREDENTIAL = new RegExp(
  `((?:\\\\{0,2}["']?)\\b(?:${BARE_CREDENTIAL_KEYS})(?:\\\\{0,2}["']?\\s*[:=]\\s*\\\\{0,2}["']?))[A-Za-z0-9_+/.=-]{6,}`,
  'gi',
)

const ACCOUNT_FIELD = /(?<![\w-])(?:(?:x-)?(?:uid|uin|(?:enterprise|tenant|user|account)[-_]?id)|nickname)(?![\w-])/i
const STRUCTURED_FIELD = new RegExp(`(?:${ACCOUNT_FIELD.source})|(?<![\\w-])(?:${CREDENTIAL_KEYS})(?![\\w-])`, 'i')
const STRUCTURED_FIELD_KEY = new RegExp('^(?:' + STRUCTURED_FIELD.source + ')$', 'i')
const ACCOUNT_FIELD_LINE = new RegExp(
  String.raw`(${ACCOUNT_FIELD.source}(?:\\?["'])?(?:[ \t]*[:=,][ \t]*|(?<=-id)[ \t]+))[^\r\n]*`, 'gi',
)

function redactStructuredFields(text: string): string {
  const fieldIndex = text.search(STRUCTURED_FIELD)
  if (fieldIndex < 0) return text
  let start = text.search(/\{\s*["']|\[\s*["'[{]|^\s*"/)
  if (start < 0 || fieldIndex < start) {
    // A raw header owns its whole line; JSON on a later line is a separate body.
    start = text.search(/(?<=\n)[ \t]*[\[{]/)
    if (start < 0) return text.replace(ACCOUNT_FIELD_LINE, '$1[redacted]')
  }

  const prefix = text.slice(0, start).replace(ACCOUNT_FIELD_LINE, '$1[redacted]')
  try {
    const document: unknown = JSON.parse(text.slice(start))
    let changed = false
    const redacted = JSON.stringify(document, function (this: { name?: unknown }, key: string, value: unknown) {
      // Browsers expose header entries as pairs; Node also exposes a flat list.
      const field: unknown = Array.isArray(this) && Number(key) % 2 === 1 ? this[Number(key) - 1]
        : key === 'value' ? this.name : key
      if (typeof field === 'string' && STRUCTURED_FIELD_KEY.test(field)) {
        // The array scanner preserves the formatting of credential-valued arrays.
        if (Array.isArray(value) && !ACCOUNT_FIELD.test(field)) return value
        changed = true
        return '[redacted]'
      }
      const replacement = typeof value === 'string' ? redactStructuredFields(value) : value
      if (replacement !== value) changed = true
      return replacement
    })
    return changed ? prefix + redacted : prefix + text.slice(start)
  } catch {
    // A truncated structured echo no longer has reliable value boundaries.
    return prefix + '[redacted]'
  }
}

/**
 * Credential shapes in any text that leaves this process.
 *
 * The log path redacts these in the host entry; this is the client path, which runs
 * before anything reaches a log and so had no redaction at all. An upstream that
 * quotes the request it was sent — Trae's 401 echoes the `Cloud-IDE-JWT` header —
 * put a live token in the response body the caller reads.
 *
 * Both shapes an echo actually takes are covered: the header form, with whatever
 * scheme the vendor uses (`Bearer COSY.…` for Qoder, `Cloud-IDE-JWT …`,
 * `X-Cloudide-Token …` and `X-Ide-Token …` for Trae, `X-Refresh-Token:` for
 * WorkBuddy), and the field form, in the camelCase spelling this plugin itself
 * sends and parses (`accessToken`, `refreshToken`) as well as the snake_case
 * one a query string carries. Qoder's signed headers ride account and machine
 * identity (`Cosy-User`, `Cosy-Machinetoken`, `X-User-Id`), so they are listed
 * too: an echoed request that prints them identifies the account as surely as
 * a token does. The three-part JWT needs no key at all: it is recognisable on
 * its own, and the opaque prefixes are Qoder's own.
 *
 * Trae's tokens are opaque, not JWTs, so only the scheme rules cover them -
 * which is why every header name the plugin itself sends is listed there. A
 * space-separated echo of one the list missed printed the whole credential, and
 * four were missing: `Cosy-Machineid` (the same value `Cosy-Machinetoken`
 * carries) plus `x-machine-id`, `x-device-id` and `x-uid`, the Trae machine,
 * device and account ids. Qoder's identity headers were listed and Trae's were
 * not, which is the drift the sentence above is meant to prevent.
 *
 * Arrays are not regex work: `redactCredentialArrays` handles them before this
 * list runs, because a bracket cannot be matched by pattern without either
 * stopping inside an element or backtracking on a body that never closes.
 */
const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  // A scheme that carries the credential itself, in either the `Bearer <value>`
  // header form or the `"Cosy-Key":"<value>"` form a quoted JSON echo takes. This
  // runs before the bare-JWT rule below: a JWT replaced first would leave the
  // scheme rule matching the replacement's own text and print a half-redaction.
  // The value is a bounded token run, not `\S+` - the greedy form ate the rest of
  // the line, destroying the fields after it and truncating the body mid-JSON -
  // and the eight-character floor is what keeps a prose word (`invalid Bearer
  // format`) from being taken for a credential.
  [/\b(Bearer|Basic|Digest|Negotiate|NTLM|Cosy-Key|Cosy-Machineid|Cosy-Machinetoken|Cosy-User|Cloud-IDE-JWT|X-Cloudide-Token|X-Ide-Token|X-Refresh-Token|X-Api-Key|X-User-Id|x-device-id|x-machine-id|x-uid)\b([\s:="'\\]{1,6})[A-Za-z0-9_+/.=~-]{8,}/gi, '$1$2[redacted]'],
  // `authorization` alone is not in BARE_CREDENTIAL_KEYS because that rule would
  // eat the scheme word and leave the value behind (`authorization: Bearer …`
  // became `authorization: [redacted] …`). The scheme rule above covers the
  // forms that carry one; this covers the rest - an opaque value sent without a
  // scheme, which is a real shape (`{"authorization":"<opaque>"}` or a raw
  // `Authorization: <opaque>` echo) and had no rule at all.
  //
  // The value must carry a digit: a bare 8+ letter run after this key is far
  // more often prose (`Authorization: required`) than a credential, and the
  // real ones - opaque base64 payloads - carry digits. The scheme rule keeps
  // its digit-free form, because there the scheme word already says it is a
  // credential.
  [/\b(authorization|proxy-authorization)\b([\s:="'\\]{1,6})(?!(?:Bearer|Basic|Digest|Negotiate|NTLM)\b)(?=[A-Za-z0-9_+/.=~-]{8,})(?=[A-Za-z0-9_+/.=~-]*[0-9])[A-Za-z0-9_+/.=~-]+/gi, '$1$2[redacted]'],
  [/\beyJ[A-Za-z0-9_+/.=-]+(?:\.[A-Za-z0-9_+/.=-]+){0,2}/g, '[redacted token]'],
  [/\b(qoder-oauth-token-)[A-Za-z0-9_+/.=-]+/g, '$1[redacted]'],
  [/\b(rt_)[A-Za-z0-9_+/.=-]+/g, '$1[redacted]'],
  // A cookie header carries a whole credential set, not one value: the generic
  // rule stops at the first `;` and would leave every cookie after it. A quoted
  // field value ends at its closing quote when that quote ends the value;
  // anything else consumes the rest of the line, because a malformed quote
  // cannot be trusted to mark the end of a credential.
  [/\b((?:set-)?cookie\s*:\s*)[^\r\n]+/gi, '$1[redacted]'],
  [/\b((?:set-)?cookie)\b((?:\\{0,2}["']?\s*[:=]\s*\\{0,2}))("(?:\\.|[^"\\])*"(?=\s*[,}]|$)|[^\r\n]+)/gi, '$1$2[redacted]'],
  [BARE_CREDENTIAL, '$1[redacted]'],
  // An address names an account as surely as its label does, and this text
  // reaches logs and client-facing errors. Mask it before the path rules below.
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[account]'],
  [/\b[A-Za-z]:[\\/][^\r\n"'<>|]*/g, '[redacted path]'],
  [/\\\\[^\r\n"'<>|]+/g, '[redacted path]'],
  [/(['"])(\/(?!\/)[^'"\r\n]+)\1/g, '$1[redacted path]$1'],
  // An unquoted POSIX absolute path, for the same reason the Windows rule above
  // needs no quotes. It is deliberately narrower than "anything with a slash in
  // it": the extension is required, and a segment may carry spaces but not start
  // with one, so `POST /v1/chat/completions returned 4001` and `and/or` survive
  // intact - that is the actionable half of an error and destroying it would
  // trade a path disclosure for an undiagnosable one.
  [/(?<![\w./])\/(?:[\w.@-]+(?: [\w.@-]+)*\/)+[\w.@-]+(?: [\w.@-]+)*\.[A-Za-z][\w]*/g, '[redacted path]'],
  // The exception the rule above leaves open, named rather than generalised:
  // Trae keeps its credential in `~/.trae-cn/trae-jwt-token`, which has no
  // extension and so matched nothing. The home directory it sits in is the
  // disclosure. Listing the directory is what keeps this narrow enough that
  // ordinary prose stays readable.
  [/(?<![\w./])(?:\/[\w.@-]+)*\/(?:\.trae|\.trae-cn|\.workbuddy|\.qoder)(?:\/[\w.@-]+)*\/?[^\s"'<>|]*/g, '[redacted path]'],
]

/** Scan a credential array while respecting nested brackets and quoted values. */
function arrayEnd(text: string, start: number): number {
  let quote = ''
  let depth = 1
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (quote !== '') {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[') depth += 1
    else if (ch === ']') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/** A truncated credential array consumes the remaining, already bounded input. */
function redactCredentialArrays(text: string): string {
  let out = ''
  let cursor = 0
  CREDENTIAL_ARRAY_OPEN.lastIndex = 0
  for (let match = CREDENTIAL_ARRAY_OPEN.exec(text); match !== null; match = CREDENTIAL_ARRAY_OPEN.exec(text)) {
    const key = match[1]
    const bodyStart = match.index + match[0].length
    const closed = arrayEnd(text, bodyStart)
    const stop = closed === -1 ? text.length : closed
    if (stop === bodyStart) continue
    out += text.slice(cursor, match.index) + key + '[redacted]'
    cursor = stop
    CREDENTIAL_ARRAY_OPEN.lastIndex = stop
  }
  return cursor === 0 ? text : out + text.slice(cursor)
}

/**
 * Strip credential shapes out of text bound for a client.
 *
 * Applied at the one place every gateway error passes through, so a new caller
 * cannot introduce a second unredacted path.
 */
const REDACT_MAX_CHARS = 16_384

export function redactSecrets(text: string): string {
  // Every caller shows at most a few hundred characters of this. Bounding the
  // input keeps a hostile or broken error page from driving the path rules into
  // quadratic backtracking while the whole plugin waits.
  let out = text.slice(0, REDACT_MAX_CHARS)
  out = redactCredentialArrays(redactStructuredFields(out))
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement)
  return out
}

/**
 * The vendor's channel check, answered as what it is.
 *
 * WorkBuddy's upstream inspects the system and assistant turns for wording that
 * belongs to a client it does not serve, and answers business code 11128. The
 * plugin already moves the system prompt into the first user turn and retries
 * once (`chatStream`); a second refusal means the blocked wording is somewhere
 * that move does not reach, or the host changed its screen again. Every account
 * of that region answers the same way, so rotation cannot clear it, and the
 * vendor body is a wall of mixed Chinese and English tips that names no cause a
 * user can act on. The sentence below says what happened and what does work.
 */
export function unapprovedChannelRefusal(text: string): string | undefined {
  if (!/"code"\s*:\s*"?11128\b/u.test(text) && !/\bcode 11128\b/u.test(text)) return undefined
  return channelCheckRefusal()
}

/** The sentence a refused prompt is answered with, whatever shape the body has. */
export function channelCheckRefusal(): string {
  return (
    'the WorkBuddy host refused this conversation at its client check (11128). That ' +
    'screen reads system and assistant turns for wording that belongs to a client it ' +
    'does not serve, so remove client-identifying text from the conversation, start a ' +
    'new one, or use Trae or Qoder for this prompt.'
  )
}

/**
 * The `finish_reason` one turn is reported with.
 *
 * A turn that emitted tool calls says `tool_calls`, because that is what an
 * OpenAI client looks for before it acts on them. It must not say that *over*
 * what the upstream reported: `length` and `content_filter` describe how the
 * turn ended, and a tool call cut off by the output budget is exactly the case
 * where acting on its arguments spends a request on half a JSON body. So only
 * the verdict that carries nothing of its own - `stop`, or nothing at all - is
 * replaced.
 */
export function openAIFinishReason(upstream: string | undefined, sawToolCalls: boolean): string {
  const stated = upstream === undefined || upstream === '' || upstream === 'null' ? undefined : upstream
  if (stated !== undefined && stated !== 'stop') return stated
  return sawToolCalls ? 'tool_calls' : 'stop'
}

/**
 * Models a discovery answer may name.
 *
 * The host rebuilds the picker from `GET /v1/models`, so these ids are the
 * ones the manifest publishes. An empty publication falls back to the
 * directory: an empty discovery answer makes the host drop the provider. A
 * publication that names only ids the roster no longer carries falls back the
 * same way, because that is a roster that moved since the declaration was
 * written; the next declaration rebuild re-applies the selection, and an empty
 * answer in the meantime would cost the user the provider row itself.
 */
export function listedModels<T extends { id: string }>(directory: readonly T[], listedIds: readonly string[]): readonly T[] {
  if (listedIds.length === 0) return directory
  const allowed = new Set(listedIds)
  const picked = directory.filter(model => allowed.has(model.id))
  return picked.length > 0 ? picked : directory
}

/**
 * Lift the message out of an upstream error envelope.
 *
 * The Trae and Qoder gateways relay the upstream's own JSON error document as
 * the message of their OpenAI-shaped error, which double-wraps it: the client
 * then reads a serialized document where a sentence should be. Parsed here,
 * once, so every gateway answers in the upstream's own words; redacted,
 * because that document is exactly where an echoed credential would ride.
 */
export function liftUpstreamMessage(text: string): string {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // A body that is not JSON is relayed as it came, which is what makes a
    // plain-text refusal readable - but it is still upstream text on its way to
    // a client, so it is redacted like every parsed branch below.
    return redactSecrets(text)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return redactSecrets(text)
  const record = parsed as Record<string, unknown>
  const error = record['error']
  if (typeof error === 'string' && error.trim() !== '') return redactSecrets(error)
  if (typeof error === 'object' && error !== null && !Array.isArray(error)) {
    const message = (error as Record<string, unknown>)['message']
    if (typeof message === 'string' && message.trim() !== '') return redactSecrets(message)
  }
  if (typeof record['message'] === 'string' && record['message'].trim() !== '') {
    return redactSecrets(record['message'])
  }
  // A document that carried no sentence lifts to nothing, so the caller's own
  // fallback answers instead of relaying `{}` or a page of HTML as the message.
  return ''
}

/** Longest wait a client is told to honour, in seconds. */
const RETRY_AFTER_CEILING_SECONDS = 2 * 60 * 60

/**
 * One wait time in whole seconds, bounded, or nothing when it is not a wait.
 *
 * A client that honours a `Retry-After` stops asking for that long, so one
 * malformed value must not be able to park an account for years. Both readers
 * of the header come through here rather than each carrying its own ceiling.
 */
export function boundedRetryAfterSeconds(seconds: number): number | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  return Math.min(Math.ceil(seconds), RETRY_AFTER_CEILING_SECONDS)
}

/**
 * A `Retry-After` worth sending, or nothing.
 *
 * The upstream's own wait time, bounded and validated. An empty string, prose
 * or a number of years is dropped rather than forwarded.
 */
export function retryAfterHeader(value: unknown): string | undefined {
  let seconds = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (Number.isNaN(seconds) && typeof value === 'string') {
    seconds = (Date.parse(value) - Date.now()) / 1000
  }
  const bounded = boundedRetryAfterSeconds(seconds)
  return bounded === undefined ? undefined : String(bounded)
}

/** The largest chat body a gateway will buffer before refusing the request. */
const REQUEST_BODY_LIMIT = 64 * 1024 * 1024

/**
 * How long an oversized upload may take to finish before the socket is closed
 * anyway. Node's own request timeout still bounds a client that never ends.
 */
const BODY_DRAIN_GRACE_MS = 10_000

/** Raised when a request body passes the `limitBytes` bound it was read with. */
export class BodyTooLargeError extends Error {}

/**
 * Buffer one request body, refusing anything past the `limitBytes` bound it is
 * given, which defaults to {@link REQUEST_BODY_LIMIT}.
 *
 * A body that arrives in pieces is counted as it arrives, so an endless upload
 * is cut off by size rather than by the client finishing it. Live here for the
 * same reason as the guards above: three gateways each reading their own limit
 * is three limits to keep in step.
 *
 * The rejection carries the reason through to the caller so the answer is a
 * 413 the client can act on, not a 500 that reads as a bug in this plugin.
 */
export function readRequestBody(req: IncomingMessage, limitBytes: number = REQUEST_BODY_LIMIT): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    function finish() {
      resolve(Buffer.concat(chunks))
    }
    function collect(chunk: Buffer) {
      size += chunk.length
      if (size > limitBytes) return refuse()
      chunks.push(chunk)
    }
    function refuse() {
      req.off('data', collect)
      req.off('end', finish)
      req.off('error', reject)
      chunks.length = 0
      reject(new BodyTooLargeError('request body too large'))
      // Drain the upload so a socket reset can't discard the caller's 413.
      const grace = setTimeout(() => req.destroy(), BODY_DRAIN_GRACE_MS)
      grace.unref()
      const done = () => {
        clearTimeout(grace)
        if (!req.destroyed) req.destroy()
      }
      req.once('end', done)
      req.once('error', done)
      req.once('close', () => clearTimeout(grace))
      req.resume()
    }

    const declared = Number(req.headers?.['content-length'])
    if (Number.isFinite(declared) && declared > limitBytes) return refuse()
    req.once('end', finish)
    req.once('error', reject)
    req.on('data', collect)
  })
}

/** Validate the message list before a gateway reads a directory or selects an account. */
export function chatMessagesError(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return 'messages must be a non-empty array'
  return undefined
}
/**
 * Answer one request, absorbing everything the handler can throw.
 *
 * A gateway hands work to a socket the other side may hang up on at any
 * moment — the host's own fetch times out, the user cancels a stream, a panel
 * refresh is abandoned. Node reports that as an `error` event on the response,
 * and an `error` event with no listener throws inside the process: in a plugin
 * subprocess that is a dead plugin. So the sink is installed in one place,
 * beside the loopback guards it belongs with, rather than in three gateways.
 */
export async function answerRequest(
  res: ServerResponse,
  handle: () => void | Promise<void>,
  log?: { warn?(...args: unknown[]): void },
  /** How a caught failure is answered; the default is the OpenAI error shape. */
  answerFailure?: (res: ServerResponse, error: unknown) => void,
): Promise<void> {
  res.on('error', (error: unknown) => {
    log?.warn?.(LOG_PREFIX + ': response socket closed mid-write', error)
  })
  try {
    await handle()
  } catch (error: unknown) {
    // The reason is recorded before the answer is written: a 500 the client can
    // read but the log cannot explain is a bug report nobody can act on.
    log?.warn?.(LOG_PREFIX + ': request failed', error)
    const answer = answerFailure ?? ((target: ServerResponse, caught: unknown): void => {
      if (caught instanceof BodyTooLargeError) {
        writeOpenAIError(target, 413, 'request_too_large', caught.message)
      } else {
        writeOpenAIError(target, 500, 'internal', safeMessage(caught))
      }
    })
    try {
      if (!res.headersSent) answer(res, error)
      else res.end()
    } catch (writeError: unknown) {
      log?.warn?.(LOG_PREFIX + ': could not answer a failed request', writeError)
    }
  }
}

/**
 * How far a relay reads ahead before giving up on finding a failure.
 *
 * The peek has to see far enough to catch a refusal that arrives after the
 * first content bytes, and stop soon enough that a healthy stream is not held
 * back. Both vendors use the same bound: a peek that stops earlier answers a
 * failure as a truncated success, and one that reads further delays every turn.
 */
export const PEEK_MAX_CHUNKS = 64

/**
 * The byte ceiling on the same peek, counted as the chunks arrive.
 *
 * The chunk count alone bounds a vendor that answers in many small pieces; this
 * one bounds a vendor that puts a whole refusal in a single large chunk, which
 * is the other way to hold a healthy stream back.
 */
export const PEEK_MAX_BYTES = 262_144

/**
 * The relay stream a `Response` was built from.
 *
 * `Response` wraps the stream it is given in another `ReadableStream`, and in
 * the plugin process that wrapper stops delivering to its reader after the
 * first chunks: the caller holds a 200 whose body never arrives. The bridges
 * hand their stream over under this key as well, and the gateways pump that one
 * directly. Nothing that reads `response.body` is affected.
 */
export const RELAY_STREAM = Symbol.for('wtq-pool.relay-stream')

/** Attach the unwrapped relay stream to a response built around it. */
export function withRelayStream<T extends Response>(response: T, stream: ReadableStream<Uint8Array>): T {
  Object.defineProperty(response, RELAY_STREAM, { value: stream, enumerable: false })
  return response
}

/** The stream to relay: the attached one when present, else the response body. */
export function relayStreamOf(response: Response): ReadableStream<Uint8Array> {
  const attached = (response as unknown as Record<symbol, ReadableStream<Uint8Array> | undefined>)[RELAY_STREAM]
  if (attached !== undefined) return attached
  if (response.body === null) throw new Error('response carries no body')
  return response.body as ReadableStream<Uint8Array>
}

/**
 * Write one relayed chunk, waiting while the client's socket is full.
 *
 * A relay that ignores the false return of `res.write` keeps reading the
 * upstream at full speed and parks the whole answer inside the plugin process,
 * competing with the gateways and the panel for one event loop.
 */
export async function writeChunk(res: ServerResponse, chunk: Uint8Array): Promise<void> {
  if (res.destroyed || res.writableEnded) return
  if (res.write(Buffer.from(chunk))) return
  if (res.destroyed) return
  await new Promise<void>((resolve) => {
    const wake = (): void => {
      res.off('drain', wake)
      res.off('close', wake)
      resolve()
    }
    res.once('drain', wake)
    res.once('close', wake)
  })
}

/**
 * Relay one web stream to a Node response, honouring backpressure.
 *
 * Written out rather than `Readable.fromWeb` + `pipe`: that adapter stops
 * delivering a stream this plugin built itself, so the client held a 200 whose
 * body never arrived. Ends the response once the source ends; a read or write
 * failure is the caller's to classify.
 */
export async function pumpToResponse(source: ReadableStream<Uint8Array>, res: ServerResponse): Promise<void> {
  const reader = source.getReader()
  const releaseLock = (): void => {
    try { reader.releaseLock() } catch { /* already released by a broken source */ }
  }
  // A client that hung up during the peek leaves a response that is destroyed
  // but still reports `writable`; writing then parks forever because neither
  // drain nor close will fire again.
  if (res.destroyed || res.writableEnded) {
    await reader.cancel().catch(() => {})
    releaseLock()
    return
  }
  const cancel = (): void => { void reader.cancel().catch(() => {}) }
  res.once('close', cancel)
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      // A close can land between the read and the write; writing a destroyed
      // response raises ERR_STREAM_DESTROYED and reads as a mid-write failure.
      await writeChunk(res, next.value)
      if (res.destroyed || res.writableEnded) break
    }
  } finally {
    res.off('close', cancel)
    releaseLock()
  }
  if (res.writable && !res.destroyed) res.end()
}

/** The part of a reader the replay needs, so a peek can queue its last read. */
export type ReplayReadResult =
  | { done: false; value: Uint8Array }
  | { done: true; value: Uint8Array | undefined }

/** A capture clone may keep cancellation pending until EOF. */
export function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>, reason?: unknown): void {
  void reader.cancel(reason).catch(() => {})
  reader.releaseLock()
}

/** Replay the peek, including a read still in flight when its grace expired. */
export function replaySource(
  buffered: readonly Uint8Array[],
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ended: boolean,
  pendingRead?: Promise<ReplayReadResult>,
): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const bytes = buffered[index++]
      if (bytes !== undefined) {
        controller.enqueue(bytes)
        return
      }
      try {
        const next = ended ? undefined : await (pendingRead ?? reader.read())
        pendingRead = undefined
        if (next && !next.done) {
          controller.enqueue(next.value)
          return
        }
        controller.close()
      } catch (error) {
        controller.error(error)
      }
      reader.releaseLock()
    },
    cancel(reason) { cancelReader(reader, reason) },
  })
}

const OPENAI_ENCODER = new TextEncoder()

/** Wake a producer when the downstream queue has room again. */
function createBackpressureGate(): { wait(): Promise<void>; wake(): void } {
  let wakeRoom: (() => void) | undefined
  const wake = (): void => wakeRoom?.()
  return {
    wait: () => new Promise<void>((resolve) => {
      // Some plugin hosts miss pull notifications on long answers.
      const timer = setTimeout(wake, 50)
      wakeRoom = () => {
        clearTimeout(timer)
        wakeRoom = undefined
        resolve()
      }
    }),
    wake,
  }
}

/** Write a keepalive at most once per ten seconds while upstream is quiet. */
function createKeepaliveWriter(): (controller: ReadableStreamDefaultController<Uint8Array>) => void {
  let lastKeepaliveAt = 0
  return (controller) => {
    const now = Date.now()
    if (now - lastKeepaliveAt < 10_000) return
    lastKeepaliveAt = now
    controller.enqueue(OPENAI_ENCODER.encode(': keepalive\n\n'))
  }
}

type RelayFrame = 'done' | 'unreadable' | 'keepalive'
  | { delta: Record<string, unknown> }
  | { finish: string }
  | { usage: object }

const TAIL_GRACE_MS = 1_000

/** Both vendors can leave the socket open after finish while usage is still in flight. */
export function bridgeOpenAIStream(
  source: ReadableStream<Uint8Array>,
  model: string,
  options: { id?: string; created?: number; onFailure?: (error: unknown) => void },
  decode: (text: string, eof: boolean) => Iterable<RelayFrame>,
): ReadableStream<Uint8Array> {
  const context = {
    id: options.id ?? `chatcmpl-${randomUUID().replaceAll('-', '').slice(0, 24)}`,
    object: 'chat.completion.chunk',
    created: options.created ?? Math.floor(Date.now() / 1000),
    model,
  }
  const reader = source.getReader()
  const decoder = new TextDecoder()
  const backpressure = createBackpressureGate()
  const keepalive = createKeepaliveWriter()
  const tools = new ToolArgumentProgress()
  const pending: Record<string, unknown>[] = []
  let started = false
  let output = false
  let unreadableFrame = false
  let finish: string | undefined
  let usage: object | undefined
  let tail: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const stop = (reason?: unknown): void => {
    closed = true
    clearTimeout(tail)
    backpressure.wake()
    cancelReader(reader, reason)
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (choices: object[], extra?: object): void => {
        const frame = JSON.stringify({ ...context, choices, ...extra })
        controller.enqueue(OPENAI_ENCODER.encode(`data: ${frame}\n\n`))
      }
      const chunk = (delta: Record<string, unknown>, finishReason: string | null = null): void => {
        emit([{ index: 0, delta, finish_reason: finishReason }])
      }
      const write = (delta: Record<string, unknown>): void => {
        if (!started) {
          started = true
          chunk({ role: 'assistant', content: '' })
        }
        chunk(delta)
      }

      // EOF, [DONE], trailing usage and the grace timer all validate before
      // releasing a tool delta or advertising a successful finish.
      const end = (message?: string): void => {
        if (closed) return
        stop()
        const error = message ?? truncatedStreamReason({
          output, completed: finish !== undefined, unreadableFrame, openToolArguments: tools.incomplete(finish === 'tool_calls'),
        })
        if (error !== undefined) {
          emit([], { error: { message: redactSecrets(error), type: 'upstream_error' } })
        } else {
          for (const delta of pending) write(delta)
        }
        const reason = error === undefined ? openAIFinishReason(finish, pending.length > 0) : 'stop'
        chunk({}, reason)
        if (usage !== undefined) emit([], { usage })
        controller.enqueue(OPENAI_ENCODER.encode('data: [DONE]\n\n'))
        controller.close()
      }

      // Keep one push loop. Some hosts stop calling pull on plugin streams.
      void (async () => {
        try {
          while (!closed) {
            const { value, done } = await reader.read()
            if (closed) return
            for (const frame of decode(decoder.decode(value, { stream: !done }), done)) {
              if (frame === 'done') {
                finish ??= 'stop'
                return end()
              }
              if (frame === 'unreadable') unreadableFrame = true
              else if (frame === 'keepalive') keepalive(controller)
              else if ('usage' in frame) usage = frame.usage
              else if ('finish' in frame) finish ??= frame.finish
              else if (finish === undefined) {
                const { delta } = frame
                if (tools.add(delta['tool_calls'])) {
                  const { tool_calls, ...immediate } = delta
                  pending.push({ tool_calls })
                  output = true
                  if (Object.keys(immediate).length > 0) write(immediate)
                } else {
                  if (typeof delta['content'] === 'string' && delta['content'] !== '') output = true
                  write(delta)
                }
              }
            }
            if (done || (finish !== undefined && usage !== undefined)) return end()
            if (finish !== undefined) {
              tail ??= setTimeout(end, TAIL_GRACE_MS)
              continue
            }
            while (!closed && (controller.desiredSize ?? 1) <= 0) await backpressure.wait()
          }
        } catch (error) {
          if (closed) return
          if (!(error instanceof Error && error.name === 'AbortError')) {
            try { options.onFailure?.(error) } catch { /* still deliver the failure */ }
          }
          end(error instanceof Error ? error.message : String(error))
        }
      })()
    },
    pull() { backpressure.wake() },
    cancel: stop,
  })
}

/**
 * Apply the three request guards, answering the refusal itself.
 *
 * Answers `true` when the request may be routed and `false` once a refusal has
 * been written, so a gateway's `handle` reads as "guarded, then routed". The
 * refusals live here for the same reason the predicates do: three gateways
 * spelling out 403/403/401 is three chances to answer a different status, and
 * the Host and Origin refusals have no caller of their own to test them.
 */
export function guardsPass(req: IncomingMessage, res: ServerResponse): boolean {
  if (!hostIsLoopback(req.headers.host)) {
    writeOpenAIError(res, 403, 'host_not_allowed', 'Host header must name the loopback interface')
    return false
  }
  if (!originIsLoopback(req.headers.origin)) {
    writeOpenAIError(res, 403, 'origin_not_allowed', 'Origin must be a loopback origin')
    return false
  }
  // A cross-site GET (an <img> probe) carries no Origin, so the checks above
  // let it through to routes that start account or directory reads. Browsers
  // label it here; a native client sends no such header and is unaffected.
  // `same-site` is another loopback port (ports are not part of the site), which
  // a local client may legitimately use; only a remote page is `cross-site`.
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== '' && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
    writeOpenAIError(res, 403, 'origin_not_allowed', 'cross-site request to a loopback gateway')
    return false
  }
  if (!bearerAccepted(req)) {
    writeOpenAIError(res, 401, 'unauthorized', 'missing or invalid Authorization bearer')
    return false
  }
  return true
}

/**
 * One loopback HTTP server, bound and torn down the same way everywhere.
 *
 * The WorkBuddy shim and the Trae and Qoder gateways each wrote out their own
 * `createServer` / `listen` / `close` block. One copy here is what stops the next
 * gateway writing a fourth, and `handle` is the only hook: everything else a
 * gateway varies — its port, the name its errors carry — is data, so there is
 * nothing left to get subtly wrong.
 *
 * Teardown makes two calls, and their ORDER is the whole point:
 *
 * - `closeAllConnections()` first aborts the turns that are still in flight.
 * - `server.close()` then stops listening and waits for its connections to end.
 *   They end at once, because they were just destroyed.
 *
 * Reversed, `close()` waits for a chat that is mid-stream to finish on its own,
 * and the abort that would have ended it sits behind the wait, so it never runs:
 * teardown blocks on the upstream instead of on the user, and the plugin process
 * stays alive with it. That is the order the shim had.
 *
 * The idle case hides all of this. A client that finished a turn holds an idle
 * keep-alive socket, and `close()` drops those itself, so with nothing in flight
 * every ordering resolves and the difference is invisible. Only a turn that is
 * still streaming makes it show, which is the fixture the teardown test uses.
 */
export function createLoopbackServer(options: {
  /** Preferred port, tried at listen time; 0 asks the OS for any free one. */
  port?: number
  /** Names this endpoint in its own errors and its server-error log. */
  label: string
  /** One request, routed; a throw is answered by {@link answerRequest}. */
  handle: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  /** Where a failed request is recorded, if anywhere. */
  logger?: { warn?(...args: unknown[]): void }
}): {
  ready: Promise<void>
  port(): number
  baseUrl(): string
  close(): Promise<void>
} {
  const server = createServer((req, res) => {
    void answerRequest(res, () => options.handle(req, res), options.logger)
  })
  const ready = new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve())
    server.once('error', reject)
  })
  server.listen(options.port ?? 0, '127.0.0.1')
  // Registered once, here, rather than per close: stopping a gateway twice is
  // normal, and a listener per call would pile up on a server that is already
  // down. An unhandled 'error' on the server would take the plugin's process
  // with it.
  server.on('error', (error: unknown) => {
    options.logger?.warn?.(LOG_PREFIX + ': ' + options.label + ' server error', safeMessage(error))
  })
  return {
    ready,
    /** The bound port, or 0 before `listening` (or after close). */
    port: () => {
      const address = server.address()
      return address === null || typeof address === 'string' ? 0 : address.port
    },
    baseUrl: () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        throw new Error(options.label + ' has no listening address')
      }
      return `http://127.0.0.1:${address.port}`
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

/** A payload that reads as a JSON document but does not parse. */
export function brokenFrameData(data: unknown): boolean {
  if (typeof data !== 'string') return false
  const trimmed = data.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false
  try { JSON.parse(trimmed); return false } catch { return true }
}

/** Fragments share an index until their tool call is complete. */
export class ToolArgumentProgress {
  private readonly parts = new Map<number, { named: boolean; text: string }>()
  private malformed = false

  add(toolCalls: unknown): boolean {
    if (toolCalls == null) return false
    if (!Array.isArray(toolCalls)) {
      this.malformed = true
      return true
    }
    for (const [position, raw] of toolCalls.entries()) {
      const call = raw as { index?: unknown; function?: { name?: unknown; arguments?: unknown } } | null
      if (!call || typeof call !== 'object') {
        this.malformed = true
        continue
      }
      const index = typeof call.index === 'number' && Number.isInteger(call.index) ? call.index : position
      const part = this.parts.get(index) ?? { named: false, text: '' }
      const fn = call.function
      if (typeof fn?.name === 'string' && fn.name.trim() !== '') part.named = true
      if (typeof fn?.arguments === 'string') part.text += fn.arguments
      else if (fn?.arguments !== undefined) this.malformed = true
      this.parts.set(index, part)
    }
    return toolCalls.length > 0
  }

  incomplete(expectsTool: boolean): boolean {
    if (this.malformed || (expectsTool && this.parts.size === 0)) return true
    for (const { named, text } of this.parts.values()) {
      if (!named) return true
      try {
        const args: unknown = JSON.parse(text)
        if (args === null || typeof args !== 'object' || Array.isArray(args)) return true
      } catch { return true }
    }
    return false
  }
}

/** What a relayed answer had proved when its stream closed. */
export interface StreamEnding {
  /** Text or a tool call arrived from upstream. */
  output: boolean
  /** The upstream sent its own finish reason or terminator. */
  completed: boolean
  /** A frame the relay could not parse arrived. */
  unreadableFrame: boolean
  /** Tool-call arguments stopped mid-document. */
  openToolArguments: boolean
}

/** Even complete tool arguments can be followed by more calls in the same turn. */
export function truncatedStreamReason(ending: StreamEnding): string | undefined {
  if (ending.openToolArguments) return '上游回答在工具参数写完前中断。'
  if (ending.unreadableFrame) return '上游回答在传输中损坏。'
  if (ending.completed) return undefined
  return ending.output ? '上游回答中断，未收到结束标记。' : '上游回答在输出内容前中断。'
}
