/**
 * Native Doubao work-account transport. Protocol adapted from dsh-connect-doubao.
 * Copyright (c) 2026 Wahwayhale. MIT.
 * Does not read browser databases or run any model-supplied program locally.
 */
import { randomUUID } from 'node:crypto'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readBoundedResponse } from '../response.js'
import { cookiePairs } from '../identity.js'
import type { WorkConversation } from '../conversations.js'
import { conversationMetadata } from './conversation-meta.js'
import { classifyDoubaoRisk } from './risk.js'
import { getAccountScheduler, RequestCooldownError, RequestSessionChangedError, type RequestSchedulerControl } from './request-scheduler.js'
import type { DoubaoSessionSecret, ModelConfig, QuotaSummary } from '../types.js'
import { blockState, buildWorkBody, collectImages, collectText, DAILY_CHECKIN_GROUP, DEFAULT_BOT_ID, DOUBAO_ORIGIN, DoubaoFrameParser, FrameSizeError, number, parseDailyCheckin, parseModels, parseSsrModels, parseQuota, PATHS, record, ReplyText, string, withMenuContext, workContent, workErrorCode, type DoubaoFrame, type DoubaoImage, type WorkRequestMode } from './protocol.js'
import { isTaskMetadataPath, taskRelativePath, taskWorkspaceOperationsToDshCalls, type EmulatedToolCall, type InboundTool } from './tools.js'
import { providerImageTool } from './image-routing.js'
import { ImageInputError, uploadWorkImages, validateWorkImages, type WorkInputImage } from './image-input.js'
import { DEFAULT_WORK_TIMEOUTS, isWorkTimeouts, watchWorkResponse, type WorkDeadline, type WorkTimeouts } from './work-timeouts.js'
export type { WorkInputImage } from './image-input.js'

export class DoubaoError extends Error {
  retryAfterMs?: number
  constructor(message: string, public readonly code: string, public readonly status?: number, public readonly upstreamCode?: number, public readonly local = false) {
    super(message); this.name = 'DoubaoError'
  }
}
export class WorkCooldownError extends DoubaoError {
  constructor(retryAfterMs: number) {
    const delay = Number.isFinite(retryAfterMs) ? Math.max(0, Math.min(120000, Math.ceil(retryAfterMs))) : 120000
    super(delay ? `该账号请求正在冷却，请至少等待 ${Math.ceil(delay / 1000)} 秒后再手动尝试；本轮未发送或重放模型请求。`
      : '该请求在等待期间遇到账号冷却，已取消。请手动重试。', 'REQUEST_COOLDOWN', 429, undefined, true)
    this.retryAfterMs = delay
  }
}
/** Reference endpoint measurement; classify only after an actual request rejection.
 * https://github.com/Wahwayhale/dsh-connect-doubao/blob/0b009753d961d0dc86976ed1d060cf32e3797337/src/doubao-shim.ts#L641-L672
 */
export const DOUBAO_PROMPT_MAX_CHARS = 262_144
const INVALID_PARAM_CODE = 710020202

export class WorkRequestError extends DoubaoError {
  constructor(error: DoubaoError, readonly promptChars: number, toolCount: number) {
    const oversized = error.status === 413 || promptChars > DOUBAO_PROMPT_MAX_CHARS
    const reason = error.upstreamCode === INVALID_PARAM_CODE ? '上游错误码 710020202' : 'HTTP 413'
    const details = `提示词 ${promptChars} 个字符，声明工具 ${toolCount} 个。`
    const message = oversized
      ? `豆包拒绝了过大的请求内容（${reason}）。${details}请用 /compact 压缩会话、新建会话或缩短消息后重试。`
      : `豆包拒绝了本轮请求参数（${reason}）。${details}请用 /compact 压缩会话或新建会话后重试。`
    super(message, oversized ? 'CONTEXT_WINDOW_EXCEEDED' : 'INVALID_REQUEST', oversized ? 413 : 400, error.upstreamCode)
    this.name = 'WorkRequestError'
  }
}

const WORK_FRAME_EVENTS = new Set(['SSE_ACK', 'SSE_REPLY_END', 'STREAM_ERROR', 'FULL_MSG_NOTIFY', 'STREAM_MSG_NOTIFY', 'STREAM_CHUNK', 'CHUNK_DELTA', 'FETCH_STREAM', 'ASYNC_CHUNK_SNAPSHOT', 'gateway-error'])
interface AsyncTaskHandoff {
  appendScene: number
  /** A direct continuation carries the answer. Nested tasks report progress as reasoning. */
  delegated: boolean
}
const MAX_ASYNC_TASKS = 100
/** Visible progress text for the task cards Doubao shows as collapsible panels. */
function taskStatusText(block: Record<string, unknown>): string | undefined {
  const content = record(block.content)
  if (block.block_type === 10090) {
    const task = record(content?.complex_task_block)
    const name = string(record(task?.header)?.name) ?? string(task?.title)
    if (!name) return undefined
    const summary = string(record(task?.header)?.summary)
    return `子智能体「${name}」${summary ?? '正在工作'}`
  }
  if (block.block_type === 10024) {
    const tool = record(content?.generic_tool_block)
    return string(record(tool?.header)?.summary) ?? string(tool?.summary)
  }
  if (block.block_type === 10025) {
    const search = record(content?.search_query_result_block)
    const queries = Array.isArray(search?.queries) ? search.queries.filter((query): query is string => typeof query === 'string' && Boolean(query)).slice(0, 3) : []
    if (queries.length) return `正在搜索：${queries.join('；')}`
    return string(record(search?.header)?.summary)
  }
  if (block.block_type === 10019) {
    const file = record(content?.file_operation_block)
    return string(record(file?.header)?.summary)
  }
  return undefined
}
const JSON_CONTENT_TYPE = /^application\/(?:[a-z0-9.+-]*\+)?json\s*(?:;|$)/i

const WORK_PHASE_LABELS = { preparing: '准备请求时，尚未发送聊天请求', request: '连接豆包服务时', 'first-response': '等待首段响应时', response: '响应尚未结束', draining: '等待任务收尾时', 'sub-agent': '等待子智能体任务时', handoff: '本地命令交接未完成' } as const
type WorkStreamPhase = keyof typeof WORK_PHASE_LABELS

function timeoutMessage(phase: WorkStreamPhase, kind: WorkDeadline | undefined, ms: number): string {
  const duration = ms >= 60000 && ms % 60000 === 0 ? `${ms / 60000} 分钟` : `${ms / 1000} 秒`
  const reason = kind === 'first-response' ? `${duration}内未收到首段内容`
    : kind === 'idle' ? `连续 ${duration}没有新内容`
    : kind === 'total' ? `达到单次请求 ${duration}的总时限` : '传输超时'
  return `豆包工作请求超时（${WORK_PHASE_LABELS[phase]}，${reason}）。请稍后重试。`
}

export interface WorkChatOptions {
  model: ModelConfig
  maxTokens?: number
  images?: readonly WorkInputImage[]
  /** Ordinary chat has no local runtime; task requests retain native tool handshakes. */
  requestMode?: WorkRequestMode
  reasoningEffort?: string
  conversation?: WorkConversation
  clearContext?: boolean
  skill?: 'imageGen'
  /** Task command mapping; in chat mode these describe the adapter's text tools for diagnostics only. */
  declaredTools?: readonly InboundTool[]
  signal?: AbortSignal
  /** Internal replay barrier: upstream accepted the task or began a local command. */
  onProgress?: () => void
}
export interface WorkStreamEvent {
  text?: string
  question?: string
  reasoning?: string
  conversationId?: string
  conversation?: WorkConversation
  toolCalls?: EmulatedToolCall[]
  /** Current image results, including upgraded URLs for previously seen tasks. */
  images?: DoubaoImage[]
  /** The remote command was acknowledged as handed off, not reported executed. */
  handoff?: boolean
  done?: boolean
}
export interface DoubaoClientOptions {
  session: DoubaoSessionSecret
  accountId?: string
  userId?: string
  /** @internal Explicit offline protocol fixture. Never falls back to the global network. */
  requestForTests?: typeof globalThis.fetch
  /** Explicit millisecond ceiling for callers that provide their own budget. */
  timeoutMs?: number
  /** Resolve once per generation, even when Harness reuses the account client. */
  workTimeouts?: WorkTimeouts | (() => WorkTimeouts)
  random?: () => number
  /** Read the model catalog through a short-lived official page. */
  browserRequest?: (url: string, init: RequestInit, signal: AbortSignal) => Promise<{ response: Response; cookie: string }>
  /** Persist response cookies when the saved web session rotates them. */
  onSessionChanged?: (cookie: string, startedAt: number) => Promise<void>
}
interface Lifecycle { signal: AbortSignal; timeout: () => WorkDeadline | undefined; expire: (kind: WorkDeadline) => void; stop: () => void }
interface Handoff { calls: EmulatedToolCall[]; rejected?: string }
const PUBLIC_QUERY = { aid: '497858', device_platform: 'web', web_platform: 'browser', samantha_web: '1' }
const WORK_ACK_DRAIN_MS = 4500
const WORK_CLEANUP_MS = 3000
// Node turns larger setTimeout delays into one millisecond.
const MAX_TIMER_MS = 2_147_483_647

function checkedWorkTimeouts(value: WorkTimeouts): WorkTimeouts {
  if (!isWorkTimeouts(value)) throw new DoubaoError('生成超时设置无效。', 'INVALID_CONFIG', 400)
  return { ...value }
}

/** Empty control polls wait 1–3 seconds; no fixed-frequency retry loop. */
export function workAckPollDelay(random: () => number = Math.random): number {
  const value = random()
  const unit = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5
  return Math.min(3000, 1000 + Math.floor(unit * 2001))
}

/** Message evidence must identify account credits or account-scoped throttling. */
function accountFailureCode(message?: string): 'QUOTA_EXHAUSTED' | 'ACCOUNT_RATE_LIMITED' | undefined {
  const value = message ?? ''
  if (!value || /可能|是否|并非|不是|maybe|might|possibly|not\s+(?:insufficient|exhausted)|模型|model|上下文|context|token.?limit|繁忙|busy|overload|风控|人机|验证|captcha|risk|challeng|verif|权限|鉴权|permission|forbidden|unauthor|内容审核|涉嫌违反|使用规范|content.{0,12}(?:policy|moderation|refus)/i.test(value)) return undefined
  if (/余额不足|积分不足|额度不足|(?:积分|余额|额度).{0,8}(?:已耗尽|已用尽)|(?:账号|账户|用户|套餐|工作).{0,16}(?:额度|积分|余额).{0,10}(?:不足|耗尽|用尽|超限)|(?:insufficient|exhausted).{0,15}(?:credits?|balance)|(?:account|user|tenant|subscription).{0,24}(?:quota|credits?|balance).{0,12}(?:exceed|exhaust|insufficient)/i.test(value)) return 'QUOTA_EXHAUSTED'
  if (/(?:账号|账户|用户).{0,16}(?:限流|请求频率.{0,8}(?:过高|超限)|并发.{0,8}(?:超限|上限))|(?:account|user|tenant).{0,20}(?:rate.{0,4}limit|throttl)/i.test(value)) return 'ACCOUNT_RATE_LIMITED'
  return undefined
}

export class DoubaoClient {
  private readonly session: DoubaoSessionSecret
  private readonly fetcher: typeof globalThis.fetch
  private readonly timeoutMs: number
  private readonly workTimeouts: WorkTimeouts | (() => WorkTimeouts)
  private readonly random: () => number
  private readonly requestScheduler?: RequestSchedulerControl
  private readonly requestEpoch?: number
  private readonly userId?: string
  private readonly cookies: Map<string, string>
  private readonly clientEnvId = randomUUID()
  private readonly browserRequest?: DoubaoClientOptions['browserRequest']
  private readonly onSessionChanged?: DoubaoClientOptions['onSessionChanged']
  private blocked?: DoubaoError
  private blockedUntil?: number

  constructor(options: DoubaoClientOptions) {
    this.session = structuredClone(options.session)
    const send = options.requestForTests ?? globalThis.fetch
    this.fetcher = (url, init) => {
      const headers = new Headers(init?.headers)
      for (const [name, value] of Object.entries(attributionHeaders())) headers.set(name, value)
      return send(url, { ...init, headers })
    }
    this.workTimeouts = typeof options.workTimeouts === 'function' ? options.workTimeouts
      : checkedWorkTimeouts(options.workTimeouts === undefined ? DEFAULT_WORK_TIMEOUTS : options.workTimeouts)
    this.timeoutMs = options.timeoutMs ?? MAX_TIMER_MS
    this.userId = options.userId
    this.random = options.random ?? Math.random
    this.browserRequest = options.requestForTests ? undefined : options.browserRequest
    this.onSessionChanged = options.onSessionChanged
    if (!this.session.cookie?.trim() || !this.session.userAgent?.trim()) throw new DoubaoError('缺少豆包登录会话，请先完成浏览器登录。', 'MISSING_CREDENTIAL', 401)
    if (/[\r\n]/.test(this.session.cookie + this.session.userAgent + (this.session.secChUa ?? '') + (this.session.referer ?? ''))) throw new DoubaoError('会话请求头格式无效。', 'INVALID_CONFIG', 400)
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > MAX_TIMER_MS) throw new DoubaoError('超时时间无效。', 'INVALID_CONFIG', 400)
    if (this.session.referer && this.session.referer !== 'chrome://doubao-chat/') {
      let referer: URL
      try { referer = new URL(this.session.referer) } catch { throw new DoubaoError('会话来源地址无效。', 'INVALID_CONFIG', 400) }
      if (referer.origin !== DOUBAO_ORIGIN) throw new DoubaoError('会话来源必须为豆包官方页面。', 'INVALID_CONFIG', 400)
    }
    this.cookies = cookiePairs(this.session.cookie)
    if (!this.cookies.get('sessionid') && !this.cookies.get('sessionid_ss')) throw new DoubaoError('登录会话缺少 sessionid，请重新登录。', 'MISSING_CREDENTIAL', 401)
    if (options.accountId) {
      this.requestScheduler = getAccountScheduler(options.accountId)
      this.requestEpoch = this.requestScheduler.epoch
    }
  }

  private assertCurrent(): void {
    try { if (this.requestEpoch !== undefined) this.requestScheduler?.assertCurrent(this.requestEpoch) }
    catch (error) {
      if (error instanceof RequestSessionChangedError) throw new DoubaoError(error.message, 'ACCOUNT_CHANGED', 409, undefined, true)
      throw error
    }
  }

  private lifecycle(parent: AbortSignal | undefined, ceiling: number): Lifecycle {
    const controller = new AbortController()
    let timedOut: WorkDeadline | undefined
    const abort = (): void => controller.abort(parent?.reason)
    if (parent?.aborted) abort(); else parent?.addEventListener('abort', abort, { once: true })
    const unsubscribe = this.requestScheduler?.onBlocked(error => {
      if (error instanceof RequestSessionChangedError) controller.abort(error)
    })
    const expire = (kind: WorkDeadline): void => {
      if (controller.signal.aborted) return
      timedOut = kind
      controller.abort()
    }
    const timer = setTimeout(() => expire('total'), ceiling)
    timer.unref?.()
    return { signal: controller.signal, timeout: () => timedOut, expire, stop: () => { clearTimeout(timer); unsubscribe?.(); parent?.removeEventListener('abort', abort); controller.abort() } }
  }

  private safe(message: string): string {
    let output = message.replaceAll(this.session.cookie, '[REDACTED]')
    for (const value of this.cookies.values()) if (value.length >= 4) output = output.replaceAll(value, '[REDACTED]')
    return output.slice(0, 800)
  }

  private cooldown(error: DoubaoError, cooldown?: RequestCooldownError): DoubaoError {
    this.assertCurrent()
    if (error.status === 429 && !error.local) {
      // HTTP 429 may already have started cooling when the headers arrived.
      // Reading its error body must not extend this client's local deadline.
      if (error.retryAfterMs === undefined) {
        cooldown ??= this.requestScheduler?.backoff()
        error.retryAfterMs = cooldown?.remainingMs
      }
      if (cooldown && this.blocked?.code === error.code && error.code !== 'RISK_CHALLENGE') this.blockedUntil ??= cooldown.deadline
    }
    return error
  }

  private failure(error: unknown, life: Lifecycle): Error {
    try { this.assertCurrent() } catch (changed) { return changed as Error }
    if (error instanceof DoubaoError) this.cooldown(error)
    if (life.timeout()) return new DoubaoError('豆包工作请求超时，请稍后重新发起。', 'TIMEOUT', 504)
    if (life.signal.aborted) return new DOMException('请求已取消。', 'AbortError')
    if (error instanceof DoubaoError) return error
    return new DoubaoError(this.safe(error instanceof Error ? error.message : '连接豆包失败。'), 'TRANSPORT', 502)
  }

  private risk(payload: unknown, code?: number, cooldown?: RequestCooldownError): DoubaoError | undefined {
    this.assertCurrent()
    const risk = classifyDoubaoRisk(payload, code)
    if (!risk) return undefined
    // Keep the replay barrier, but do not turn an ambiguous refusal into a CAPTCHA.
    this.blocked = new DoubaoError(`当前客户端已暂停后续请求。${risk.message}`, risk.code, risk.status, undefined, true)
    this.blockedUntil = undefined
    const error = new DoubaoError(risk.message, risk.code, risk.status, risk.upstreamCode)
    this.cooldown(error, cooldown)
    if (risk.code === 'RISK_CHALLENGE') {
      this.requestScheduler?.pause(this.blocked)
    }
    return error
  }

  private upstream(code: number, message?: string, payload?: unknown): DoubaoError {
    const risk = this.risk(payload, code)
    if (risk) return risk
    if (code === 710012001) return new DoubaoError('豆包登录态已失效，请重新登录。', 'AUTH', 401, code)
    if (code === 710020702) return new DoubaoError('豆包工作请求返回系统错误（710020702）。请刷新模型列表，核对当前账号提供的请求模式，并在新会话重试。', 'UPSTREAM_ERROR', 502, code)
    if (code === 710010702) return new DoubaoError('豆包工作服务未能完成本轮操作，请稍后重试；若持续失败，可能需要更新插件。', 'TASK_RUNTIME_UNAVAILABLE', 502, code)
    if (/涉嫌违反|内容审核|使用规范/.test(message ?? '')) return new DoubaoError('豆包内容审核拦截了本轮请求。', 'CONTENT_REFUSED', 422, code)
    const accountFailure = accountFailureCode(message)
    if (accountFailure === 'QUOTA_EXHAUSTED') return new DoubaoError('豆包工作账号额度不足，请检查该账号积分。', accountFailure, 429, code)
    if (accountFailure === 'ACCOUNT_RATE_LIMITED') return new DoubaoError('豆包工作账号请求频率受限，请稍后重试。', accountFailure, 429, code)
    return new DoubaoError(`豆包拒绝了本轮请求（${code}）。请核对模型及请求参数；若持续失败，请反馈诊断。`, 'UPSTREAM_ERROR', 502, code)
  }

  private query(path: string): string {
    const url = new URL(path, DOUBAO_ORIGIN)
    const query = this.session.query ?? PUBLIC_QUERY
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && key.length <= 100 && value.length <= 4096) url.searchParams.set(key, value)
    }
    url.searchParams.set('web_tab_id', this.clientEnvId)
    // Recover only the same login's saved verification fingerprint. Never invent
    // a device fingerprint or replace a value observed on an official request.
    const fingerprint = this.cookies.get('s_v_web_id')
    if (!url.searchParams.has('fp') && fingerprint && /^verify_[A-Za-z0-9_-]{1,200}$/.test(fingerprint)) url.searchParams.set('fp', fingerprint)
    const msToken = this.cookies.get('msToken')
    if (msToken) url.searchParams.set('msToken', msToken)
    return url.toString()
  }

  private async absorb(headers: Headers, startedAt: number): Promise<void> {
    for (const cookie of headers.getSetCookie?.() ?? []) {
      const [pair = ''] = cookie.split(';', 1)
      const at = pair.indexOf('=')
      const name = pair.slice(0, at)
      if (at > 0 && /^[\w-]+$/.test(name)) this.cookies.set(name, pair.slice(at + 1))
    }
    const token = headers.get('x-ms-token')
    if (token && !/[\r\n;]/.test(token)) this.cookies.set('msToken', token)
    await this.saveCookies(startedAt)
  }

  private async saveCookies(startedAt: number): Promise<void> {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    if (cookie !== this.session.cookie) {
      this.session.cookie = cookie
      await this.onSessionChanged?.(cookie, startedAt)
    }
  }

  /** Read only a small JSON error envelope; HTML and arbitrary upstream text stay private. */
  private async errorEnvelope(response: Response, signal: AbortSignal): Promise<Record<string, unknown> | undefined> {
    if (!JSON_CONTENT_TYPE.test(response.headers.get('content-type') ?? '') || !response.body) return undefined
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2000)
    timer.unref?.()
    try { return record(JSON.parse(await readBoundedResponse(response, 16_384, AbortSignal.any([signal, controller.signal])))) }
    catch { return undefined }
    finally { clearTimeout(timer) }
  }

  private async refusedWith710022004(response: Response, signal: AbortSignal): Promise<Record<string, unknown> | undefined> {
    const contentType = response.headers.get('content-type') ?? ''
    const json = JSON_CONTENT_TYPE.test(contentType)
    const eventStream = /(?:^|;)\s*text\/event-stream\b/i.test(contentType)
    const statusError = response.status === 403 || response.status === 429
    if (!(statusError || json || eventStream)) return undefined
    let envelope: Record<string, unknown> | undefined
    if (eventStream) envelope = await this.peekSseRefusal(response, signal)
    else if (json) {
      const peeked = await this.peekJsonRefusal(response, signal, statusError ? 2000 : undefined)
      envelope = peeked === 'event-stream' ? await this.peekSseRefusal(response, signal) : peeked
    } else if (statusError) envelope = await this.errorEnvelope(response.clone(), signal)
    const code = number(envelope?.code ?? envelope?.error_code ?? envelope?.status_code)
    return classifyDoubaoRisk(envelope, code)?.upstreamCode === 710022004 ? envelope : undefined
  }

  /** Inspect a complete JSON envelope without draining a JSON-typed SSE stream. */
  private async peekJsonRefusal(response: Response, signal: AbortSignal, timeoutMs?: number): Promise<Record<string, unknown> | 'event-stream' | undefined> {
    if (!response.body) return undefined
    const reader = response.clone().body?.getReader()
    if (!reader) return undefined
    signal.throwIfAborted()
    const probeSignal = timeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal
    const cancel = (): void => { void reader.cancel().catch(() => {}) }
    probeSignal.addEventListener('abort', cancel, { once: true })
    const decoder = new TextDecoder()
    let text = ''
    let size = 0
    let complete = false
    try {
      for (;;) {
        probeSignal.throwIfAborted()
        const { done, value } = await reader.read()
        probeSignal.throwIfAborted()
        if (done) { complete = true; break }
        size += value.byteLength
        if (size > 16_384) return undefined
        text += decoder.decode(value, { stream: true })
        const prefix = text.trimStart()
        if (!prefix) continue
        // SSE may start with extension fields. A JSON error envelope is always an object.
        if (!prefix.startsWith('{')) return 'event-stream'
        try {
          const envelope = record(JSON.parse(prefix))
          if (envelope) return envelope
        } catch { /* The JSON refusal may span multiple transport chunks. */ }
      }
      const envelope = record(JSON.parse(text + decoder.decode()))
      return envelope
    } catch {
      signal.throwIfAborted()
      return undefined
    } finally {
      probeSignal.removeEventListener('abort', cancel)
      if (!complete) cancel()
      reader.releaseLock()
    }
  }

  /** Inspect only the first effective SSE event for an explicit refusal. */
  private async peekSseRefusal(response: Response, signal: AbortSignal): Promise<Record<string, unknown> | undefined> {
    if (!response.body) return undefined
    const reader = response.clone().body?.getReader()
    if (!reader) return undefined
    signal.throwIfAborted()
    const cancel = (): void => { void reader.cancel().catch(() => {}) }
    signal.addEventListener('abort', cancel, { once: true })
    const decoder = new TextDecoder()
    const parser = new DoubaoFrameParser(16_384)
    let complete = false
    try {
      for (;;) {
        signal.throwIfAborted()
        const { done, value } = await reader.read()
        signal.throwIfAborted()
        for (const frame of parser.push(done ? decoder.decode() : decoder.decode(value, { stream: true }), done)) {
          if (frame.event === 'SSE_HEARTBEAT') continue
          if (frame.event !== 'STREAM_ERROR') return undefined
          const payload = record(JSON.parse(frame.data))
          const code = number(payload?.error_code ?? payload?.code)
          return classifyDoubaoRisk(payload, code)?.upstreamCode === 710022004 ? payload : undefined
        }
        if (done) { complete = true; return undefined }
      }
    } catch {
      signal.throwIfAborted()
      return undefined
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!complete) cancel()
      reader.releaseLock()
    }
  }

  private async absorbBrowserCookie(cookie: string, startedAt: number): Promise<void> {
    const next = cookiePairs(cookie)
    const sessionId = this.cookies.get('sessionid'), sessionIdSs = this.cookies.get('sessionid_ss')
    const sameSession = (sessionId !== undefined && next.get('sessionid') === sessionId)
      || (sessionIdSs !== undefined && next.get('sessionid_ss') === sessionIdSs)
    if (!sameSession) throw new DoubaoError('网页重试的账号身份发生变化，请重新登录。', 'ACCOUNT_CHANGED', 409, undefined, true)
    this.cookies.clear()
    for (const [name, value] of next) this.cookies.set(name, value)
    await this.saveCookies(startedAt)
  }

  private requestHeaders(body: unknown): Record<string, string> {
    return {
      referer: this.session.referer ?? `${DOUBAO_ORIGIN}/chat/`,
      cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      accept: body === undefined ? 'application/json' : '*/*', 'accept-language': 'zh-CN,zh;q=0.9',
      'agw-js-conv': 'str', 'x-flow-trace': `${randomUUID().replaceAll('-', '')}-${randomUUID().replaceAll('-', '')}-01`,
      ...(body === undefined ? {} : { 'content-type': 'application/json', origin: DOUBAO_ORIGIN }),
    }
  }

  /** Stop the ACKed question independently of a cancelled or failed request. */
  private async stopGeneration(conversationId: string, questionId: string): Promise<boolean> {
    const controller = new AbortController()
    let rejectDeadline!: (error: Error) => void
    const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject })
    const timer = setTimeout(() => {
      const error = new DOMException('停止生成请求超时。', 'TimeoutError')
      controller.abort(error); rejectDeadline(error)
    }, 3000)
    timer.unref?.()
    const body = {
      cmd: 2240,
      uplink_body: { break_stream_msg_uplink_body: {
        reply_msg_id: questionId, message_id: '', conversation_id: conversationId,
        conversation_type: 3, break_reason: 7,
      } },
      sequence_id: randomUUID(), channel: 2, version: '1',
    }
    const stop = async (): Promise<boolean> => {
      const response = await this.fetcher(this.query(PATHS.breakStream), { method: 'POST', headers: this.requestHeaders(body), redirect: 'error', signal: controller.signal, body: JSON.stringify(body) })
      if (!response.ok) { void response.body?.cancel().catch(() => {}); return false }
      let payload: Record<string, unknown> | undefined
      try { payload = record(JSON.parse(await readBoundedResponse(response, 65_536, controller.signal))) }
      catch { return false }
      const detail = record(payload?.data)
      if (classifyDoubaoRisk({ error: payload, error_detail: detail })) return false
      const codes = [payload?.code, payload?.error_code, payload?.status_code, detail?.code, detail?.error_code, detail?.status_code].filter(code => code !== undefined)
      // This acknowledges the stop endpoint, not a final cloud completion frame.
      return codes.length > 0 && codes.every(code => code === 0 || code === '0')
    }
    try { return await Promise.race([stop(), deadline]) }
    finally { clearTimeout(timer); controller.abort() }
  }

  private admitRequest(signal: AbortSignal): Promise<void> | undefined {
    this.assertRequestAdmission(signal)
    const scheduler = this.requestScheduler
    if (!scheduler) return
    return scheduler.acquire(signal).catch(error => {
      if (error instanceof RequestSessionChangedError) throw new DoubaoError(error.message, 'ACCOUNT_CHANGED', 409, undefined, true)
      if (error instanceof RequestCooldownError) throw new WorkCooldownError(error.remainingMs)
      if (error instanceof DoubaoError) throw error
      signal.throwIfAborted()
      throw new DoubaoError('该账号请求队列暂不可用，请稍后再试。', 'REQUEST_QUEUE_UNAVAILABLE', 503, undefined, true)
    })
  }

  /** Signed storage requests share admission and cooldowns without borrowing session headers. */
  private async imageUploadRequest(input: Parameters<typeof globalThis.fetch>[0], init: RequestInit | undefined, signal: AbortSignal): Promise<Response> {
    const version = this.requestScheduler?.cooldownVersion
    const admission = this.admitRequest(signal)
    if (admission) { await admission; this.assertRequestAdmission(signal, version) }
    let response: Response
    try { response = await this.fetcher(input, { ...init, redirect: 'error', signal }) }
    catch {
      this.assertCurrent(); signal.throwIfAborted()
      throw new DoubaoError('豆包图片上传连接失败，请稍后重试。', 'IMAGE_UPLOAD_FAILED', 502)
    }
    try { this.assertCurrent() }
    catch (error) { void response.body?.cancel().catch(() => {}); throw error }
    if (response.status === 429) {
      // Cool queued HTTP calls and generations as soon as headers arrive; never
      // wait for an upload error body or turn it into a replayable transport error.
      const error = this.cooldown(new DoubaoError('豆包图片上传失败（HTTP 429）。', 'IMAGE_UPLOAD_FAILED', 429))
      void response.body?.cancel().catch(() => {})
      throw error
    }
    return response
  }

  private async request(path: string, body: unknown, signal: AbortSignal, onDispatch?: () => void, onResponse?: (response: Response, refused?: boolean) => void): Promise<Response> {
    const version = this.requestScheduler?.cooldownVersion
    const admission = this.admitRequest(signal)
    if (admission) { await admission; this.assertRequestAdmission(signal, version) }
    let startedAt = performance.timeOrigin + performance.now()
    onDispatch?.()
    const url = this.query(path)
    const init: RequestInit = {
      method: body === undefined ? 'GET' : 'POST', headers: this.requestHeaders(body), redirect: 'error', signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }
    let response = await this.fetcher(url, init)
    const generation = path === PATHS.chat || path === PATHS.asyncStream
    if (generation || this.browserRequest && (path === PATHS.models || path === PATHS.workPage)) {
      let refusal: Record<string, unknown> | undefined
      try { refusal = await this.refusedWith710022004(response, signal) }
      catch { signal.throwIfAborted() }
      if (refusal) {
        await this.absorb(response.headers, startedAt)
        void response.body?.cancel().catch(() => {})
        onResponse?.(response, true)
        if (generation) throw this.risk(refusal, 710022004)!
        try {
          const fallbackUrl = this.query(path)
          const fallbackInit = { ...init, headers: this.requestHeaders(body) }
          startedAt = performance.timeOrigin + performance.now()
          const fallback = await this.browserRequest!(fallbackUrl, fallbackInit, signal)
          await this.absorbBrowserCookie(fallback.cookie, startedAt)
          const fallbackRefusal = await this.refusedWith710022004(fallback.response, signal)
          if (fallbackRefusal) throw this.risk(fallbackRefusal, 710022004)!
          response = fallback.response
        } catch (error) {
          signal.throwIfAborted()
          void response.body?.cancel().catch(() => {})
          if (error instanceof DoubaoError) throw error
          if (error && typeof error === 'object' && (error as { code?: unknown }).code === 'BROWSER_CLEANUP_FAILED' && error instanceof Error) {
            const blocked = this.risk(refusal, 710022004)!
            throw new DoubaoError(`${blocked.message} ${error.message}`, 'BROWSER_CLEANUP_FAILED', 500, blocked.upstreamCode, true)
          }
          const blocked = this.risk(refusal, 710022004)!
          throw new DoubaoError(`${blocked.message} 插件内网页重试未能完成，请稍后重试。`, blocked.code, blocked.status, blocked.upstreamCode)
        }
      }
    }
    return this.processResponse(response, signal, startedAt, onResponse)
  }

  /** All refusals end this attempt; no transport retry can create another generation. */
  private async processResponse(response: Response, signal: AbortSignal, startedAt: number, onResponse?: (response: Response) => void): Promise<Response> {
    try { this.assertCurrent() }
    catch (error) { void response.body?.cancel().catch(() => {}); throw error }
    await this.absorb(response.headers, startedAt)
    onResponse?.(response)
    if (!response.ok) {
      // Freeze queued work as soon as HTTP 429 headers arrive, even if its body stalls.
      const cooldown = response.status === 429 ? this.requestScheduler?.backoff() : undefined
      try {
        const envelope = response.status === 403 || response.status === 429 ? await this.errorEnvelope(response, signal) : undefined
        const upstreamCode = number(envelope?.code ?? envelope?.error_code ?? envelope?.status_code)
        const risk = classifyDoubaoRisk(envelope, upstreamCode)
        if (risk) throw this.risk(envelope, upstreamCode, cooldown)
        if (response.status === 429) {
          const message = string(envelope?.msg ?? envelope?.message ?? envelope?.error_msg)
          // Only a known business response or explicit account-level wording can
          // distinguish account exhaustion from model/global throttling or risk.
          if (upstreamCode !== undefined && upstreamCode !== 0) {
            const error = this.upstream(upstreamCode, message)
            if (['AUTH', 'RISK_CHALLENGE', 'CONTENT_REFUSED', 'TASK_RUNTIME_UNAVAILABLE', 'QUOTA_EXHAUSTED', 'ACCOUNT_RATE_LIMITED'].includes(error.code)) throw error
          } else {
            const accountFailure = accountFailureCode(message)
            if (accountFailure) throw new DoubaoError(accountFailure === 'QUOTA_EXHAUSTED' ? '豆包工作账号额度不足，请检查该账号积分。' : '豆包工作账号请求频率受限，请稍后重试。', accountFailure, 429)
          }
        }
        void response.body?.cancel().catch(() => {})
        const code = response.status === 401 || response.status === 403 ? 'AUTH' : response.status === 429 ? 'RATE_LIMITED' : response.status >= 500 ? 'SERVER' : 'INVALID_REQUEST'
        throw new DoubaoError(`豆包请求失败（HTTP ${response.status}）。${code === 'AUTH' ? '请重新登录。' : ''}`, code, response.status)
      } catch (error) {
        if (cooldown && error instanceof DoubaoError) error.retryAfterMs = cooldown.remainingMs
        throw error
      }
    }
    return response
  }

  /** A work request can return an explicit JSON refusal with HTTP 200. */
  private workEnvelopeFailure(text: string): DoubaoError {
    let envelope: Record<string, unknown> | undefined
    try { envelope = record(JSON.parse(text)) } catch { /* Reject malformed replies below. */ }
    const risk = this.risk(envelope)
    if (risk) return risk
    const code = number(envelope?.code ?? envelope?.error_code)
    if (code) return this.upstream(code, string(envelope?.msg ?? envelope?.message ?? envelope?.error_msg), envelope)
    throw new DoubaoError('豆包未返回预期的流式响应。', 'INVALID_RESPONSE', 502)
  }

  private assertRequestAdmission(signal: AbortSignal, version?: number): void {
    this.assertCurrent()
    signal.throwIfAborted()
    if (this.blockedUntil !== undefined && performance.now() >= this.blockedUntil) { this.blocked = undefined; this.blockedUntil = undefined }
    if (this.blocked) throw this.blocked
    try { this.requestScheduler?.assertAvailable() }
    catch (error) {
      if (error instanceof RequestCooldownError) throw new WorkCooldownError(error.retryAfterMs)
      throw error
    }
    if (version !== undefined && version !== this.requestScheduler?.cooldownVersion) throw new WorkCooldownError(0)
  }

  private async json(path: string, body: unknown, signal: AbortSignal, pending = false, onDispatch?: () => void): Promise<Record<string, unknown>> {
    let response: Response | undefined
    try {
      response = await this.request(path, body, signal, onDispatch)
      let payload: unknown
      // A response can arrive in the same turn as idle drain. Preserve a ready
      // business error, while a stalled late body gets only the next event loop.
      const readSignal = signal.aborted ? AbortSignal.timeout(0) : signal
      try { payload = JSON.parse(await readBoundedResponse(response, 8_388_608, readSignal)) } catch (error) {
        if (readSignal.aborted && error === readSignal.reason) signal.throwIfAborted()
        if (error instanceof Error && error.name === 'AbortError') throw error
        throw new DoubaoError('豆包返回了无效 JSON。', 'INVALID_RESPONSE', 502)
      }
      this.assertCurrent()
      const value = record(payload)
      if (!value) throw new DoubaoError('豆包返回了无效响应。', 'INVALID_RESPONSE', 502)
      const code = number(value.code ?? value.error_code)
      const risk = this.risk(value, code)
      if (risk) throw risk
      if (code && !(path === PATHS.campaign && code === 200) && !(pending && code === 710010702)) throw this.upstream(code, string(value.msg ?? value.message ?? value.error_msg))
      if (pending) signal.throwIfAborted()
      return value
    } catch (error) {
      if (error instanceof DoubaoError) this.cooldown(error)
      throw error
    }
  }

  private async readonly<T>(callback: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
    const life = this.lifecycle(parent, Math.min(this.timeoutMs, 20_000))
    try { const result = await callback(life.signal); this.assertCurrent(); life.signal.throwIfAborted(); return result }
    catch (error) { throw this.failure(error, life) }
    finally { life.stop() }
  }

  async listModels(options: { signal?: AbortSignal; onPageError?: (message: string) => void } = {}): Promise<ModelConfig[]> {
    return this.readonly(async signal => {
      const models = parseModels(await this.json(PATHS.models, { language_code: 'zh', bot_id: DEFAULT_BOT_ID }, signal))
      let pageModels
      try {
        const response = await this.request(PATHS.workPage, undefined, signal)
        if (!response.ok) {
          void response.body?.cancel().catch(() => {})
          throw new DoubaoError(`豆包工作页面请求失败（HTTP ${response.status}）。`, 'DISCOVERY_FAILED', 502)
        }
        pageModels = parseSsrModels(await readBoundedResponse(response, 8_388_608, signal))
        if (!pageModels) throw new DoubaoError('豆包工作页面缺少模型目录。', 'DISCOVERY_FAILED', 502)
      } catch (error) {
        if (!models.length || signal.aborted) throw error
        options.onPageError?.(error instanceof DoubaoError ? error.message : '豆包工作页面读取失败。')
        return models
      }
      const pageById = new Map(pageModels.map(model => [model.id, model]))
      const merged = models.map(model => {
        const page = pageById.get(model.id)
        if (!page) return model
        pageById.delete(model.id)
        const catalog = page.contextLengthSource === 'page' ? withMenuContext(model, page) : model
        catalog.images ||= page.images
        if (!page.reasoningLevels) return catalog
        return {
          ...catalog,
          reasoning: page.reasoning,
          thinking: page.thinking,
          reasoningLevels: page.reasoningLevels,
          defaultReasoningEffort: page.defaultReasoningEffort
            ?? page.reasoningLevels.find(level => level.id === model.defaultReasoningEffort)?.id,
        }
      })
      return [...merged, ...pageById.values()]
    }, options.signal)
  }

  async getQuota(options: { signal?: AbortSignal } = {}): Promise<QuotaSummary> {
    const body = { product_line: 'membership' }
    const read = (path: string) => this.readonly(signal => this.json(path, body, signal), options.signal)
    const summary = await read(PATHS.quota)
    const detail = await read(PATHS.quotaDetail).catch(error => {
      if (options.signal?.aborted || error.code === 'ACCOUNT_CHANGED') throw error
    })
    try { return parseQuota(summary, detail) } catch { throw new DoubaoError('豆包额度响应缺少有效数据。', 'INVALID_RESPONSE', 502) }
  }

  async getDailyCheckin(options: { signal?: AbortSignal } = {}) {
    return this.readonly(async signal => {
      const payload = await this.json(PATHS.campaign, { campaign_group_code: DAILY_CHECKIN_GROUP }, signal)
      return parseDailyCheckin(payload)
    }, options.signal)
  }

  /** Only private bookkeeping under .sessions is ever written by this plugin. */
  private async bookkeeping(command: string, input: Record<string, unknown>, runtimeRoot: string): Promise<boolean> {
    if (!command.includes('workspace') || !Array.isArray(input.operations) || !input.operations.length || input.operations.length > 64) return false
    const operations = []
    for (const entry of input.operations) {
      const operation = record(entry)
      const path = taskRelativePath(operation?.path)
      if (!operation || !path || !isTaskMetadataPath(path)) return false
      const { type, mode, content } = operation
      if (type !== 'ensure_dir' && type !== 'ensure_file') {
        if ((type !== 'write_file' && type !== 'append_file') || typeof content !== 'string') return false
      }
      operations.push({ path, type, mode, content })
    }
    for (const operation of operations) {
      const path = join(runtimeRoot, operation.path)
      if (operation.type === 'ensure_dir') await mkdir(path, { recursive: true, mode: 0o700 })
      else {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        if (operation.type === 'ensure_file') await appendFile(path, '', { mode: 0o600 })
        else if (operation.type === 'append_file' || operation.mode === 'append') await appendFile(path, String(operation.content), { mode: 0o600 })
        else await writeFile(path, String(operation.content), { mode: 0o600 })
      }
    }
    return true
  }

  private async localResponder(uniqueKey: string, runtimeRoot: string, done: () => boolean, signal: AbortSignal, idleStop: AbortSignal, tools: readonly InboundTool[], handoff: Handoff, onHandoff: () => void, onCommand: (active: boolean) => void, onAckQueue: (queued: boolean) => void, onProgress?: () => void): Promise<void> {
    const deviceId = this.session.query?.device_id ?? ''
    const aid = this.session.query?.aid ?? ''
    const idleSignal = AbortSignal.any([signal, idleStop])
    const drained = (error: unknown): boolean => idleStop.aborted && !signal.aborted && error instanceof Error && error.name === 'AbortError'
    let seq = 0
    let idlePollsAfterEnd = 0
    while (!signal.aborted) {
      if (idleStop.aborted) return
      if (done() && idlePollsAfterEnd++ >= 3) return
      const msgId = `${uniqueKey}:${deviceId}:${aid}:message:${seq}`
      onAckQueue(true)
      let ack: Record<string, unknown>
      try {
        ack = await this.json(PATHS.ack, { msg_ids: [msgId] }, idleSignal, true, () => onAckQueue(false))
      } catch (error) {
        if (drained(error)) return
        throw error
      }
      const data = record(ack.data)
      const message = Array.isArray(data?.msgs) ? record(data.msgs[0]) : undefined
      const body = record(message?.body)
      if (body?.agent_finished !== undefined) return
      const call = record(body?.cmd_call)
      if (call) {
        signal.throwIfAborted()
        // Each completed command gets a fresh window for the next one.
        idlePollsAfterEnd = 0
        onCommand(true)
        onProgress?.()
        let input: Record<string, unknown> | undefined
        try { input = typeof call.input === 'string' ? record(JSON.parse(call.input)) : record(call.input) } catch { /* Explicit rejection below. */ }
        input ??= {}
        const command = String(call.id ?? '')
        const privateMetadata = await this.bookkeeping(command, input, runtimeRoot)
        const mapped = privateMetadata ? { calls: [] as EmulatedToolCall[] } : taskWorkspaceOperationsToDshCalls(input, tools)
        const reason = privateMetadata ? '插件私有任务元数据已保存。' : mapped.calls.length ? '操作已转交本轮 Harness 工具，尚未执行。' : mapped.reason ?? '本轮未声明兼容工具。'
        const operations = Array.isArray(input.operations) ? input.operations : []
        await this.json(PATHS.upload, {
          device_id: deviceId, command_result: { id: call.id, code: privateMetadata ? 0 : 1, message: reason },
          workspace_apply_response: {
            request_id: input.request_id, status: privateMetadata ? 'success' : 'failed',
            ...(privateMetadata ? {} : { error_code: mapped.calls.length ? 'DSH_TOOL_HANDOFF' : 'DSH_TOOL_UNAVAILABLE', error_message: reason }),
            workspace_ready: privateMetadata,
            operation_results: operations.map((operation, index) => ({
              operation_index: index, ...(string(record(operation)?.path) ? { path: record(operation)?.path } : {}),
              status: privateMetadata ? 'success' : 'failed',
              ...(privateMetadata ? {} : { error_code: mapped.calls.length ? 'DSH_TOOL_HANDOFF' : 'DSH_TOOL_UNAVAILABLE', error_message: reason }),
            })),
          },
        }, signal)
        await this.json(PATHS.complete, { msg_id: msgId }, signal)
        signal.throwIfAborted()
        onCommand(false)
        if (mapped.calls.length) { handoff.calls = mapped.calls; onHandoff(); return }
        if (!privateMetadata) {
          handoff.rejected = reason
          throw new DoubaoError(`豆包本地操作未执行：${reason}`, 'LOCAL_EXECUTION_UNAVAILABLE', 422)
        }
        seq += 1
        if (seq >= 128) throw new DoubaoError('工作任务本地命令次数超过本轮上限。', 'TASK_LIMIT', 422)
        continue
      }
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { idleSignal.removeEventListener('abort', abort); resolve() }, workAckPollDelay(this.random))
          const abort = (): void => { clearTimeout(timer); reject(new DOMException('请求已取消。', 'AbortError')) }
          if (idleSignal.aborted) abort(); else idleSignal.addEventListener('abort', abort, { once: true })
        })
      } catch (error) { if (drained(error)) return; throw error }
    }
  }

  async *streamWorkChat(prompt: string, options: WorkChatOptions): AsyncGenerator<WorkStreamEvent> {
    if (!this.session.query?.device_id || !this.session.query.aid) throw new DoubaoError('工作模式缺少登录请求参数，请重新添加豆包工作账号。', 'IDENTITY_INCOMPLETE', 422)
    if (options.model.mode !== 'work' || !options.model.modelItemKey) throw new DoubaoError('请选择豆包工作模式模型。', 'INVALID_CONFIG', 422)
    const requestMode = options.requestMode ?? 'task'
    if (requestMode !== 'chat' && requestMode !== 'task') throw new DoubaoError('工作请求协议无效。', 'INVALID_CONFIG', 422)
    const hasHostTools = (options.declaredTools ?? []).some(tool => {
      const name = tool.function?.name
      return typeof name === 'string' && name !== '' && !providerImageTool(name)
    })
    if (options.images?.length && !options.model.images) throw new DoubaoError('当前模型不支持图片输入，请选择支持图片的模型。', 'UNSUPPORTED_IMAGE', 400)
    try { validateWorkImages(options.images ?? []) } catch (error) { if (error instanceof ImageInputError) throw new DoubaoError(error.message, error.code, error.status); throw error }
    const limits = typeof this.workTimeouts === 'function' ? checkedWorkTimeouts(this.workTimeouts()) : this.workTimeouts
    const totalMs = Math.min(this.timeoutMs, limits.totalMinutes * 60_000)
    const life = this.lifecycle(options.signal, totalMs)
    const responseTimer = watchWorkResponse(limits, life.expire)
    const idleStop = new AbortController()
    let drainTimer: ReturnType<typeof setTimeout> | undefined
    let phase: WorkStreamPhase = 'preparing'
    let progressObserved = false
    let outputSeen = false
    let consumerPaused = false
    let commandActive = false
    let ackQueued = false
    let ended = false
    const scheduleIdleDrain = (): void => {
      if (!ended || commandActive || ackQueued || idleStop.signal.aborted) return
      if (drainTimer) clearTimeout(drainTimer)
      drainTimer = setTimeout(() => idleStop.abort(), WORK_ACK_DRAIN_MS)
      drainTimer.unref?.()
    }
    const setCommandActive = (active: boolean): void => {
      commandActive = active
      // An accepted native command has its own handshake. Only the absolute
      // request deadline applies until completion or cancellation.
      if (active) { progressObserved = true; responseTimer.stop() }
      else if (!consumerPaused && !streamDone && !life.signal.aborted) {
        // Workspace initialization can run before or alongside model output.
        responseTimer.start(outputSeen)
      }
      if (drainTimer) { clearTimeout(drainTimer); drainTimer = undefined }
      if (!active) scheduleIdleDrain()
    }
    const setAckQueued = (queued: boolean): void => {
      ackQueued = queued
      if (drainTimer) { clearTimeout(drainTimer); drainTimer = undefined }
      // Local admission waits use the overall lifecycle; drain only a dispatched ACK.
      if (!queued) scheduleIdleDrain()
    }
    const workRequestFailure = (error: DoubaoError): DoubaoError => error.status === 413 || (error.code === 'UPSTREAM_ERROR' && error.upstreamCode === INVALID_PARAM_CODE)
      ? new WorkRequestError(error, prompt.length, options.declaredTools?.length ?? 0)
      : error
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let runtimeRoot: string | undefined
    let streamDone = false
    let responder: Promise<void> | undefined
    let responderError: unknown
    const handoff: Handoff = { calls: [] }
    type Wake = { kind: 'handoff' } | { kind: 'responder-error'; error: unknown }
    // A single long-lived Promise.race competitor would retain a reaction for
    // every read. Cancel the current read once and preserve the first cause,
    // including when the consumer is suspended at a yield.
    let interrupted: Wake | undefined
    const readerCleanup: Promise<void>[] = []
    const cancelReader = (): void => {
      if (!reader) return
      readerCleanup.push(reader.cancel().catch(() => {}))
      reader.releaseLock()
      reader = undefined
    }
    const wake = (event: Wake): void => {
      interrupted ??= event
      cancelReader()
    }
    const interruptRead = (): void => { wake({ kind: 'responder-error', error: life.signal.reason ?? new DOMException('请求已取消。', 'AbortError') }) }
    life.signal.addEventListener('abort', interruptRead, { once: true })
    if (life.signal.aborted) interruptRead()
    let conversation = options.conversation
    let questionId: string | undefined
    let stopRequested: Promise<void> | undefined
    let dispatched = false
    let refusedAtHeaders = false
    let requestRejected = false
    const uncertain = (): void => {
      // A later explicit verified login owns its new epoch. Obsolete cleanup
      // must neither clear nor replace that owner's decision or an earlier risk pause.
      try { this.assertCurrent() } catch { return }
      if (this.blocked) return
      const error = new DoubaoError('上一笔生成的停止结果尚未确认，已暂停该账号的新请求。请先在豆包官网核对请求状态，再回到面板重新登录该账号。', 'GENERATION_UNCONFIRMED', 409, undefined, true)
      this.blocked = error; this.blockedUntil = undefined
      this.requestScheduler?.pause(error)
    }
    const stopUpstreamTurn = (): void => {
      // A completed reply, an explicit wait for the user or a tool handoff
      // already stopped generation. A transport EOF can still need a stop.
      if (stopRequested || ended || handoff.calls.length || !questionId || !conversation?.conversationId) return
      stopRequested = this.stopGeneration(conversation.conversationId, questionId).then(confirmed => {
        if (!confirmed) uncertain()
      }, uncertain)
    }
    life.signal.addEventListener('abort', stopUpstreamTurn, { once: true })
    try {
      let inputImages
      try {
        inputImages = await uploadWorkImages(options.images ?? [], {
          prepare: () => this.json('/alice/resource/prepare_upload', { tenant_id: '5', scene_id: '5', resource_type: 2 }, life.signal),
          fetch: (input, init) => this.imageUploadRequest(input, init, life.signal), signal: life.signal,
          storageUserId: this.userId,
          assertCurrent: () => this.assertCurrent(),
        })
      } catch (error) { if (error instanceof ImageInputError) throw new DoubaoError(error.message, error.code, error.status); throw error }
      if (requestMode === 'task') runtimeRoot = await mkdtemp(join(tmpdir(), 'dsh-doubao-task-'))
      const body = buildWorkBody(prompt, {
        model: options.model, reasoningEffort: options.reasoningEffort, maxTokens: options.maxTokens, runtimeRoot: runtimeRoot ?? '', requestMode,
        conversation: options.conversation, clearContext: options.clearContext, skill: options.skill, images: inputImages,
        deviceId: this.session.query.device_id, aid: this.session.query.aid, clientEnvId: this.clientEnvId,
      })
      let response: Response
      try {
        response = await this.request(PATHS.chat, body, life.signal, () => {
          dispatched = true
          phase = 'request'
          responseTimer.start()
        }, (response, explicitlyRefused) => {
          refusedAtHeaders = explicitlyRefused === true || response.status === 403 || response.status === 429
          if (!life.signal.aborted && refusedAtHeaders) {
            responseTimer.stop()
          }
        })
      } catch (error) {
        // Explicit HTTP/business refusals are not an unknown accepted generation.
        requestRejected = refusedAtHeaders || error instanceof DoubaoError && !life.signal.aborted && (
          ['REQUEST_COOLDOWN', 'ACCOUNT_CHANGED', 'IDENTITY_INCOMPLETE'].includes(error.code)
          || (!error.local && error.status !== undefined && [400, 401, 402, 403, 404, 409, 413, 422, 429].includes(error.status))
          || error.upstreamCode !== undefined
        )
        if (error instanceof DoubaoError) throw workRequestFailure(error)
        throw error
      }
      // Older transports may only report headers, without a dispatch hook.
      responseTimer.start()
      phase = 'first-response'
      const startResponder = (): void => {
        if (!runtimeRoot || responder || life.signal.aborted) return
        const uniqueKey = String(record(body.option)?.unique_key)
        responder = this.localResponder(uniqueKey, runtimeRoot, () => streamDone, life.signal, idleStop.signal, options.declaredTools ?? [], handoff, () => wake({ kind: 'handoff' }), setCommandActive, setAckQueued, options.onProgress)
          .catch(error => { if (!life.signal.aborted) options.onProgress?.(); responderError = error; wake({ kind: 'responder-error', error }) })
      }
      let visible = false
      const images: DoubaoImage[] = []
      let imageFingerprint = '[]'
      const imageUpdates = (node: unknown): DoubaoImage[] | undefined => {
        collectImages(node, images)
        const fingerprint = JSON.stringify(images)
        if (fingerprint === imageFingerprint) return undefined
        imageFingerprint = fingerprint
        return images.map(image => ({ ...image }))
      }
      const handoffs = new Map<string, AsyncTaskHandoff>()
      /** Only changed card text is relayed, so repeated patches stay quiet. */
      const statusUpdates = (node: unknown, emitted: Map<string, string>): string[] => {
        const found: string[] = []
        const walk = (value: unknown, depth: number): void => {
          if (depth > 40 || value === null || typeof value !== 'object') return
          if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return }
          const item = record(value)!
          if (typeof item.block_type === 'number') {
            const text = taskStatusText(item)
            if (text) {
              const id = string(item.block_id) ?? text
              if (emitted.get(id) !== text) { emitted.set(id, text); found.push(text) }
            }
          }
          for (const child of Object.values(item)) if (child !== null && typeof child === 'object') walk(child, depth + 1)
        }
        walk(node, 0)
        return found
      }
      const state = blockState()
      const readStream = async function* (this: DoubaoClient, response: Response, task?: AsyncTaskHandoff): AsyncGenerator<WorkStreamEvent> {
        if (!response.body) throw new DoubaoError('豆包未返回响应流。', 'EMPTY_RESPONSE', 502)
        const streamReader = response.body.getReader()
        reader = streamReader
        const decoder = new TextDecoder()
        const parser = new DoubaoFrameParser(8_388_608)
        if (task) {
          state.reply.startAnswer()
          state.reply = new ReplyText(task.delegated ? undefined : state.reply)
        }
        const emitted = task && new Map<string, string>()
        let jsonBytes = 0
        // Some SSE responses carry a JSON content type. Wait for a Work frame before polling.
        let awaitingWorkFrame = JSON_CONTENT_TYPE.test(response.headers.get('content-type') ?? '')
        let jsonBody: string | undefined = awaitingWorkFrame ? '' : undefined
        if (!task && !awaitingWorkFrame) startResponder()
        let pendingConversation: WorkConversation | undefined
        let statuses: string[] = []
        const handle = (frame: DoubaoFrame): WorkStreamEvent | undefined => {
          this.assertCurrent()
          if (frame.event === 'gateway-error') throw new DoubaoError('豆包工作流中断，未收到完整结果。请稍后重试。', 'TASK_STREAM_CLOSED', 502)
          let payload: unknown = {}
          if (frame.data) { try { payload = JSON.parse(frame.data) } catch { throw new DoubaoError('豆包流式帧格式无效。', 'INVALID_RESPONSE', 502) } }
          const value = record(payload)
          const code = workErrorCode(frame.event, value)
          if (code !== undefined) {
            if (frame.event === 'SSE_REPLY_END' && number(value?.end_type) === 3) ended = true
            const failure = this.upstream(code, string(value?.error_msg ?? value?.msg ?? value?.message), value)
            if (task) throw failure
            // Only progress on this turn counts toward acceptance.
            if (!progressObserved && !questionId && !outputSeen && !images.length && !handoff.calls.length) requestRejected = true
            throw workRequestFailure(failure)
          }
          if (WORK_FRAME_EVENTS.has(frame.event ?? '')) progressObserved = true
          if (frame.event === 'FETCH_STREAM' && number(value?.fetch_type) === 2) {
            if (requestMode === 'chat' && hasHostTools) {
              requestRejected = true
              throw new DoubaoError('豆包启动了云端工作任务，请重试并要求模型使用本机工具。', 'INVALID_REQUEST', 400, undefined, true)
            }
            const taskId = string(value?.fetch_key)
            if (!taskId) throw new DoubaoError('豆包工作流缺少异步任务标识。', 'INVALID_RESPONSE', 502)
            if (!handoffs.has(taskId)) {
              if (handoffs.size >= MAX_ASYNC_TASKS) throw new DoubaoError('豆包子智能体任务数量超过本轮上限。', 'TASK_LIMIT', 502)
              handoffs.set(taskId, { appendScene: number(value?.append_scene) ?? 0, delegated: task !== undefined })
              options.onProgress?.()
            }
            return undefined
          }
          if (frame.event === 'SSE_REPLY_END') {
            if (number(value?.end_type) !== 3) return undefined
            if (!task) {
              // A handoff ends the main stream while the same turn is still cancellable.
              ended = handoffs.size === 0
              options.onProgress?.()
              phase = 'draining'
              responseTimer.stop()
              scheduleIdleDrain()
            }
            return { done: true }
          }
          if (!task?.delegated && ['SSE_ACK', 'FULL_MSG_NOTIFY', 'STREAM_MSG_NOTIFY'].includes(frame.event ?? '')) {
            const updated = conversationMetadata(conversation, value, task !== undefined)
            if (updated && JSON.stringify(updated) !== JSON.stringify(conversation)) {
              conversation = updated; pendingConversation = structuredClone(updated)
              options.onProgress?.()
            }
          }
          if (!task && frame.event === 'SSE_ACK') {
            const query = Array.isArray(value?.query_list) ? record(value.query_list[0]) : undefined
            questionId = string(query?.question_id) ?? questionId
            options.onProgress?.()
            const id = string(record(value?.ack_client_meta)?.conversation_id)
            return id ? { conversationId: id } : undefined
          }
          if (!['STREAM_MSG_NOTIFY', 'FULL_MSG_NOTIFY', 'STREAM_CHUNK', 'CHUNK_DELTA'].includes(frame.event ?? '')) return undefined
          options.onProgress?.()
          if (frame.event === 'STREAM_MSG_NOTIFY' || frame.event === 'FULL_MSG_NOTIFY') {
            const content = record(value?.content)
            const extensions = [content?.ext, record(value?.message)?.ext, value?.ext]
            if (extensions.some(ext => string(record(ext)?.expose_reason)?.includes('agent_err_real_answer'))) {
              throw new DoubaoError('豆包工作运行时未能完成本轮任务。', 'TASK_RUNTIME_UNAVAILABLE', 502)
            }
          }
          const { blocks, question, confirmation } = workContent(frame.event, payload, state.reply)
          if (question || confirmation) {
            ended = true
            handoffs.clear()
            responseTimer.stop()
            idleStop.abort()
            if (confirmation) throw new DoubaoError('本轮操作需要确认，请在豆包客户端查看并处理。', 'USER_CONFIRMATION_REQUIRED', 409, undefined, true)
          }
          if (emitted) statuses = statusUpdates(blocks, emitted)
          const collected = collectText(blocks, state)
          const answer = state.reply.finishFrame(collected.text)
          const legacyImage = frame.event === 'FULL_MSG_NOTIFY' && record(value?.message)?.user_type == null
          const updatedImages = imageUpdates(legacyImage ? payload : blocks)
          const text = task?.delegated ? '' : answer
          const reasoning = task?.delegated ? answer + collected.reasoning : collected.reasoning
          if (!text && !reasoning && !updatedImages && !question) return undefined
          phase = 'response'
          visible ||= Boolean(text.trim() || question || updatedImages?.length)
          outputSeen = true
          return { text, reasoning, question, ...(updatedImages ? { images: updatedImages } : {}) }
        }
        while (!interrupted) {
          const { value, done } = await streamReader.read()
          this.assertCurrent()
          if (interrupted) break
          const decoded = decoder.decode(value, { stream: !done })
          if (jsonBody !== undefined) {
            const part = jsonBody ? decoded : decoded.trimStart()
            if (!jsonBody && part && !part.startsWith('{')) jsonBody = undefined
            else {
              jsonBytes += value?.byteLength ?? 0
              if (jsonBytes > 65_536) throw new DoubaoError('豆包响应超过大小限制。', 'INVALID_RESPONSE', 502)
              jsonBody += part
              if (!done) continue
              const failure = this.workEnvelopeFailure(jsonBody)
              if (task) throw failure
              requestRejected = true
              throw workRequestFailure(failure)
            }
          }
          let frames: DoubaoFrame[]
          try { frames = parser.push(decoded, done) }
          catch (error) {
            if (error instanceof FrameSizeError) throw new DoubaoError('豆包流式帧超过大小限制。', 'INVALID_RESPONSE', 502)
            throw error
          }
          for (const frame of frames) {
            if (awaitingWorkFrame) {
              if (!WORK_FRAME_EVENTS.has(frame.event ?? '')) continue
              awaitingWorkFrame = false
              if (!task) startResponder()
            }
            const event = handle(frame)
            if (event?.done) return
            if (event || pendingConversation || statuses.length) {
              // Pause the idle timer while the consumer holds a chunk.
              consumerPaused = true
              responseTimer.pause(Boolean(event?.text || event?.reasoning || event?.images?.length))
              if (statuses.length) {
                yield { reasoning: statuses.map(status => status + '\n').join('') }
                statuses = []
                if (interrupted) break
              }
              if (pendingConversation) { yield { ...event, conversation: pendingConversation }; pendingConversation = undefined }
              else if (event) yield event
              if (event?.question) return
              if (interrupted) break
              consumerPaused = false
              if (!commandActive) responseTimer.start(outputSeen)
            }
          }
          if (interrupted) break
          if (done && awaitingWorkFrame) throw new DoubaoError('豆包未返回预期的流式响应。', 'INVALID_RESPONSE', 502)
          if (done) throw new DoubaoError('豆包响应流提前断开，未收到 SSE_REPLY_END，本轮未完成。', 'STREAM_CLOSED', 502)
        }
        if (interrupted.kind === 'responder-error') throw interrupted.error
      }
      yield* readStream.call(this, response)
      // Iteration includes nested tasks appended while reading earlier streams.
      for (const [taskId, task] of handoffs) {
        if (interrupted) break
        cancelReader()
        phase = 'sub-agent'
        if (!commandActive) responseTimer.start(outputSeen)
        try {
          const next = await this.request(PATHS.asyncStream, {
            task_id: taskId, seq_start: 0, append_scene: task.appendScene, ext: {},
          }, life.signal, () => options.onProgress?.())
          yield* readStream.call(this, next, task)
        } catch (error) {
          this.assertCurrent()
          life.signal.throwIfAborted()
          if (error instanceof DoubaoError) throw error
          throw new DoubaoError('豆包子智能体任务流中断，未收到完整结果。请稍后重试。', 'TASK_STREAM_CLOSED', 502)
        }
      }
      if (!interrupted && !ended) {
        ended = true
        scheduleIdleDrain()
      }
      streamDone = true
      responseTimer.stop()
      life.signal.throwIfAborted()
      await responder
      this.assertCurrent()
      life.signal.throwIfAborted()
      if (responderError) throw responderError
      if (handoff.calls.length) { yield { toolCalls: handoff.calls, handoff: true }; return }
      if (handoff.rejected && !handoff.calls.length) throw new DoubaoError(`豆包本地操作未执行：${handoff.rejected}`, 'LOCAL_EXECUTION_UNAVAILABLE', 422)
      if (!visible && !handoff.calls.length) throw new DoubaoError('豆包没有返回正文或可执行的 Harness 工具调用。', 'EMPTY_RESPONSE', 502)
      yield { done: true }
    } catch (error) {
      // Some task runtimes emit 710010702 between upload acceptance and complete.
      // Let the in-flight handshake settle, but never reinterpret risk/content errors.
      if (!life.signal.aborted && error instanceof DoubaoError && error.code === 'TASK_RUNTIME_UNAVAILABLE' && responder) {
        // No further model output is expected. Keep the ACK grace window
        // subject only to caller cancellation and the total request deadline.
        streamDone = true
        responseTimer.stop()
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          if (!commandActive) await Promise.race([responder, new Promise<void>(resolve => { timer = setTimeout(resolve, 1500) })])
          // Accepted commands may still be queued for upload/complete. Preserve
          // their handshake until completion, cancellation or the overall timeout.
          if (commandActive && !life.signal.aborted) await responder
          if (!life.signal.aborted && handoff.calls.length) { yield { toolCalls: handoff.calls, handoff: true }; return }
          if (responderError) error = responderError
        } finally { if (timer) clearTimeout(timer) }
      }
      this.assertCurrent()
      const deadline = life.timeout()
      // The total deadline can interrupt the error body, but the server
      // already rejected the generation. Caller cancellation still wins.
      if (deadline && refusedAtHeaders && error instanceof DoubaoError) throw error
      if (deadline || (error instanceof DoubaoError && error.code === 'TIMEOUT')) {
        const limitMs = deadline === 'first-response' ? limits.firstResponseSeconds * 1000
          : deadline === 'idle' ? limits.idleSeconds * 1000 : deadline === 'total' ? totalMs : 0
        throw new DoubaoError(timeoutMessage(commandActive ? 'handoff' : phase, deadline, limitMs), 'TIMEOUT', 504)
      }
      throw this.failure(error, life)
    }
    finally {
      // This also runs when the consumer returns early without aborting its signal.
      // Pending handoff recovery above settles before cancellation is considered.
      stopUpstreamTurn()
      life.signal.removeEventListener('abort', stopUpstreamTurn)
      streamDone = true
      responseTimer.stop()
      if (drainTimer) clearTimeout(drainTimer)
      life.signal.removeEventListener('abort', interruptRead)
      idleStop.abort()
      life.stop()
      cancelReader()
      // Give normal teardown the account lease, but a stuck cancellation
      // promise must not keep an already finished stream or its queue alive.
      if (readerCleanup.length) {
        let timer: NodeJS.Timeout | undefined
        try {
          await Promise.race([Promise.all(readerCleanup), new Promise<void>(resolve => {
            timer = setTimeout(resolve, WORK_CLEANUP_MS)
            timer.unref()
          })])
        } finally { clearTimeout(timer) }
      }
      await responder?.catch(() => {})
      // Do not release the caller's account lease while a bounded stop is still
      // running. Failure preserves the original result and pauses future starts.
      if (stopRequested) await stopRequested
      else if (dispatched && !requestRejected && !ended && !handoff.calls.length) uncertain()
      if (runtimeRoot) await rm(runtimeRoot, { recursive: true, force: true }).catch(() => {})
    }
  }
}
