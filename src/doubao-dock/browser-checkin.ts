/** Opt-in check-in in a disposable browser; never reads an existing profile. */
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AuthError, browserCandidates, CdpConnection, loginIdentityPageProgram, parseCookieHeader, terminateBrowser, terminateProfileBrowser } from './auth.js'
import { parseUserId } from './identity.js'
import type { DoubaoSessionSecret } from './types.js'
import { checkinAmount, DAILY_CHECKIN_GROUP, DOUBAO_ORIGIN, number, parseDailyCheckin, PATHS, record, type CheckinObservation, type CheckinResult, type DailyCheckinTask } from './doubao/protocol.js'

const PAGE_URL = `${DOUBAO_ORIGIN}/pc/agent-explore?enter_method=fixed_entry`
const COMPATIBILITY_MARKER = 'SamanthaDoubao/2.38.18'
const CLIENT_HINTS_PAGE = 'chrome://version/'
const STATUS_PATH = '/biz/get_campaign/v3/status/'
const POLL_MS = 100
const PAGE_REQUEST_GRACE_MS = 1_000
const REQUEST_TIMEOUT_MS = 10_000
const AWAITED_PAGE_EVALUATION_TIMEOUT_MS = REQUEST_TIMEOUT_MS + 1_000
const BUTTON_READY_TIMEOUT_MS = 30_000
const MAX_JSON_BYTES = 2_000_000
const CHECKIN_UNAVAILABLE = '豆包官方页面未提供可用的签到入口，请在官方页面完成签到后再试。'
const UNAVAILABLE = '豆包暂未向此账号开放每日签到。'

interface RequestRecord {
  kind: 'status' | 'activity' | 'claim'
  order: number
  responseOrder?: number
  httpStatus?: number
  payload?: Record<string, unknown>
  failed?: boolean
  postData?: string
}

function parseBody(body: unknown): Record<string, unknown> | undefined {
  if (typeof body !== 'string' || body.length > MAX_JSON_BYTES) return undefined
  try { return record(JSON.parse(body)) } catch { return undefined }
}

function requestPath(request: Record<string, unknown> | undefined): string | undefined {
  if (request?.method !== 'POST' || typeof request.url !== 'string') return
  try {
    const url = new URL(request.url)
    if (url.origin === DOUBAO_ORIGIN) return url.pathname
  } catch { return undefined }
}

function activityProgram(url: URL): string {
  return `(async () => {
    if (location.origin !== ${JSON.stringify(DOUBAO_ORIGIN)} || location.pathname !== '/pc/agent-explore') return { wrongOrigin: true }
    const response = await fetch(${JSON.stringify(url.href)}, {
      method: 'POST', credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(${REQUEST_TIMEOUT_MS}),
      headers: { 'content-type': 'application/json', 'agw-js-conv': 'str' },
      body: JSON.stringify({ campaign_group_code: ${JSON.stringify(DAILY_CHECKIN_GROUP)} })
    })
    const text = await response.text()
    return { httpStatus: response.status, body: text.length <= ${MAX_JSON_BYTES} ? text : '' }
  })()`
}

export function buttonExpression(locate: boolean): string {
  return `(() => {
    if (location.origin !== ${JSON.stringify(DOUBAO_ORIGIN)} || location.pathname !== '/pc/agent-explore') return { wrongOrigin: true }
    const available = [...document.querySelectorAll('button,[role=button]')].filter(button =>
      !button.disabled && button.getAttribute('aria-disabled') !== 'true' && button.getClientRects().length &&
      getComputedStyle(button).visibility !== 'hidden' && getComputedStyle(button).display !== 'none')
    const daily = available.filter(button => button.closest('[data-reward-code="daily_signin"][data-reward-source="task_panel"]'))
    const buttons = daily.length ? daily : available.filter(button => ['签到', '立即签到'].includes(button.textContent?.replace(/\\s/g, '')))
    if (buttons.length !== 1 || !${locate}) return { count: buttons.length }
    const button = buttons[0]
    button.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const rect = button.getBoundingClientRect()
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || !button.contains(document.elementFromPoint(x, y))) return { blocked: true }
    return { count: 1, x, y }
  })()`
}

interface Frame { method?: string; sessionId?: string; params?: Record<string, unknown> }
export interface CheckinCdp {
  onEvent?: (frame: Frame) => void
  call(method: string, params?: Record<string, unknown>, sessionId?: string, timeoutMs?: number): Promise<Record<string, unknown>>
}
export interface CheckinBrowserRuntime {
  cdp: CheckinCdp
  sessionId: string
  targetId: string
  isClosed(): boolean
  close(): Promise<void>
}
export interface BrowserCheckinOptions {
  session: DoubaoSessionSecret
  expectedUserId?: string
  directory: string
  signal?: AbortSignal
  timeoutMs?: number
  onClaimSubmitted?: () => Promise<void>
  /** Called when a persisted claim barrier was not released after all. */
  onClaimAborted?: () => void | Promise<void>
  /** @internal Deterministic offline browser tests. */
  launch?: (options: { directory: string; signal: AbortSignal }) => Promise<CheckinBrowserRuntime>
}

function fail(code: string, message: string, status = 502): AuthError { return new AuthError(message, code, status) }
function rewardFailed(): AuthError { return fail('CHECKIN_REWARD_FAILED', '豆包签到奖励发放失败，请在官方页面查看。') }
function pageChanged(): AuthError { return fail('CHECKIN_PAGE_CHANGED', '豆包活动页发生跳转，已停止签到。请在豆包官方页面核对今日状态后再试。', 409) }
type CheckinPhase = 'identity' | 'activity' | 'claim' | 'verification'
function assertBusiness(payload: Record<string, unknown>, httpStatus: number, phase: CheckinPhase): void {
  const code = number(payload.code ?? payload.error_code)
  if (code === 710022004 || number(payload.accountCode) === 710022004) throw fail('RISK_CONTROL', '豆包要求人机验证，请在官方页面完成验证后再试。', 429)
  if (httpStatus === 401 || httpStatus === 403 || code === 710012001) throw fail('SESSION_EXPIRED', '豆包登录已失效，请重新登录。', 401)
  if (httpStatus === 429) throw fail('RATE_LIMITED', '豆包暂时限制了请求，请稍后再试。', 429)
  if (httpStatus !== 200 || ![0, 200].includes(code ?? -1)) {
    const label = { identity: '核验签到账号', activity: '读取签到活动', claim: '提交签到', verification: '确认签到结果' }[phase]
    const details: string[] = []
    if (Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599) details.push(`HTTP ${httpStatus}`)
    if (code !== undefined && Number.isSafeInteger(code) && code >= 0 && code <= 2_147_483_647) details.push(`上游错误码 ${code}`)
    if (code === undefined) details.push('缺少有效业务状态码')
    // Never expose upstream text, response bodies, URLs or saved session data.
    const advice = phase === 'claim' || phase === 'verification'
      ? '请先在豆包官方页面核对签到和奖励结果，再决定是否重试。'
      : '尚未提交领取请求，请在豆包官方页面检查登录和活动状态。'
    throw fail('CHECKIN_UPSTREAM_ERROR', `${label}失败${details.length ? `（${details.join('，')}）` : ''}。${advice}`)
  }
}
async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void operation.catch(() => {}); signal.throwIfAborted() }
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    operation.then(value => { signal.removeEventListener('abort', abort); resolve(value) }, error => { signal.removeEventListener('abort', abort); reject(error) })
    if (signal.aborted) abort()
  })
}

/** Starts an isolated headless browser, with its own loopback CDP port. */
export async function launchCheckinBrowser(options: { directory: string; signal: AbortSignal }): Promise<CheckinBrowserRuntime> {
  options.signal.throwIfAborted()
  const executable = browserCandidates().find(existsSync)
  if (!executable) throw fail('BROWSER_NOT_FOUND', '请先安装 Chrome、Edge 或其他 Chromium 浏览器，或通过 DOUBAO_BROWSER_PATH 指定浏览器。', 400)
  mkdirSync(options.directory, { recursive: true, mode: 0o700 })
  const profile = mkdtempSync(join(options.directory, 'checkin-browser-'))
  let child: ChildProcess | undefined, cdp: CdpConnection | undefined, spawnFailed = false, exited = false
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => closing ??= (async () => {
    // Never discover, connect to, or terminate any browser except this child.
    if (cdp) { void cdp.call('Browser.close').catch(() => {}); cdp.close() }
    if (child) {
      await terminateBrowser(child)
      // The launcher pid may already be gone while the handed-off browser still owns this profile.
      await terminateProfileBrowser(profile)
    }
    for (let attempt = 0; attempt < 10; attempt++) {
      try { rmSync(profile, { recursive: true, force: true }); return } catch { await delay(100) }
    }
    throw fail('BROWSER_CLEANUP_FAILED', '后台签到浏览器已退出，但临时目录清理失败，请检查本机目录权限。')
  })()
  try {
    chmodSync(profile, 0o700)
    child = spawn(executable, ['--headless=new', '--window-size=1280,900', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', 'about:blank'], { stdio: 'ignore', windowsHide: true, detached: false, shell: false })
    // Windows Edge/Chrome may re-launch itself and let this launcher exit with code 0
    // while the browser that owns --user-data-dir is still starting. Other platforms
    // have no hand-off, so their exit still fails startup immediately.
    child.once('exit', () => { exited = true })
    child.once('error', () => { spawnFailed = true })
    let wsUrl: string | undefined
    const deadline = Date.now() + 20_000
    while (!spawnFailed && !(exited && process.platform !== 'win32') && Date.now() < deadline) {
      options.signal.throwIfAborted()
      try {
        const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/)
        if (/^\d+$/.test(port ?? '') && Number(port) > 0 && Number(port) < 65536 && /^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(path ?? '')) { wsUrl = `ws://127.0.0.1:${port}${path}`; break }
      } catch { /* Wait only for this newly created profile's port file. */ }
      await delay(100, undefined, { signal: options.signal })
    }
    if (!wsUrl) throw fail('BROWSER_START_FAILED', '独立签到浏览器未能启动，请检查浏览器后重试。')
    cdp = await CdpConnection.connect(wsUrl, options.signal)
    const targets = await abortable(cdp.call('Target.getTargets'), options.signal)
    const target = Array.isArray(targets.targetInfos) ? targets.targetInfos.map(record).find(row => row?.type === 'page' && row.url === 'about:blank' && typeof row.targetId === 'string') : undefined
    if (!target || typeof target.targetId !== 'string') throw fail('BROWSER_START_FAILED', '无法定位本次后台签到页面。')
    const attached = await abortable(cdp.call('Target.attachToTarget', { targetId: target.targetId, flatten: true }), options.signal)
    if (typeof attached.sessionId !== 'string') throw fail('BROWSER_PROTOCOL', '无法连接本次独立签到页面。')
    const connection = cdp
    return { cdp: connection, sessionId: attached.sessionId, targetId: target.targetId, isClosed: () => spawnFailed || connection.socket.readyState !== 1, close }
  } catch (error) { await close(); throw error }
}

/** Exactly one explicit claim; the official page supplies runtime identity and signatures. */
export async function checkinWithBrowser(options: BrowserCheckinOptions): Promise<CheckinResult> {
  return runCheckinBrowser(options, false)
}

/** Reads today's official activity state without clicking or allowing a claim. */
export async function getCheckinStatusWithBrowser(options: BrowserCheckinOptions): Promise<CheckinObservation> {
  return runCheckinBrowser(options, true)
}

function runCheckinBrowser(options: BrowserCheckinOptions, readOnly: false): Promise<CheckinResult>
function runCheckinBrowser(options: BrowserCheckinOptions, readOnly: true): Promise<CheckinObservation>
async function runCheckinBrowser(options: BrowserCheckinOptions, readOnly: boolean): Promise<CheckinResult | CheckinObservation> {
  const expectedUserId = parseUserId(options.expectedUserId)
  if (!expectedUserId || expectedUserId.trim() !== expectedUserId || expectedUserId.length > 200 || /[\u0000-\u001f\u007f]/.test(expectedUserId)) throw fail('IDENTITY_INCOMPLETE', '当前账号缺少稳定用户身份，请重新登录后再签到。', 400)
  const timeoutMs = options.timeoutMs ?? 90_000
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw fail('INVALID_CONFIG', '签到等待时间无效。', 400)
  if (options.signal?.aborted) throw fail('ABORTED', '签到已取消。', 499)
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
  let runtime: CheckinBrowserRuntime | undefined, finished = false, armed = false, verifiedResult: CheckinResult | CheckinObservation | undefined
  let failure: AuthError | undefined, sequence = 0, claimNetworkId: string | undefined
  const unconfirmed = (): AuthError => claimNetworkId
    ? fail('CHECKIN_UNCONFIRMED', '尚未确认签到及奖励结果。请在豆包官方页面检查，勿重复提交。')
    : fail('CHECKIN_FAILED', '无法确认豆包签到活动状态，请稍后重试。')
  const requests = new Map<string, RequestRecord>()
  try {
    // Validate before creating a profile; cookie values never enter scripts or logs.
    const cookie = parseCookieHeader(options.session.cookie)
    runtime = await (options.launch ?? launchCheckinBrowser)({ directory: options.directory, signal })
    const { cdp, sessionId, targetId } = runtime
    const call = (method: string, params: Record<string, unknown> = {}, page = true, timeoutMs?: number) => { signal.throwIfAborted(); return abortable(cdp.call(method, params, page ? sessionId : undefined, timeoutMs), signal) }
    const check = () => {
      signal.throwIfAborted()
      if (failure) throw failure
      if (runtime!.isClosed()) throw fail('BROWSER_CLOSED', '后台签到浏览器已退出，未能确认签到结果。', 409)
    }
    const launchTask = (task: Promise<void>) => { void task.catch(error => { if (!finished) failure = error instanceof AuthError ? error : fail('BROWSER_PROTOCOL', '无法确认独立签到浏览器的响应。') }) }
    cdp.onEvent = frame => {
      if (finished || signal.aborted) return
      sequence++
      if (frame.method === 'Target.targetDestroyed' && frame.params?.targetId === targetId || frame.method === 'Target.detachedFromTarget' && frame.params?.sessionId === sessionId) { failure = fail('BROWSER_CLOSED', '后台签到浏览器已退出，未能确认签到结果。', 409); return }
      if (frame.sessionId !== sessionId) return
      const params = frame.params ?? {}
      const requestId = typeof params.requestId === 'string' ? params.requestId : ''
      if (!requestId) return
      const request = record(params.request)
      if (frame.method === 'Fetch.requestPaused') {
        const block = async () => { await call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }) }
        if (!armed || requestPath(request) !== PATHS.checkin || typeof params.networkId !== 'string' || !params.networkId) {
          if (armed) failure = fail('CHECKIN_REQUEST_INVALID', '无法核对豆包官方签到请求，已停止领取。')
          launchTask(block())
          return
        }
        // Reserve the one click before looking up missing POST data or saving the submission.
        armed = false
        const networkId = params.networkId
        launchTask((async () => {
          // Fail the paused request without consulting the aborted signal: this
          // path exists so a cancelled turn never reaches the upstream claim.
          const drop = async () => {
            try { await options.onClaimAborted?.() } catch { /* state cleanup is best effort here */ }
            try { await cdp.call('Fetch.failRequest', { requestId, errorReason: 'Aborted' }, sessionId) } catch { /* browser closed */ }
          }
          const entry = requests.get(networkId)
          let body: unknown = request?.postData ?? entry?.postData
          if (body == null) body = await call('Network.getRequestPostData', { requestId: networkId }).then(result => result.postData, () => undefined)
          if (parseBody(body)?.scene !== DAILY_CHECKIN_GROUP) {
            failure = fail('CHECKIN_REQUEST_INVALID', '无法核对豆包官方签到请求，已停止领取。')
            return block()
          }
          try { check() }
          catch (error) {
            await drop()
            return
          }
          try { await options.onClaimSubmitted?.() }
          catch {
            failure = fail('CHECKIN_PERSIST_FAILED', '无法保存签到提交状态，已停止本次领取，请检查本机配置后重试。')
            await drop()
            return
          }
          // The persisted barrier describes a request only after it is released.
          // If the turn ends or is cancelled while the barrier is being saved,
          // fail the paused request and let the caller retract that barrier.
          if (finished || signal.aborted || failure) {
            await drop()
            return
          }
          claimNetworkId = networkId
          if (!entry) requests.set(networkId, { kind: 'claim', order: sequence })
          await call('Fetch.continueRequest', { requestId })
        })())
        return
      }
      if (frame.method === 'Network.requestWillBeSent') {
        const path = requestPath(request)
        if (path?.endsWith(STATUS_PATH)) requests.set(requestId, { kind: 'status', order: sequence })
        if (path === PATHS.campaign) {
          const group = parseBody(request?.postData)?.campaign_group_code
          if (group == null || group === DAILY_CHECKIN_GROUP) requests.set(requestId, { kind: 'activity', order: sequence })
        }
        if (path === PATHS.checkin && !requests.has(requestId)) {
          requests.set(requestId, { kind: 'claim', order: sequence, postData: typeof request?.postData === 'string' ? request.postData : undefined })
        }
        return
      }
      const entry = requests.get(requestId)
      if (!entry || entry.kind === 'claim' && requestId !== claimNetworkId) return
      if (frame.method === 'Network.responseReceived') {
        entry.httpStatus = number(record(params.response)?.status)
        entry.responseOrder = sequence
      }
      if (frame.method === 'Network.loadingFailed') entry.failed = true
      if (frame.method !== 'Network.loadingFinished') return
      void call('Network.getResponseBody', { requestId }).then(response => {
        const body = response.base64Encoded && typeof response.body === 'string' ? Buffer.from(response.body, 'base64').toString('utf8') : response.body
        entry.payload = parseBody(body)
        if (!entry.payload) entry.failed = true
        if (entry.kind === 'activity') {
          const data = record(entry.payload?.data)
          const group = data?.campaign_group_code ?? data?.campaign_code
          if (group && group !== DAILY_CHECKIN_GROUP) requests.delete(requestId)
        }
      }).catch(() => { entry.failed = true })
    }
    await call('Page.enable')
    await call('Runtime.enable')
    // Activity-page startup can replace its renderer several times. Keep XHR
    // response bodies available to CDP across those navigations.
    await call('Network.enable', { maxTotalBufferSize: 10_000_000, maxResourceBufferSize: MAX_JSON_BYTES, enableDurableMessages: true })
    // Interception occurs after the official SDK prepares the request; never edit its URL.
    await call('Fetch.enable', { patterns: [{ urlPattern: `${DOUBAO_ORIGIN}${PATHS.checkin}*`, requestStage: 'Request' }] })
    const cookies = cookie.split(';').map(pair => {
      const at = pair.indexOf('='), name = pair.slice(0, at).trim()
      // Official activity navigation requires the saved session on Doubao subdomains.
      return { name, value: pair.slice(at + 1).trim(), domain: '.doubao.com', path: '/', secure: true, httpOnly: !/(?:csrf|xsrf)/i.test(name) && /^(?:session|sid(?:_|$)|uid(?:_|$)|passport)/i.test(name), sameSite: 'Lax' }
    })
    await call('Network.setCookies', { cookies })
    const evaluate = async (expression: string, timeoutMs?: number): Promise<Record<string, unknown>> => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, true, timeoutMs)
      if (result.exceptionDetails) throw fail('BROWSER_PROTOCOL', '无法读取豆包官方页面，请在浏览器中检查。')
      return record(record(result.result)?.value) ?? {}
    }
    const waitForPage = async (): Promise<boolean> => {
      const readyDeadline = Date.now() + REQUEST_TIMEOUT_MS
      for (;;) {
        check()
        let wrongPage = false
        try {
          const state = await evaluate(`({ready:document.readyState!=='loading',activityPage:location.origin===${JSON.stringify(DOUBAO_ORIGIN)}&&location.pathname==='/pc/agent-explore',wrongOrigin:location.href!=='about:blank'&&(location.origin!==${JSON.stringify(DOUBAO_ORIGIN)}||location.pathname!=='/pc/agent-explore')})`)
          if (state.ready === true && state.activityPage === true) return true
          // A ready intermediate document can still navigate back to the activity.
          wrongPage = state.ready === true && state.wrongOrigin === true
        } catch (error) {
          // A navigation can replace the old execution context before the
          // new document becomes ready. Retry only in this bounded window.
          if (!(error instanceof AuthError) || !['BROWSER_PROTOCOL', 'BROWSER_TIMEOUT'].includes(error.code) || Date.now() >= readyDeadline) throw error
        }
        if (Date.now() >= readyDeadline) {
          if (wrongPage) return false
          throw fail('BROWSER_NAVIGATION_FAILED', '豆包活动页面未能打开，请检查网络后重试。')
        }
        await delay(POLL_MS, undefined, { signal })
      }
    }
    const identityNavigation = await call('Page.navigate', { url: CLIENT_HINTS_PAGE })
    // Client Hints require a secure Chromium page. The internal version page
    // supplies them before any request reaches Doubao.
    if (identityNavigation.errorText) throw fail('BROWSER_PROTOCOL', '无法读取独立浏览器的客户端提示信息，请更新浏览器后再试。')
    const browserIdentity = await evaluate(`(async () => {
      const data = navigator.userAgentData
      if (!data) return {}
      return {
        userAgent: navigator.userAgent,
        metadata: { brands: data.brands, mobile: data.mobile, platform: data.platform,
          ...await data.getHighEntropyValues(['architecture', 'bitness', 'model', 'platformVersion', 'fullVersionList', 'wow64']) }
      }
    })()`, AWAITED_PAGE_EVALUATION_TIMEOUT_MS)
    const metadata = record(browserIdentity.metadata)
    const brands = Array.isArray(metadata?.brands)
      ? metadata.brands.filter(brand => record(brand)?.brand !== 'HeadlessChrome')
      : []
    if (typeof browserIdentity.userAgent !== 'string' || !metadata || !brands.length) {
      throw fail('BROWSER_PROTOCOL', '无法读取独立浏览器的客户端提示信息，请更新浏览器后再试。')
    }
    const userAgentMetadata = {
      ...metadata,
      brands,
      ...(Array.isArray(metadata.fullVersionList) ? {
        fullVersionList: metadata.fullVersionList.filter(brand => record(brand)?.brand !== 'HeadlessChrome'),
      } : {}),
    }
    const savedMarker = options.session.userAgent.match(/\bSamantha(?:Doubao|Cici|Dola)(?:Work)?\/[^\s]+/)?.[0]
    const userAgent = `${browserIdentity.userAgent.replace(/\s*Samantha(?:Doubao|Cici|Dola)(?:Work)?\/[^\s]+/g, '').replace(/\bHeadlessChrome\//g, 'Chrome/')} ${savedMarker ?? COMPATIBILITY_MARKER}`
    await call('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: 'zh-CN,zh;q=0.9', userAgentMetadata })
    requests.clear()
    const navigation = await call('Page.navigate', { url: PAGE_URL })
    if (navigation.errorText || !await waitForPage()) throw fail('BROWSER_NAVIGATION_FAILED', '豆包活动页面未能打开，请检查网络后重试。')
    const identity = async (): Promise<boolean> => {
      check()
      const result = await evaluate(`location.pathname === '/pc/agent-explore' ? ${loginIdentityPageProgram()} : {wrongOrigin:true}`, AWAITED_PAGE_EVALUATION_TIMEOUT_MS)
      if (result.timedOut === true) throw fail('TIMEOUT', '豆包账号核验超时，请稍后重试。', 504)
      if (result.networkError === true) throw fail('NETWORK', '读取豆包账号信息失败，请检查网络后重试。')
      if (result.wrongOrigin === true) return false
      assertBusiness(result, number(result.httpStatus) ?? 0, claimNetworkId ? 'verification' : 'identity')
      if (number(result.accountCode) !== 0) throw fail('SESSION_EXPIRED', '豆包未接受当前登录会话，请重新登录。', 401)
      const actual = parseUserId(result.userId)
      if (!actual) throw fail('IDENTITY_UNCONFIRMED', '无法确认当前浏览器的稳定用户身份，已停止签到。', 409)
      if (actual !== expectedUserId) throw fail('ACCOUNT_CHANGED', '后台签到浏览器中的账号与所选账号不一致，已停止签到。', 409)
      return true
    }
    if (!await identity()) throw pageChanged()
    const campaignUrl = new URL(PATHS.campaign, DOUBAO_ORIGIN)
    for (const [key, value] of Object.entries(options.session.query ?? {})) campaignUrl.searchParams.set(key, value)
    campaignUrl.searchParams.set('web_tab_id', randomUUID())
    const readActivity = async (after = 0): Promise<DailyCheckinTask | undefined> => {
      const phase = claimNetworkId ? 'verification' : 'activity'
      const parse = (payload: Record<string, unknown>, httpStatus?: number) => {
        assertBusiness(payload, httpStatus ?? 0, phase)
        let task: DailyCheckinTask | undefined
        try { task = parseDailyCheckin(payload) } catch { throw unconfirmed() }
        if (task?.rewardFailed) throw rewardFailed()
        return task
      }
      // The page normally loads the detail on entry and refreshes it after a claim.
      const started = Date.now()
      for (;;) {
        check()
        const current = [...requests.values()].filter(entry => entry.order > after)
        const status = current.findLast(entry => entry.kind === 'status')
        if (status?.payload) {
          const code = status.payload.code ?? status.payload.error_code ?? 0
          assertBusiness({ code }, status.httpStatus ?? 0, phase)
          if (record(status.payload.data)?.hit_v3 === false) return undefined
        }
        const detail = current.findLast(entry => entry.kind === 'activity')
        if (detail?.payload) {
          const task = parse(detail.payload, detail.httpStatus)
          if (phase === 'activity' || task?.checkedInToday) return task
          break
        }
        const pending = detail ?? status
        if (pending?.failed && pending.httpStatus && pending.httpStatus !== 200) assertBusiness({}, pending.httpStatus, phase)
        const inFlight = pending && !pending.payload && !pending.failed
        if (Date.now() - started >= (inFlight ? REQUEST_TIMEOUT_MS : PAGE_REQUEST_GRACE_MS)) break
        await delay(POLL_MS, undefined, { signal })
      }
      const result = await evaluate(activityProgram(campaignUrl), AWAITED_PAGE_EVALUATION_TIMEOUT_MS)
      if (result.wrongOrigin) throw pageChanged()
      return parse(parseBody(result.body) ?? {}, number(result.httpStatus))
    }
    let initial = await readActivity()
    let recovered = false
    let buttonDeadline = Date.now() + BUTTON_READY_TIMEOUT_MS
    for (;;) {
      check()
      if (!initial) return { status: 'unavailable', message: UNAVAILABLE }
      const points = initial.reward !== undefined ? { reward: initial.reward } : {}
      if (initial.checkedInToday || readOnly) {
        verifiedResult = initial.checkedInToday ? { status: 'already', ...points } : { status: 'pending', message: '今日尚未签到。', ...points }
        return verifiedResult
      }
      const candidate = await evaluate(buttonExpression(false))
      if (candidate.wrongOrigin) {
        if (recovered) throw pageChanged()
        recovered = true
        const previousOrder = sequence
        const navigation = await call('Page.navigate', { url: PAGE_URL })
        if (navigation.errorText || !await waitForPage() || !await identity()) throw pageChanged()
        initial = await readActivity(previousOrder)
        buttonDeadline = Date.now() + BUTTON_READY_TIMEOUT_MS
        continue
      }
      if (candidate.count === 1) break
      if (candidate.count !== 0) throw fail('CHECKIN_BUTTON_UNCONFIRMED', '无法唯一确认豆包官方签到按钮。' + CHECKIN_UNAVAILABLE, 409)
      if (Date.now() >= buttonDeadline) throw fail('CHECKIN_BUTTON_MISSING', CHECKIN_UNAVAILABLE, 409)
      await delay(POLL_MS, undefined, { signal })
    }
    if (!await identity()) throw pageChanged()
    const { count, x, y } = await evaluate(buttonExpression(true))
    if (count !== 1 || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw fail('CHECKIN_BUTTON_UNCONFIRMED', '无法确认官方签到按钮的位置。' + CHECKIN_UNAVAILABLE, 409)
    }
    check()
    armed = true
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    check()
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
    check()
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
    const deadline = Date.now() + REQUEST_TIMEOUT_MS
    let claim: RequestRecord | undefined
    for (;;) {
      check()
      claim = claimNetworkId ? requests.get(claimNetworkId) : undefined
      if (claim?.payload) break
      if (claim?.failed) {
        if (claim.httpStatus && claim.httpStatus !== 200) assertBusiness({}, claim.httpStatus, 'claim')
        throw unconfirmed()
      }
      if (Date.now() >= deadline) {
        if (claimNetworkId) throw unconfirmed()
        throw fail('CHECKIN_REQUEST_MISSING', '点击后官网未发起签到。' + CHECKIN_UNAVAILABLE, 409)
      }
      await delay(POLL_MS, undefined, { signal })
    }
    assertBusiness(claim.payload, claim.httpStatus ?? 0, 'claim')
    const data = record(claim.payload.data)
    const status = number(data?.reward_status)
    if (status === 4) throw rewardFailed()
    if (status !== 3 || data?.checked_in !== true) throw unconfirmed()
    const confirmed = await readActivity(claim.responseOrder ?? sequence)
    if (!confirmed?.checkedInToday || !await identity()) throw unconfirmed()
    const reward = checkinAmount(data.reward_amount) ?? confirmed.reward ?? initial.reward
    verifiedResult = { status: data.idempotent === true ? 'already' : 'success', ...(reward !== undefined ? { reward } : {}) }
    return verifiedResult
  } catch (error) {
    if (options.signal?.aborted) {
      // A forwarded request may still complete upstream after its browser closes.
      if (claimNetworkId && !verifiedResult) throw unconfirmed()
      throw fail('ABORTED', '签到已取消；若已点击签到，请先在豆包官方页面确认结果。', 499)
    }
    if (controller.signal.aborted) { if (claimNetworkId) throw unconfirmed(); throw fail('TIMEOUT', '等待豆包签到页面超时，请检查网络后再试。', 504) }
    if (error instanceof AuthError) throw error
    throw fail('BROWSER_PROTOCOL', '独立浏览器签到未完成，请在豆包官方页面检查。')
  } finally {
    finished = true; armed = false; clearTimeout(timer)
    if (runtime) {
      runtime.cdp.onEvent = undefined
      try { await runtime.close() }
      catch {
        if (options.signal?.aborted && claimNetworkId && !verifiedResult) throw fail('CHECKIN_UNCONFIRMED', '签到已取消且独立浏览器临时目录清理失败；尚未确认签到及奖励结果，请在豆包官方页面检查，勿重复提交。')
        if (!verifiedResult) throw fail('BROWSER_CLEANUP_FAILED', '后台签到浏览器已退出，但临时目录清理失败；请在官方页面核对签到状态。')
        verifiedResult.message = '签到结果已确认，但独立签到浏览器临时目录清理失败；请检查本机目录后再操作。'
      }
    }
  }
}
