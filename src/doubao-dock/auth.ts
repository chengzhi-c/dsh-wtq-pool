/** Official-page sign-in and session verification. This module never reads an existing browser/app profile. */
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseUserId } from './identity.js'
import { InputError } from './validation.js'
import type { DoubaoSessionSecret, SessionIdentity } from './types.js'

export const DOUBAO_LOGIN_URL = 'https://www.doubao.com/chat/'
export const DOUBAO_ACCOUNT_URL = 'https://www.doubao.com/passport/account/info/v2/?aid=497858&device_platform=web'
export type LoginState = 'idle' | 'starting' | 'waiting' | 'success' | 'cancelled' | 'error'
export interface LoginStatus { state: LoginState; message: string; startedAt?: string; expiresAt?: string; accountName?: string }
export type DoubaoIdentity = SessionIdentity
export class AuthError extends Error {
  constructor(message: string, readonly code: string, readonly status = 400) { super(message); this.name = 'AuthError' }
}
interface BrowserSnapshot { cookie: string; userAgent: string; referer?: string; secChUa?: string; query?: Record<string, string>; capturedAt: string }
export interface LoginBrowser {
  snapshot(signal: AbortSignal): Promise<BrowserSnapshot | undefined>
  focus?(): Promise<void>
  /** Verify using the owned official page, so its SDK supplies request signatures. */
  verifySession(signal: AbortSignal): Promise<DoubaoIdentity>
  request?(url: string, init: RequestInit, signal: AbortSignal): Promise<BrowserRequestResult>
  close(): Promise<void>
  progress?(): string
}
export interface BrowserRequestResult { response: Response; cookie: string }
export interface LoginBrowserLaunchOptions {
  directory: string
  signal: AbortSignal
  /** Restored only into the temporary profile created by this launch. */
  initialSession?: DoubaoSessionSecret
  headless?: boolean
}
export interface BrowserLoginOptions {
  directory: string
  onSession: (secret: DoubaoSessionSecret, identity: DoubaoIdentity, signal: AbortSignal) => Promise<void>
  timeoutMs?: number
  pollIntervalMs?: number
  launch?: (options: LoginBrowserLaunchOptions) => Promise<LoginBrowser>
}
const ACTIVE = new Set<LoginState>(['starting', 'waiting'])
const RETRYABLE_VERIFICATION = new Set(['SESSION_EXPIRED', 'RISK_CONTROL', 'NETWORK', 'TIMEOUT', 'BROWSER_TIMEOUT', 'BROWSER_NAVIGATION_FAILED', 'RATE_LIMITED', 'UPSTREAM_ERROR', 'INVALID_RESPONSE'])
const RETRYABLE_SNAPSHOT = new Set(['BROWSER_TIMEOUT', 'BROWSER_PROTOCOL', 'BROWSER_NAVIGATION_FAILED'])
const IDENTITY_REQUEST_TIMEOUT_MS = 10_000
const MAX_IDENTITY_RESPONSE_BYTES = 1_048_576
const MAX_BROWSER_RESPONSE_BYTES = 8_388_608
const PROFILE_CLEANUP_ERROR = '临时登录浏览器数据未能清理。请关闭 DSH 后删除插件数据目录中的 login-browser-* 文件夹。'
const PASSPORT_AID = '497858'
const PASSPORT_QUERY = { aid: PASSPORT_AID, device_platform: 'web', web_platform: 'browser', samantha_web: '1' }

const VOLATILE_QUERY = new Set(['mstoken', 'ms_token', 'a_bogus', 'x-bogus', '_signature', 'web_tab_id', 'local_conversation_id', 'conversation_id', 'request_id'])

/** Only stable identity fields survive; signatures, tokens and arbitrary query values do not. */
export function sanitizeIdentityQuery(value: Record<string, unknown> | URLSearchParams): Record<string, string> {
  const entries = value instanceof URLSearchParams ? [...value.entries()] : Object.entries(value)
  const query = Object.fromEntries(entries.filter(([key, v]) => /^[a-zA-Z0-9_-]{1,80}$/.test(key) && !VOLATILE_QUERY.has(key.toLowerCase()) && !/(?:token|secret|password|cookie|authorization|api[_-]?key|sessionid)/i.test(key) && typeof v === 'string' && v.trim().length > 0 && v.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(v)).map(([key, v]) => [key, (v as string).trim()])) as Record<string, string>
  const required = Object.entries(query).filter(([key]) => key === 'aid' || key === 'device_id')
  const optional = Object.entries(query).filter(([key]) => key !== 'aid' && key !== 'device_id')
  return Object.fromEntries([...required, ...optional].slice(0, 80))
}

export function parseCookieHeader(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 32_768 || /[\r\n\u0000-\u001f\u007f]/.test(raw)) throw new AuthError('登录会话格式无效或超过 32 KiB，请重新登录豆包。', 'INVALID_COOKIE')
  const source = raw.trim().replace(/^cookie\s*:\s*/i, '')
  const pairs = new Map<string, string>()
  for (const part of source.split(';')) {
    if (!part.trim()) continue
    const at = part.indexOf('=')
    const name = part.slice(0, at).trim(), value = part.slice(at + 1).trim()
    if (at <= 0 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || ((name === 'sessionid' || name === 'sessionid_ss') && !value) || /[;\s]/.test(value)) throw new AuthError('登录会话格式无效，请重新登录豆包。', 'INVALID_COOKIE')
    pairs.set(name, value)
  }
  if (!pairs.has('sessionid') && !pairs.has('sessionid_ss')) throw new AuthError('登录会话缺少会话 Cookie，请重新登录豆包。', 'INVALID_COOKIE')
  return [...pairs].map(([name, value]) => `${name}=${value}`).join('; ')
}

function sessionSecret(raw: BrowserSnapshot): DoubaoSessionSecret {
  const cookie = parseCookieHeader(raw.cookie)
  if (typeof raw.userAgent !== 'string' || !raw.userAgent.trim() || raw.userAgent.length > 1024 || /[\r\n\u0000]/.test(raw.userAgent)) throw new AuthError('登录浏览器的 User-Agent 无效，请重新登录豆包。', 'INVALID_IDENTITY')
  let referer = DOUBAO_LOGIN_URL
  if (raw.referer) {
    try { const url = new URL(raw.referer); if (url.origin !== 'https://www.doubao.com' || url.username || url.password) throw new Error(); url.hash = ''; referer = url.href }
    catch { throw new AuthError('Referer 必须是 https://www.doubao.com 下的页面地址。', 'INVALID_IDENTITY') }
  }
  const query = sanitizeIdentityQuery(raw.query ?? {})
  if (!query.aid || !query.device_id) throw new AuthError('登录会话缺少 aid 或 device_id，请重新登录豆包。', 'IDENTITY_REQUIRED')
  const secChUa = typeof raw.secChUa === 'string' && raw.secChUa.length <= 1024 && !/[\r\n\u0000]/.test(raw.secChUa) ? raw.secChUa : undefined
  return { cookie, userAgent: raw.userAgent.trim(), referer, ...(secChUa ? { secChUa } : {}), ...(Object.keys(query).length ? { query } : {}), capturedAt: new Date().toISOString() }
}

function loginCookies(cookie: string): string {
  return parseCookieHeader(cookie).split(';')
    .map(pair => pair.trim())
    .filter(pair => /^(?:sessionid(?:_ss)?|sid_guard|sid_tt|uid_tt(?:_ss)?)=/.test(pair))
    .sort().join(';')
}

async function abortableIdentity<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    operation.then(value => { signal.removeEventListener('abort', abort); resolve(value) }, error => { signal.removeEventListener('abort', abort); reject(error) })
    if (signal.aborted) abort()
  })
}

/** Only bounded identity fields cross CDP; no response text or private error details leave the page. */
export function loginIdentityPageProgram(): string {
  return `(async()=>{
    if(location.origin!=='https://www.doubao.com')return {wrongOrigin:true};
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),${IDENTITY_REQUEST_TIMEOUT_MS});
    let reader;
    try{
      const response=await fetch(${JSON.stringify(DOUBAO_ACCOUNT_URL)},{credentials:'include',redirect:'error',signal:controller.signal});
      if(!response.body)return {httpStatus:response.status};
      reader=response.body.getReader();const decoder=new TextDecoder(),parts=[];let size=0;
      for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>${MAX_IDENTITY_RESPONSE_BYTES})return {invalid:true,httpStatus:response.status};parts.push(decoder.decode(value,{stream:true}))}
      parts.push(decoder.decode());let payload;try{payload=JSON.parse(parts.join(''))}catch{return {invalid:true,httpStatus:response.status}}
      const data=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload.data:undefined;
      const safeId=value=>typeof value==='string'?value.slice(0,201):typeof value==='number'&&Number.isSafeInteger(value)?value:undefined;
      const code=Number(payload?.code??payload?.error_code??0),accountCode=Number(data?.error_code??0);
      return {httpStatus:response.status,code:Number.isSafeInteger(code)?code:-1,accountCode:Number.isSafeInteger(accountCode)?accountCode:-1,
        nickname:(()=>{const name=typeof data?.name==='string'&&data.name.trim()?data.name:typeof data?.nickname==='string'?data.nickname:'';return name?name.slice(0,100):undefined})(),userId:safeId(data?.user_id_str??data?.user_id??data?.uid),
        avatarUrl:typeof (data?.avatar_url??data?.avatar)==='string'?(data.avatar_url??data.avatar).slice(0,2048):undefined};
    }catch{return controller.signal.aborted?{timedOut:true}:{networkError:true}}
    finally{clearTimeout(timer);if(reader){void reader.cancel().catch(()=>{});reader.releaseLock()}}
  })()`
}

function loginWorkQueryPageProgram(): string {
  return `(async()=>{
    if(location.origin!=='https://www.doubao.com')return {wrongOrigin:true};
    const url=new URL('/alice/user/launch',location.origin);
    url.search=new URLSearchParams(${JSON.stringify(PASSPORT_QUERY)}).toString();
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),${IDENTITY_REQUEST_TIMEOUT_MS});
    try{
      const response=await fetch(url,{credentials:'include',redirect:'error',signal:controller.signal});
      if(!response.ok)return {httpStatus:response.status};
      const payload=await response.json();
      const data=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload.data:undefined;
      const config=data&&typeof data==='object'&&!Array.isArray(data)?data.config:undefined;
      const webId=config&&typeof config==='object'?config.web_id??config.device_id:data?.web_id??payload?.web_id;
      return {webId:typeof webId==='string'||typeof webId==='number'?String(webId):undefined};
    }catch{return controller.signal.aborted?{timedOut:true}:{networkError:true}}
    finally{clearTimeout(timer)}
  })()`
}

function pageIdentity(value: unknown): DoubaoIdentity {
  const result = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  if (result?.wrongOrigin) throw new AuthError('账号核验页面已离开豆包官方来源，已停止请求。', 'BROWSER_PAGE_CHANGED', 409)
  if (result?.timedOut) throw new AuthError('账号页面核验超时，请检查网络后重试。', 'TIMEOUT', 504)
  if (result?.networkError) throw new AuthError('账号页面核验连接失败，请检查网络后重试。', 'NETWORK', 502)
  const httpStatus = result?.httpStatus, code = result?.code
  if (code === 710022004 || result?.accountCode === 710022004) throw new AuthError('豆包未接受账号页面的安全校验，请在官方页面核对状态；出现验证时手动完成。', 'RISK_CONTROL', 429)
  if (httpStatus === 401 || httpStatus === 403 || code === 710012001 || (typeof result?.accountCode === 'number' && result.accountCode !== 0)) throw new AuthError('豆包登录未完成或已失效，请在浏览器中重新登录。', 'SESSION_EXPIRED', 401)
  if (httpStatus === 429) throw new AuthError('豆包暂时限制了账号页面核验，请稍后重试。', 'RATE_LIMITED', 429)
  if (typeof httpStatus === 'number' && httpStatus >= 500) throw new AuthError('豆包账号服务暂时不可用，请稍后重试。', 'UPSTREAM_ERROR', 502)
  if (!result || result.invalid || httpStatus !== 200 || (code !== 0 && code !== 200)) throw new AuthError('官方页面未返回有效账号信息，请重新登录。', 'INVALID_RESPONSE', 502)
  const userId = parseUserId(result.userId)
  if (!userId) throw new AuthError('官方页面尚未确认稳定账号身份，请重新登录。', 'IDENTITY_UNCONFIRMED', 409)
  const nickname = typeof result.nickname === 'string' && result.nickname.trim() ? result.nickname.trim().slice(0, 100) : '豆包工作账号'
  const avatar = result.avatarUrl
  return { userId, nickname, ...(typeof avatar === 'string' && /^https:\/\//.test(avatar) ? { avatarUrl: avatar.slice(0, 2048) } : {}) }
}

function browserRequestProgram(url: string, method: string, headers: Record<string, string>, body: string | undefined, referrer: string): string {
  return `(async()=>{
    if(location.origin!=='https://www.doubao.com')return {wrongOrigin:true};
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),300000);let reader;
    try{
      const response=await fetch(${JSON.stringify(url)},{method:${JSON.stringify(method)},headers:${JSON.stringify(headers)},${body === undefined ? '' : `body:${JSON.stringify(body)},`}credentials:'include',redirect:'error',referrer:${JSON.stringify(referrer)},signal:controller.signal});
      if(!response.body)return {status:response.status,contentType:response.headers.get('content-type')||'',msToken:response.headers.get('x-ms-token')||'',body:''};
      reader = response.body.getReader();
      const decoder = new TextDecoder(), parts = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > ${MAX_BROWSER_RESPONSE_BYTES}) return { tooLarge: true };
        parts.push(decoder.decode(value, { stream: true }));
      }
      parts.push(decoder.decode());return {status:response.status,contentType:response.headers.get('content-type')||'',msToken:response.headers.get('x-ms-token')||'',body:parts.join('')};
    }catch{return controller.signal.aborted?{timedOut:true}:{networkError:true}}
    finally{clearTimeout(timer);if(reader){void reader.cancel().catch(()=>{});reader.releaseLock()}}
  })()`
}

function browserRequestHeaders(init: RequestInit): Record<string, string> {
  const headers = new Headers(init.headers)
  const omitted = /^(?:cookie|user-agent|referer|origin|host|connection|content-length|accept-encoding|sec-.+)$/i
  return Object.fromEntries([...headers].filter(([name]) => !omitted.test(name)))
}

async function waitForOfficialPage(cdp: CdpConnection, sessionId: string, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + 10_000
  for (;;) {
    signal.throwIfAborted()
    const state = await abortableIdentity(cdp.call('Runtime.evaluate', {
      expression: `({ready:document.readyState==='complete'&&location.origin==='https://www.doubao.com',wrongOrigin:location.href!=='about:blank'&&location.origin!=='https://www.doubao.com'})`, returnByValue: true,
    }, sessionId), signal)
    const page = (state.result as { value?: { ready?: unknown; wrongOrigin?: unknown } } | undefined)?.value
    if (page?.wrongOrigin) throw new AuthError('官方页面已离开豆包来源，已停止本次请求。', 'BROWSER_PAGE_CHANGED', 409)
    if (page?.ready === true) return
    if (Date.now() >= deadline) throw new AuthError('豆包官方页面未能就绪，请稍后重试。', 'BROWSER_NAVIGATION_FAILED', 502)
    await delay(100, undefined, { signal })
  }
}

/** Run one refused HTTPS request through a short-lived, plugin-owned official page. */
export async function requestInBrowser(session: DoubaoSessionSecret, directory: string, url: string, init: RequestInit, signal: AbortSignal): Promise<BrowserRequestResult> {
  const target = new URL(url)
  if (target.origin !== 'https://www.doubao.com' || target.username || target.password || target.port) throw new AuthError('豆包请求目标无效，已停止本次网页重试。', 'BROWSER_REQUEST_TARGET', 400)
  const headers = browserRequestHeaders(init)
  const referrerHeader = new Headers(init.headers).get('referer')
  const referrer = referrerHeader && new URL(referrerHeader).origin === target.origin ? referrerHeader : DOUBAO_LOGIN_URL
  const body = typeof init.body === 'string' ? init.body : undefined
  if (init.body !== undefined && body === undefined) throw new AuthError('豆包网页重试不支持此请求格式。', 'BROWSER_REQUEST_BODY', 400)
  const browser = await launchLoginBrowser({ directory, signal, initialSession: session, headless: true })
  try {
    if (!browser.request) throw new AuthError('独立浏览器不支持网页请求重试。', 'BROWSER_REQUEST_UNAVAILABLE', 409)
    return await browser.request(target.toString(), { ...init, headers: { ...headers, ...(referrer ? { referer: referrer } : {}) } }, signal)
  } finally { await browser.close() }
}

/** Start is user-triggered; public state contains no credential or browser-debug address. */
export class BrowserLoginManager {
  private current: LoginStatus = { state: 'idle', message: '尚未开始登录' }
  private controller?: AbortController
  private browser?: LoginBrowser
  private task?: Promise<void>
  private readonly timeoutMs: number
  private readonly pollMs: number
  constructor(private readonly options: BrowserLoginOptions) {
    this.timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 300_000, 600_000))
    this.pollMs = Math.max(10, options.pollIntervalMs ?? 1500)
  }
  status(): LoginStatus { return { ...this.current } }
  async start(): Promise<LoginStatus> {
    if (ACTIVE.has(this.current.state)) {
      await this.browser?.focus?.().catch(() => {})
      return this.status()
    }
    const controller = new AbortController()
    this.controller = controller
    const startedAt = new Date().toISOString()
    this.current = {
      state: 'starting', startedAt, expiresAt: new Date(Date.now() + this.timeoutMs).toISOString(),
      message: '正在打开豆包官方登录页…',
    }
    this.task = this.run(controller)
    return this.status()
  }
  async cancel(): Promise<LoginStatus> {
    const task = this.task
    this.controller?.abort()
    if (ACTIVE.has(this.current.state)) this.current = { state: 'cancelled', message: '已取消登录。' }
    await task
    return this.status()
  }
  private async run(controller: AbortController): Promise<void> {
    let browser: LoginBrowser | undefined
    const timed = AbortSignal.timeout(this.timeoutMs)
    const signal = AbortSignal.any([controller.signal, timed])
    try {
      browser = await (this.options.launch ?? launchLoginBrowser)({ directory: this.options.directory, signal })
      signal.throwIfAborted()
      this.browser = browser
      this.current = { ...this.current, state: 'waiting', message: '请在豆包官方登录页选择当前可用的登录方式。' }
      let lastAttemptedCookie: string | undefined
      let retryAt = 0, rateLimitedUntil = 0, verificationFailures = 0
      while (!signal.aborted) {
        let snapshot: BrowserSnapshot | undefined
        try {
          snapshot = await abortableIdentity(browser.snapshot(signal), signal)
        } catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof AuthError) || !RETRYABLE_SNAPSHOT.has(error.code)) throw error
          this.current = { ...this.current, state: 'waiting', message: '读取登录浏览器状态暂时超时，插件会自动重试，请保留登录窗口。' }
          await delay(this.pollMs, undefined, { signal })
          continue
        }
        signal.throwIfAborted()
        if (!snapshot) this.current = { ...this.current, state: 'waiting', message: browser.progress?.() ?? '请在豆包官方登录页完成登录。' }
        if (snapshot && Date.now() >= rateLimitedUntil && (snapshot.cookie !== lastAttemptedCookie || Date.now() >= retryAt)) {
          if (snapshot.cookie !== lastAttemptedCookie) verificationFailures = 0
          lastAttemptedCookie = snapshot.cookie
          let account: DoubaoIdentity
          let secret = sessionSecret(snapshot)
          this.current = { ...this.current, state: 'waiting', message: '已检测到会话，正在验证账号…' }
          try {
            account = await abortableIdentity(browser.verifySession(signal), signal)
            const confirmed = await abortableIdentity(browser.snapshot(signal), signal)
            // The account can change while the official page verifies the session.
            if (!confirmed || loginCookies(confirmed.cookie) !== loginCookies(secret.cookie)) continue
            secret = sessionSecret(confirmed)
          } catch (error) {
            signal.throwIfAborted()
            if (error instanceof AuthError && RETRYABLE_VERIFICATION.has(error.code)) {
              verificationFailures++
              const retryMs = error.code === 'RATE_LIMITED' ? 30_000 : Math.min(30_000, 5000 * 2 ** Math.min(verificationFailures - 1, 3))
              retryAt = Date.now() + retryMs
              if (error.code === 'RATE_LIMITED') rateLimitedUntil = retryAt
              this.current = { ...this.current, state: 'waiting', message: error.code === 'SESSION_EXPIRED'
                ? '登录尚未完成，请在浏览器中继续完成验证；插件会自动重新检查。'
                : error.code === 'RISK_CONTROL' ? '豆包要求完成页面安全验证，请在登录页完成后等待插件自动重试。'
                : error.code === 'RATE_LIMITED' ? '豆包暂时限制了验证请求，30 秒后自动重试，请保留登录窗口。'
                : '账号验证暂时失败，插件会自动重试，请保留登录窗口并检查网络。' }
              await delay(this.pollMs, undefined, { signal }); continue
            }
            throw error
          }
          signal.throwIfAborted()
          const verifiedBrowser = browser
          browser = undefined
          this.browser = undefined
          try { await verifiedBrowser.close() }
          catch { throw new AuthError(PROFILE_CLEANUP_ERROR, 'BROWSER_CLEANUP_FAILED', 500) }
          signal.throwIfAborted()
          try { await this.options.onSession(secret, account, signal) }
          catch (error) { throw new AuthError(this.saveFailureMessage(error), 'SAVE_FAILED', 500) }
          signal.throwIfAborted()
          this.current = { state: 'success', message: '豆包工作账号已添加。', accountName: account.nickname }
          return
        }
        await delay(this.pollMs, undefined, { signal })
      }
      signal.throwIfAborted()
    } catch (error) {
      if (this.controller !== controller) return
      const cleanupFailed = error instanceof AuthError && error.code === 'BROWSER_CLEANUP_FAILED'
      if (!controller.signal.aborted || cleanupFailed) {
        this.current = { state: 'error', message: timed.aborted && !cleanupFailed ? '等待登录超时，请重新发起登录。' : safeMessage(error) }
      }
    } finally {
      try { await browser?.close() }
      catch {
        if (this.controller === controller) this.current = { state: 'error', message: PROFILE_CLEANUP_ERROR }
      }
      if (this.controller === controller) {
        this.browser = undefined
        this.controller = undefined
        this.task = undefined
      }
    }
  }
  private saveFailureMessage(error: unknown): string {
    let reason = '本机配置暂时无法写入，请检查目录写入权限和磁盘空间'
    if (error instanceof InputError) {
      reason = error.message.startsWith('本机账号配置超过 4 MB 上限') ? '本机账号配置已超过容量上限，请减少账号或请求身份参数'
        : /^(?:请求身份参数|请求参数名称)/.test(error.message) ? '工作请求身份参数未通过本机校验，请更新插件后重试'
        : '会话数据未通过本机校验，请更新插件后重试'
    } else {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'EACCES' || code === 'EPERM') reason = '本机配置目录缺少写入权限，请检查目录权限'
      else if (code === 'ENOSPC') reason = '本机磁盘空间不足，请释放空间'
      else if (code === 'EROFS') reason = '本机配置目录位于只读磁盘，请改用可写目录'
    }
    return `豆包账号已验证，但尚未保存本机会话：${reason}。`
  }

}
function safeMessage(error: unknown): string { return error instanceof AuthError ? error.message : '登录过程未完成，请关闭登录窗口后重试。' }

export function browserCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const configured = env.DOUBAO_BROWSER_PATH?.trim().replace(/^"|"$/g, '')
  const explicit = configured && (platform === 'win32' ? win32.isAbsolute(configured) : isAbsolute(configured)) ? [configured] : []
  if (platform === 'darwin') {
    // Keep the existing Chrome, Edge and Chromium precedence before new fallbacks.
    const fallbackBundles = [
      ['Google Chrome Beta.app', 'Google Chrome Beta'],
      ['Google Chrome Canary.app', 'Google Chrome Canary'],
      ['Microsoft Edge Beta.app', 'Microsoft Edge Beta'],
      ['Arc.app', 'Arc'],
      ['Brave Browser.app', 'Brave Browser'],
    ] as const
    const preferred = macDefaultBrowser()
    return [
      ...explicit,
      ...(preferred ? [preferred] : []),
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      join(home, 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
      // Chromium is the same engine and speaks the same CDP surface this plugin
      // drives, so it is a valid fallback where Chrome and Edge are absent.
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      join(home, 'Applications/Chromium.app/Contents/MacOS/Chromium'),
      ...fallbackBundles.flatMap(([app, binary]) => [
        `/Applications/${app}/Contents/MacOS/${binary}`,
        join(home, 'Applications', app, 'Contents', 'MacOS', binary),
      ]),
    ]
  }
  if (platform === 'win32') {
    const windowsEnv = Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toLowerCase(), value]))
    const systemDrive = win32.parse(windowsEnv.systemroot ?? windowsEnv.windir ?? home).root
    const roots = [windowsEnv.localappdata ?? win32.join(home, 'AppData', 'Local'), windowsEnv.programfiles, windowsEnv['programfiles(x86)'], windowsEnv.programw6432, win32.join(systemDrive, 'Program Files'), win32.join(systemDrive, 'Program Files (x86)')].filter((value): value is string => Boolean(value))
    const installed = roots.flatMap(root => [
      win32.join(root, 'Google/Chrome/Application/chrome.exe'),
      win32.join(root, 'Microsoft/Edge/Application/msedge.exe'),
      win32.join(root, 'Chromium/Application/chrome.exe'),
      win32.join(root, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
    ])
    const preferred = windowsDefaultBrowser()
    const candidates = [...new Set([...explicit, ...(preferred ? [preferred] : []), ...installed])]
    if (candidates.some(existsSync)) return candidates
    return [...new Set([...candidates, ...['chrome.exe', 'msedge.exe', 'brave.exe'].flatMap(name => windowsAppPaths(name, windowsEnv))])]
  }
  // Linux: distro packages, then Snap and Flatpak exports. A Flatpak install
  // has no /usr/bin entry at all, so a bare system-path scan reported
  // 「未找到 Chrome 或 Edge」 on a machine that plainly had one.
  const preferred = linuxDefaultBrowser(env, home)
  return [...new Set([...explicit, ...(preferred ? [preferred] : []),
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome-beta', '/usr/bin/google-chrome-unstable',
    '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/microsoft-edge-beta', '/usr/bin/microsoft-edge-dev', '/usr/bin/msedge',
    '/usr/bin/brave-browser', '/usr/bin/brave-browser-stable', '/usr/bin/opera', '/usr/bin/vivaldi',
    '/var/lib/flatpak/app/com.google.Chrome/current/active/export/bin/com.google.Chrome',
    '/var/lib/flatpak/app/com.microsoft.Edge/current/active/export/bin/com.microsoft.Edge',
    '/var/lib/flatpak/app/org.chromium.Chromium/current/active/export/bin/org.chromium.Chromium',
    '/snap/bin/chromium', '/snap/bin/google-chrome',
  ])]
}

function macDefaultBrowser(): string | undefined {
  try {
    const script = 'ObjC.import("AppKit"); var url=$.NSURL.URLWithString("https://www.doubao.com"); var app=$.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL(url); ObjC.unwrap(app.path)'
    const application = execFileSync('osascript', ['-l', 'JavaScript', '-e', script], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (!application.endsWith('.app')) return undefined
    const executable = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', join(application, 'Contents/Info.plist')], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (!/^(?:Google Chrome|Microsoft Edge|Chromium|Brave Browser|Vivaldi|Opera|Arc)$/i.test(executable)) return undefined
    const path = join(application, 'Contents/MacOS', executable)
    return existsSync(path) ? path : undefined
  } catch { return undefined }
}

function linuxDefaultBrowser(env: NodeJS.ProcessEnv, home: string): string | undefined {
  try {
    const desktopId = execFileSync('xdg-settings', ['get', 'default-web-browser'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (!/^[a-z0-9_.-]+\.desktop$/i.test(desktopId)) return undefined
    const dataRoots = [env.XDG_DATA_HOME ?? join(home, '.local/share'), ...(env.XDG_DATA_DIRS ?? '/usr/local/share:/usr/share').split(delimiter)]
    const desktopFile = dataRoots.map(root => join(root, 'applications', desktopId)).find(existsSync)
    if (!desktopFile) return undefined
    const contents = readFileSync(desktopFile, 'utf8')
    const command = contents.match(/^Exec=(?:"((?:\\.|[^"])*)"|(\S+))/m)
    const executable = (command?.[1] ?? command?.[2] ?? '').replace(/\\([\\"])/g, '$1')
    if (!/^(?:chrome|google-chrome(?:-stable)?|chromium(?:-browser)?|microsoft-edge(?:-stable)?|msedge|brave-browser|vivaldi|opera|arc)$/i.test(basename(executable))) return undefined
    const candidates = isAbsolute(executable) ? [executable] : (env.PATH ?? '').split(delimiter).map(root => join(root, executable))
    return candidates.find(existsSync)
  } catch { return undefined }
}

function windowsBrowserCommand(key: string, allowed: RegExp): string | undefined {
  try {
    const command = execFileSync('reg.exe', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const executable = command.match(/REG_(?:EXPAND_)?SZ\s+"([^"]+\.exe)"/i)?.[1]
    return executable && win32.isAbsolute(executable) && allowed.test(executable) && existsSync(executable) ? executable : undefined
  } catch { return undefined }
}

function windowsDefaultBrowser(): string | undefined {
  try {
    const choice = execFileSync('reg.exe', ['query', String.raw`HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice`, '/v', 'ProgId'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const progId = choice.match(/ProgId\s+REG_SZ\s+([^\r\n]+)/i)?.[1]?.trim()
    if (!progId || !/^[a-z0-9_.-]+$/i.test(progId)) return undefined
    return windowsBrowserCommand(`HKCR\\${progId}\\shell\\open\\command`, /\\(?:chrome|msedge|chromium|brave)\.exe$/i)
  } catch { return undefined }
}

function windowsAppPaths(name: string, env: NodeJS.ProcessEnv): string[] {
  const keys = [
    `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`,
    `HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`,
    `HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`,
  ]
  return keys.flatMap(key => {
    try {
      const output = execFileSync('reg.exe', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      const value = output.match(/REG_(?:EXPAND_)?SZ\s+(.+)\s*$/im)?.[1]?.trim().replace(/^"|"$/g, '')
      return value ? [value.replace(/%([^%]+)%/g, (match, variable: string) => env[variable.toLowerCase()] ?? match)] : []
    } catch { return [] }
  })
}

interface CdpFrame { id?: number; result?: Record<string, unknown>; error?: unknown; method?: string; sessionId?: string; params?: Record<string, unknown> }
export class CdpConnection {
  private next = 0
  private pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  readonly socket: WebSocket
  onEvent?: (frame: CdpFrame) => void
  private constructor(url: string) {
    this.socket = new WebSocket(url)
    this.socket.addEventListener('message', event => {
      if (typeof event.data !== 'string') return
      let frame: CdpFrame
      try { frame = JSON.parse(event.data) as CdpFrame } catch { return }
      if (frame.id !== undefined) {
        const request = this.pending.get(frame.id)
        if (!request) return
        this.pending.delete(frame.id); clearTimeout(request.timer)
        if (frame.error) request.reject(new AuthError('无法读取独立登录浏览器的状态。', 'BROWSER_PROTOCOL', 502))
        else request.resolve(frame.result ?? {})
      } else { this.onEvent?.(frame) }
    })
    this.socket.addEventListener('close', () => this.rejectPending())
    this.socket.addEventListener('error', () => this.rejectPending())
  }
  static async connect(url: string, signal: AbortSignal): Promise<CdpConnection> {
    const connection = new CdpConnection(url)
    await new Promise<void>((resolve, reject) => {
      const abort = () => { cleanup(); connection.close(); reject(new AuthError('登录已取消。', 'ABORTED')) }
      const timer = setTimeout(() => { cleanup(); connection.close(); reject(new AuthError('独立登录浏览器连接超时。', 'BROWSER_TIMEOUT', 504)) }, 10_000)
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', abort) }
      connection.socket.addEventListener('open', () => { cleanup(); resolve() }, { once: true })
      connection.socket.addEventListener('error', () => { cleanup(); reject(new AuthError('无法连接独立登录浏览器。', 'BROWSER_PROTOCOL', 502)) }, { once: true })
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
    return connection
  }
  call(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 5000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = ++this.next
      const timer = setTimeout(() => { this.pending.delete(id); reject(new AuthError('读取登录浏览器超时。', 'BROWSER_TIMEOUT', 504)) }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try { this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })) }
      catch { this.pending.delete(id); clearTimeout(timer); reject(new AuthError('登录浏览器已经关闭。', 'BROWSER_CLOSED')) }
    })
  }
  close(): void { this.rejectPending(); try { this.socket.close() } catch { /* socket already closed */ } }
  private rejectPending(): void {
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new AuthError('独立登录浏览器已经关闭。', 'BROWSER_CLOSED')) }
    this.pending.clear()
  }
}

/** Native launcher is called only by an explicit login action, never at module load. */
export async function launchLoginBrowser(options: LoginBrowserLaunchOptions): Promise<LoginBrowser> {
  const restoredCookie = options.initialSession ? parseCookieHeader(options.initialSession.cookie) : undefined
  const executable = browserCandidates().find(path => existsSync(path))
  if (!executable) throw new AuthError('未找到可用的 Chromium 浏览器。请安装 Chrome、Edge 或 Brave，或通过 DOUBAO_BROWSER_PATH 指定浏览器。', 'BROWSER_NOT_FOUND')
  options.signal.throwIfAborted()
  mkdirSync(options.directory, { recursive: true, mode: 0o700 })
  const profile = mkdtempSync(join(options.directory, 'login-browser-'))
  const child = spawn(executable, [...(options.headless ? ['--headless=new', '--window-size=1280,900'] : []), '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--new-window', 'about:blank'], { stdio: 'ignore', windowsHide: options.headless === true, detached: false, shell: false })
  // On Windows, Edge/Chrome can hand off to a new process and let the launcher exit
  // with code 0 while the browser owning --user-data-dir is still starting. A launcher
  // exit alone therefore does not mean the browser failed there; other platforms have
  // no hand-off, so an exit still fails startup immediately.
  let spawnFailed = false
  let exited = false
  child.once('exit', () => { exited = true })
  child.once('error', () => { spawnFailed = true })
  let cdp: CdpConnection | undefined
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => closing ??= (async () => {
    await cdp?.call('Browser.close').catch(() => {})
    cdp?.close()
    await terminateBrowser(child)
    await terminateProfileBrowser(profile)
    let removed = false
    for (let attempt = 0; attempt < 10; attempt++) {
      try { rmSync(profile, { recursive: true, force: true }); removed = true; break } catch { await delay(200) }
    }
    if (!removed) throw new AuthError(PROFILE_CLEANUP_ERROR, 'BROWSER_CLEANUP_FAILED', 500)
  })()
  const abort = () => { void close().catch(() => {}) }
  options.signal.addEventListener('abort', abort, { once: true })
  try {
    let wsUrl: string | undefined
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline && !spawnFailed && !(exited && process.platform !== 'win32')) {
      options.signal.throwIfAborted()
      try {
        const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/)
        if (/^[0-9]+$/.test(port ?? '') && Number(port) > 0 && Number(port) < 65536 && /^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(path ?? '')) { wsUrl = `ws://127.0.0.1:${port}${path}`; break }
      } catch { /* The newly launched browser has not written its own port yet. */ }
      await delay(100, undefined, { signal: options.signal })
    }
    if (!wsUrl) throw new AuthError('独立登录浏览器未能启动，请关闭登录窗口后重试。', 'BROWSER_START_FAILED')
    cdp = await CdpConnection.connect(wsUrl, options.signal)
    const version = await cdp.call('Browser.getVersion')
    const userAgent = typeof version.userAgent === 'string' ? version.userAgent : ''
    let identity: Pick<BrowserSnapshot, 'userAgent' | 'referer' | 'secChUa' | 'query'> = { userAgent, referer: DOUBAO_LOGIN_URL }
    const sessions = new Set<string>()
    let identityPriority = 0
    let identityPending = false
    let workQueryRetryAt = 0
    let navigationNeedsAttention = false
    cdp.onEvent = frame => {
      if (frame.method !== 'Network.requestWillBeSent' || !frame.sessionId || !sessions.has(frame.sessionId)) return
      const request = frame.params?.request as { url?: unknown; headers?: Record<string, unknown> } | undefined
      if (!request || typeof request.url !== 'string') return
      let url: URL
      try { url = new URL(request.url) } catch { return }
      if (url.origin !== 'https://www.doubao.com' || !url.searchParams.has('aid')) return
      const priority = url.pathname === '/chat/completion' ? 3 : url.pathname.startsWith('/alice/') ? 2 : url.searchParams.has('device_id') ? 1 : 0
      if (priority === 0) return
      const query = sanitizeIdentityQuery(url.searchParams)
      const complete = Boolean(query.aid && query.device_id)
      if (identity.query?.aid && identity.query.device_id && (!complete || priority < identityPriority)) return
      identityPriority = complete ? priority : 0
      const headers = Object.fromEntries(Object.entries(request.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
      const observedUa = headers['user-agent']
      const secChUa = headers['sec-ch-ua']
      const observedReferer = headers.referer
      let referer = DOUBAO_LOGIN_URL
      if (typeof observedReferer === 'string') { try { const parsed = new URL(observedReferer); if (parsed.origin === 'https://www.doubao.com' && !parsed.username && !parsed.password) { parsed.hash = ''; referer = parsed.href } } catch { /* Keep the fixed official page. */ } }
      identity = { userAgent: typeof observedUa === 'string' ? observedUa : userAgent, referer, query: { ...(identity.query ?? {}), ...query }, ...(typeof secChUa === 'string' ? { secChUa } : {}) }
      if (complete) navigationNeedsAttention = false
    }
    let loginTargetId: string | undefined
    let loginSessionId: string | undefined
    const attachPages = async () => {
      if (loginSessionId) return
      const result = await cdp!.call('Target.getTargets')
      options.signal.throwIfAborted()
      const targets = Array.isArray(result.targetInfos) ? result.targetInfos as Array<{ targetId?: unknown; type?: unknown; url?: unknown }> : []
      // Claim only the blank page created for this login. Other pages are never
      // attached or refreshed.
      const target = targets.find(target => target.type === 'page' && typeof target.targetId === 'string' && target.url === 'about:blank' && (!loginTargetId || target.targetId === loginTargetId))
      if (!target || typeof target.targetId !== 'string') return
      loginTargetId = target.targetId
      const attached = await cdp!.call('Target.attachToTarget', { targetId: loginTargetId, flatten: true })
      if (typeof attached.sessionId !== 'string') return
      sessions.add(attached.sessionId)
      await cdp!.call('Network.enable', {}, attached.sessionId)
      options.signal.throwIfAborted()
      loginSessionId = attached.sessionId
      if (restoredCookie) {
        await cdp!.call('Storage.setCookies', { cookies: restoredCookie.split(';').map(pair => {
          const at = pair.indexOf('=')
          const name = pair.slice(0, at).trim()
          return { name, value: pair.slice(at + 1).trim(), url: DOUBAO_LOGIN_URL, secure: true, httpOnly: !/(?:csrf|xsrf)/i.test(name) && /^(?:session|sid(?:_|$)|uid(?:_|$)|passport)/i.test(name) }
        }) })
        options.signal.throwIfAborted()
      }
      // Listen before the first real navigation so later requests can supply
      // the exact browser parameters when the work account is ready.
      try {
        const navigation = await cdp!.call('Page.navigate', { url: DOUBAO_LOGIN_URL }, loginSessionId)
        navigationNeedsAttention = typeof navigation.errorText === 'string' && Boolean(navigation.errorText)
      } catch (error) {
        // A slow navigation or net::ERR_ABORTED can recover in this same tab.
        // Retain its listener rather than discarding the user's login window.
        if (error instanceof AuthError && error.code === 'BROWSER_TIMEOUT') navigationNeedsAttention = true
        else throw error
      }
    }
    const readCookies = async (): Promise<Map<string, string>> => {
      const result = await cdp!.call('Storage.getCookies')
      const rows = Array.isArray(result.cookies) ? result.cookies as Array<{ name?: unknown; value?: unknown; domain?: unknown; expires?: unknown }> : []
      const cookies = new Map<string, string>()
      rows.sort((a, b) => String(b.domain).length - String(a.domain).length)
      for (const row of rows) {
        const domain = typeof row.domain === 'string' ? row.domain.replace(/^\./, '') : ''
        if (!(domain === 'doubao.com' || domain === 'www.doubao.com') || typeof row.name !== 'string' || typeof row.value !== 'string' || (typeof row.expires === 'number' && row.expires > 0 && row.expires * 1000 < Date.now())) continue
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(row.name) || /[;\s\u0000-\u001f\u007f]/.test(row.value)) continue
        if (!cookies.has(row.name)) cookies.set(row.name, row.value)
      }
      return cookies
    }
    return {
      async request(url, init, signal) {
        signal.throwIfAborted()
        if (cdp!.socket.readyState !== 1) throw new AuthError('登录浏览器已关闭，网页重试未完成。', 'BROWSER_CLOSED')
        await abortableIdentity(attachPages(), signal)
        if (!loginSessionId) throw new AuthError('无法定位本次独立官方页面，已停止网页重试。', 'BROWSER_PROTOCOL', 502)
        await waitForOfficialPage(cdp!, loginSessionId, signal)
        const target = new URL(url)
        if (target.origin !== 'https://www.doubao.com') throw new AuthError('豆包请求目标无效，已停止网页重试。', 'BROWSER_REQUEST_TARGET', 400)
        const headers = browserRequestHeaders(init)
        const referrer = new Headers(init.headers).get('referer') ?? DOUBAO_LOGIN_URL
        const body = typeof init.body === 'string' ? init.body : undefined
        const evaluated = await abortableIdentity(cdp!.call('Runtime.evaluate', {
          expression: browserRequestProgram(target.toString(), init.method ?? (body === undefined ? 'GET' : 'POST'), headers, body, referrer),
          awaitPromise: true, returnByValue: true,
        }, loginSessionId, 300_000), signal)
        signal.throwIfAborted()
        const result = (evaluated.result as { value?: unknown } | undefined)?.value as Record<string, unknown> | undefined
        if (evaluated.exceptionDetails) throw new AuthError('豆包官方网页未能完成本次请求。', 'BROWSER_REQUEST_FAILED', 502)
        if (result?.wrongOrigin) throw new AuthError('官方页面已离开豆包来源，已停止本次请求。', 'BROWSER_PAGE_CHANGED', 409)
        if (result?.timedOut) throw new AuthError('豆包官方网页请求超时。', 'BROWSER_TIMEOUT', 504)
        if (result?.tooLarge) throw new AuthError('豆包官方网页响应超过 8 MiB。', 'BROWSER_RESPONSE_TOO_LARGE', 502)
        if (result?.networkError || typeof result?.status !== 'number' || typeof result.body !== 'string') throw new AuthError('豆包官方网页连接失败。', 'BROWSER_REQUEST_FAILED', 502)
        const cookieResult = await cdp!.call('Storage.getCookies')
        const cookieRows = Array.isArray(cookieResult.cookies) ? cookieResult.cookies as Array<{ name?: unknown; value?: unknown; domain?: unknown; expires?: unknown }> : []
        const cookies = new Map<string, string>()
        for (const row of cookieRows) {
          const domain = typeof row.domain === 'string' ? row.domain.replace(/^\./, '') : ''
          if ((domain === 'doubao.com' || domain === 'www.doubao.com') && typeof row.name === 'string' && typeof row.value === 'string' && !(typeof row.expires === 'number' && row.expires > 0 && row.expires * 1000 < Date.now()) && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(row.name) && !/[;\s\u0000-\u001f\u007f]/.test(row.value)) cookies.set(row.name, row.value)
        }
        const responseHeaders = new Headers()
        if (typeof result.contentType === 'string' && result.contentType) responseHeaders.set('content-type', result.contentType)
        if (typeof result.msToken === 'string' && result.msToken && !/[\r\n;]/.test(result.msToken)) responseHeaders.set('x-ms-token', result.msToken)
        const status = Math.trunc(result.status as number)
        const response = new Response([204, 205, 304].includes(status) ? null : result.body, { status, headers: responseHeaders })
        return { response, cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') }
      },
      async verifySession(signal) {
        signal.throwIfAborted()
        if (cdp!.socket.readyState !== 1) throw new AuthError('登录浏览器已关闭，账号核验未完成。', 'BROWSER_CLOSED')
        await abortableIdentity(attachPages(), signal)
        if (!loginSessionId) throw new AuthError('无法定位本次独立登录页面，已停止核验。', 'BROWSER_PROTOCOL', 502)
        const pageDeadline = Date.now() + 10_000
        for (;;) {
          signal.throwIfAborted()
          let ready = false
          try {
            const state = await abortableIdentity(cdp!.call('Runtime.evaluate', {
              expression: `({ready:document.readyState==='complete'&&location.origin==='https://www.doubao.com',wrongOrigin:location.href!=='about:blank'&&location.origin!=='https://www.doubao.com'})`, returnByValue: true,
            }, loginSessionId), signal)
            const page = (state.result as { value?: { ready?: unknown; wrongOrigin?: unknown } } | undefined)?.value
            if (page?.wrongOrigin) throw new AuthError('账号核验页面已离开豆包官方来源，已停止请求。', 'BROWSER_PAGE_CHANGED', 409)
            ready = page?.ready === true
          } catch (error) {
            signal.throwIfAborted()
            if (!(error instanceof AuthError) || !['BROWSER_PROTOCOL', 'BROWSER_TIMEOUT'].includes(error.code) || Date.now() >= pageDeadline) throw error
          }
          if (ready) break
          if (Date.now() >= pageDeadline) throw new AuthError('豆包官方页面尚未就绪，请在登录窗口检查网络后重试。', 'BROWSER_NAVIGATION_FAILED', 502)
          await delay(100, undefined, { signal })
        }
        // Let the page enforce its network deadline, with time to return its result over CDP.
        const evaluated = await abortableIdentity(cdp!.call('Runtime.evaluate', { expression: loginIdentityPageProgram(), awaitPromise: true, returnByValue: true }, loginSessionId, IDENTITY_REQUEST_TIMEOUT_MS + 1000), signal)
        signal.throwIfAborted()
        if (evaluated.exceptionDetails) throw new AuthError('官方页面账号核验未完成，请重新登录。', 'BROWSER_PROTOCOL', 502)
        return pageIdentity((evaluated.result as { value?: unknown } | undefined)?.value)
      },
      async snapshot(signal) {
        signal.throwIfAborted()
        if (cdp!.socket.readyState !== 1) throw new AuthError('登录浏览器已关闭，登录未完成。', 'BROWSER_CLOSED')
        await attachPages()
        let cookies = await readCookies()
        if (!cookies.get('sessionid') && !cookies.get('sessionid_ss')) return undefined
        if (!identity.query?.aid || !identity.query.device_id) {
          identityPending = true
          if (Date.now() >= workQueryRetryAt) {
            workQueryRetryAt = Date.now() + 5000
            const launched = await cdp!.call('Runtime.evaluate', { expression: loginWorkQueryPageProgram(), awaitPromise: true, returnByValue: true }, loginSessionId, IDENTITY_REQUEST_TIMEOUT_MS + 1000)
            const launch = (launched.result as { value?: { webId?: unknown } } | undefined)?.value
            cookies = await readCookies()
            const deviceId = String(launch?.webId ?? cookies.get('web_id') ?? cookies.get('device_id') ?? '')
            if (/^[1-9]\d{5,24}$/.test(deviceId)) {
              const ttwid = cookies.get('ttwid')
              const fingerprint = cookies.get('s_v_web_id')
              identity.query = sanitizeIdentityQuery({ ...PASSPORT_QUERY, device_id: deviceId, web_id: deviceId, tea_uuid: cookies.get('tea_uuid') ?? deviceId, ...(ttwid ? { ttwid } : {}), ...(fingerprint ? { fp: fingerprint } : {}) })
            }
          }
          if (!identity.query?.aid || !identity.query.device_id) return undefined
        }
        identityPending = false
        return { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '), ...identity, capturedAt: new Date().toISOString() }
      },
      async close() { options.signal.removeEventListener('abort', abort); await close() },
      async focus() { if (loginSessionId) await cdp!.call('Page.bringToFront', {}, loginSessionId) },
      progress: () => navigationNeedsAttention ? '豆包登录页面暂时无法打开，请在当前窗口检查网络或刷新页面，无需重新添加账号。' : identityPending ? '已检测到登录会话，正在读取工作模式设备信息。' : '请在豆包官方登录页选择当前可用的登录方式。',
    }
  } catch (error) { options.signal.removeEventListener('abort', abort); await close(); throw error }
}
/**
 * Terminate browser processes that still use one call's unique profile directory.
 *
 * On Windows the spawned launcher can exit with code 0 after handing off to a new
 * browser process, so taskkill on the launcher pid cannot reach the actual browser.
 * The unique profile path matches only the browser started for this call.
 * @param {string} profile Absolute profile directory created for this call.
 */
export async function terminateProfileBrowser(profile: string): Promise<void> {
  if (process.platform !== 'win32' || typeof profile !== 'string') return
  // Only a profile directory created for one call is safe to match by command line.
  // A broad path would otherwise terminate unrelated Chromium processes.
  const leaf = profile.split(/[\\/]/).pop() ?? ''
  if (!/^(?:login|checkin)-browser-.{6,}$/.test(leaf)) return
  const escaped = profile.replace(/'/g, "''")
  // Match every process that owns this unique profile instead of a fixed browser
  // name list, so browsers selected through DOUBAO_BROWSER_PATH are cleaned up too.
  // The script travels base64-encoded: with -Command the profile path would be on
  // the PowerShell command line and the query would match PowerShell itself.
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf('${escaped}', [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  await new Promise<void>(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 8000 }, () => resolve())
  })
}
export async function terminateBrowser(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    await new Promise<void>(resolve => { execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve()) })
  } else {
    try { child.kill('SIGTERM') } catch { /* already closed */ }
    await Promise.race([new Promise<void>(resolve => { child.once('exit', () => resolve()) }), delay(1000)])
    if (child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL') } catch { /* already closed */ } }
  }
}
