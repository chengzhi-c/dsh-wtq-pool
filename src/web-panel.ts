/** Serve the shared panel through authenticated, same-origin loopback routes. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlockList, isIP } from 'node:net'
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'

import { MAX_CATALOG_MODELS, object } from './doubao-dock/validation.ts'
import { PANEL_BASE } from './panel-route.ts'
import { BodyTooLargeError, answerRequest, hostIsLoopback, isJsonContentType, originIsLoopback, readRequestBody, safeMessage, writeJson } from './loopback.ts'

export { PANEL_BASE }

const DOUBAO_SAVE_MODELS = 'xd.doubao.saveModels'

/** Only the panel and composer channels are exposed over HTTP. */
const CHANNELS = new Set([
  // Read-only: the panel's own state and the composer readout.
  'xd.state',
  'xd.composerPoints',
  // Acting on the pool.
  'xd.composerPrefer',
  'xd.composerRefresh',
  'xd.checkin',
  'xd.checkinAll',
  'xd.doctor',
  'xd.preferAccount',
  'xd.preferSourceAccount',
  'xd.rescan',
  'xd.fetchModels',
  'xd.resetCooldowns',
  'xd.runCheckinNow',
  'xd.saveModels',
  'xd.setAccountState',
  'xd.distribution',
  'xd.setAutoCheckin',
  'xd.setComposerPoints',
  'xd.setCreditReserve',
  'xd.setRegionEnabled',
  'xd.setSource',
  'xd.sourceCheckin',
  'xd.sourceDistribution',
  'xd.startLogin',
  'xd.pollLogin',
  'xd.startQoderLogin',
  'xd.pollQoderLogin',
  'xd.saveSourceAccounts',
  'xd.deleteSourceAccount',
  'xd.doubao.startLogin',
  'xd.doubao.pollLogin',
  'xd.doubao.cancelLogin',
  'xd.doubao.selectAccount',
  'xd.doubao.deleteAccount',
  'xd.doubao.refreshModels',
  'xd.doubao.refreshQuota',
  'xd.doubao.checkin',
  DOUBAO_SAVE_MODELS,
  // Growth centre status, account details and explicit reward actions.
  'xd.growthState',
  'xd.growthRun',
  'xd.growthDetails',
  'xd.growthAction',
  // The token keep-alive's switch and by-hand run.
  'xd.keepAlive',
])

const MAX_BODY_BYTES = 64 * 1024
// Each row repeats a 256-byte ID three times and can include a 120-character
// JSON-escaped alias and all overrides. Include the built-in image entry.
const MAX_DOUBAO_SAVE_BYTES = (MAX_CATALOG_MODELS + 1) * 2 * 1024

/** Replaces the page's meta policy to admit the nonce-bearing bridge and host iframe. */
const PANEL_CSP = [
  "default-src 'none'",
  "script-src 'self' 'nonce-__PANEL_NONCE__'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

export interface PanelRouteDeps {
  /** This package's root; the panel assets are read from its `renderer/`. */
  pluginRoot: string
  /** Forward one panel channel to the plugin core. */
  invoke(channel: string, payload: Record<string, unknown>): Promise<unknown>
  logger: { warn(...args: unknown[]): void }
  /** Register one disposer to run when the routes are released. */
  effect(callback: () => unknown): unknown
}

/** The web-server capability required by the supported host versions. */
export interface WebServerSeam {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => unknown
  }): () => void
}


const LOOPBACK = new BlockList()
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK.addAddress('::1', 'ipv6')
LOOPBACK.addSubnet('::ffff:127.0.0.0', 104, 'ipv6')

/** Whether the request's peer is this machine. */
function peerIsLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress
  if (address === undefined) return false
  const family = isIP(address)
  if (family === 4) return LOOPBACK.check(address, 'ipv4')
  if (family === 6) return LOOPBACK.check(address, 'ipv6')
  return false
}

/**
 * Whether the request's own headers say the page asking is this origin.
 *
 * A browser sends no `Origin` at all on a top-level GET into an iframe, so the
 * loopback Origin check alone cannot see a page on another site framing the
 * panel - `Sec-Fetch-Site` is the header that names the asker. A client that is
 * not a browser sends neither header and passes.
 */
function askerIsThisOrigin(req: IncomingMessage): boolean {
  if (!originIsLoopback(req.headers.origin)) return false
  const site = req.headers['sec-fetch-site']
  return typeof site !== 'string' || site === 'same-origin' || site === 'none'
}

/** Run admission checks inside the response socket's error handler. */
function guarded(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  handle: () => void | Promise<void>,
  log?: { warn(...args: unknown[]): void },
): Promise<void> {
  return answerPanel(res, () => {
    if (!peerIsLoopback(req)) return writeJson(res, 403, { error: 'peer-not-loopback' })
    if (!hostIsLoopback(req.headers.host)) return writeJson(res, 403, { error: 'host-not-loopback' })
    if (req.method !== method) return writeJson(res, 405, { error: 'method not allowed' })
    if (!askerIsThisOrigin(req)) return writeJson(res, 403, { error: 'origin-not-trusted' })
    return handle()
  }, log)
}

/**
 * Answer a panel route, writing a failure in the panel's own JSON shape.
 *
 * The socket sink, the failure log and the write guard all belong to
 * `answerRequest`; only the shape of the answer is the panel's.
 *
 * A body past the cap is the client's problem to fix, so it is answered as the
 * 413 it is rather than a 500 that reads as a bug in this plugin.
 */
function answerPanel(
  res: ServerResponse,
  handle: () => void | Promise<void>,
  log?: { warn(...args: unknown[]): void },
): Promise<void> {
  return answerRequest(res, handle, log, (target, error) => {
    if (error instanceof BodyTooLargeError) writeJson(target, 413, { error: safeMessage(error) })
    else writeJson(target, 500, { error: safeMessage(error) })
  })
}

/** Answer with the panel document: its content policy, uncached, and never sniffed. */
function writeHtml(res: ServerResponse, body: string, nonce: string): void {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': PANEL_CSP.replace('__PANEL_NONCE__', nonce),
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

/** Answer with one file's bytes, uncached so an edited asset is picked up. */
function sendFile(res: ServerResponse, file: string, type: string): void {
  const body = fs.readFileSync(file)
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

/**
 * Resolve one panel asset inside this package.
 *
 * The resolved path is proved to stay under `renderer/`, so a crafted request
 * cannot read a file elsewhere in the package or on disk.
 */
export function panelAsset(pluginRoot: string, name: string): string | undefined {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return undefined
  const dir = path.join(pluginRoot, 'renderer')
  const full = path.join(dir, name)
  if (!full.startsWith(dir + path.sep)) return undefined
  try {
    // Lexical containment does not hold through a junction or symlink. Resolve
    // both boundaries before serving the file, then enforce the same package
    // and renderer roots on the physical paths.
    const packageRoot = fs.realpathSync(pluginRoot)
    const rendererRoot = fs.realpathSync(dir)
    const rendererInsidePackage = path.relative(packageRoot, rendererRoot)
    const rendererEscapesPackage = rendererInsidePackage === '..'
      || rendererInsidePackage.startsWith(`..${path.sep}`)
    if (rendererInsidePackage === '' || rendererEscapesPackage
      || path.isAbsolute(rendererInsidePackage)) return undefined
    const resolved = fs.realpathSync(full)
    const insideRenderer = path.relative(rendererRoot, resolved)
    const assetEscapesRenderer = insideRenderer === '..' || insideRenderer.startsWith(`..${path.sep}`)
    if (insideRenderer === '' || assetEscapesRenderer
      || path.isAbsolute(insideRenderer)) return undefined
    if (!fs.statSync(resolved).isFile()) return undefined
    return resolved
  } catch {
    return undefined
  }
}
/**
 * The panel page.
 *
 * The markup is this package's own `renderer/index.html`, with two changes:
 * the host-chrome metas it carried in its previous embedding are dropped - the
 * content-policy one because the response header is now authoritative - and
 * the bridge that talks to this plugin is injected ahead of its own script. The
 * panel therefore stays one page with one host dependency, and nothing about
 * its markup is duplicated here.
 *
 * `nonce` is minted per request and has to be the value the response's content
 * policy names, or the policy refuses the one script the page needs.
 */
function panelHtml(pluginRoot: string, base: string, lang: string, nonce: string): string | undefined {
  const file = panelAsset(pluginRoot, 'index.html')
  if (file === undefined) return undefined
  const safeBase = base === 'dark' ? 'dark' : 'light'
  const safeLang = lang.toLowerCase().startsWith('en') ? 'en' : 'zh-CN'
  const bridge = `<script nonce="${nonce}">
document.documentElement.dataset.base = ${JSON.stringify(safeBase)};
document.documentElement.lang = ${JSON.stringify(safeLang)};
window.pluginBridge = {
  invoke: function (channel, payload) {
    return fetch(${JSON.stringify(PANEL_BASE + '/invoke')}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ channel, payload })
    }).then(function (response) {
      return response.json().catch(function (error) {
        if (response.ok) throw error;
        return {};
      }).then(function (body) {
        if (response.ok) return body.result;
        throw new Error((body && body.error) || ('HTTP ' + response.status));
      });
    });
  }
};
</script>`
  return fs.readFileSync(file, 'utf8')
    // A second policy would intersect with the header and block the bridge.
    .replace(/\s*<meta\b[^>]*\bhttp-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/i, '')
    .replace('</head>', `${bridge}\n</head>`)
}

export function registerPanelRoutes(ctx: { webServer: WebServerSeam }, deps: PanelRouteDeps): void {
  try {
    deps.effect(() => {
      const disposers: Array<() => void> = []
      let released = false
      const release = (): void => {
        released = true
        for (const dispose of disposers) {
          try {
            dispose()
          } catch (error: unknown) {
            deps.logger.warn('dsh-wtq-pool: a panel route did not release cleanly', safeMessage(error))
          }
        }
      }
      const mount = (route: Parameters<typeof ctx.webServer.register>[0]): void => {
        disposers.push(ctx.webServer.register(route))
      }
      try {
        mount({
          kind: 'exact',
          path: `${PANEL_BASE}/panel`,
          handler: (req, res) => guarded(req, res, 'GET', () => {
            const url = new URL(req.url ?? '/', 'http://localhost')
            // One nonce per answer, named by the policy that answer carries:
            // the bridge is the only inline script, and this is what keeps it
            // the only one.
            const nonce = randomBytes(16).toString('base64')
            const body = panelHtml(
              deps.pluginRoot,
              url.searchParams.get('base') ?? 'light',
              url.searchParams.get('lang') ?? 'zh-CN',
              nonce,
            )
            if (body === undefined) return writeJson(res, 404, { error: 'missing renderer/index.html' })
            writeHtml(res, body, nonce)
          }, deps.logger),
        })
        mount({
          kind: 'exact',
          path: `${PANEL_BASE}/panel.css`,
          handler: (req, res) => guarded(req, res, 'GET', () => {
            const file = panelAsset(deps.pluginRoot, 'panel.css')
            if (file === undefined) return writeJson(res, 404, { error: 'missing panel.css' })
            sendFile(res, file, 'text/css; charset=utf-8')
          }, deps.logger),
        })
        mount({
          kind: 'exact',
          path: `${PANEL_BASE}/panel.js`,
          handler: (req, res) => guarded(req, res, 'GET', () => {
            const file = panelAsset(deps.pluginRoot, 'panel.js')
            if (file === undefined) return writeJson(res, 404, { error: 'missing panel.js' })
            sendFile(res, file, 'text/javascript; charset=utf-8')
          }, deps.logger),
        })
        mount({
          kind: 'exact',
          path: `${PANEL_BASE}/invoke`,
          handler: (req, res) => guarded(req, res, 'POST', async () => {
            if (!isJsonContentType(req)) return writeJson(res, 415, { error: 'Content-Type must be application/json' })
            const raw = await readRequestBody(req, MAX_DOUBAO_SAVE_BYTES)
            if (released) return writeJson(res, 503, { error: 'panel unavailable' })
            let channel: unknown
            let payload: Record<string, unknown>
            try {
              const body = object(JSON.parse(raw.toString('utf8')))
              channel = body.channel
              payload = body.payload === undefined ? {} : object(body.payload)
            } catch {
              return writeJson(res, 400, { error: 'invalid panel request' })
            }
            if (raw.length > MAX_BODY_BYTES && channel !== DOUBAO_SAVE_MODELS) {
              throw new BodyTooLargeError('request body too large')
            }
            if (typeof channel !== 'string' || channel === '') return writeJson(res, 400, { error: 'channel is required' })
            if (!CHANNELS.has(channel)) {
              return writeJson(res, 400, { error: `unsupported channel: ${channel}` })
            }
            const result = await deps.invoke(channel, payload)
            writeJson(res, 200, { result: result === undefined ? null : result })
          }, deps.logger),
        })
      } catch (error: unknown) {
        // A route that failed to mount leaves the panel half mounted, so release
        // what did register instead of leaving dead routes in the server table.
        release()
        throw error
      }
      return release
    })
  } catch (error: unknown) {
    deps.logger.warn('dsh-wtq-pool: the panel routes could not be mounted', safeMessage(error))
  }
}
