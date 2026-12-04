const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { createRequire } = require('node:module')
const { createServer, request } = require('node:http')
const ts = require('typescript')
const { LlmAdapter, LlmRuntime } = require('@deepseek-ai/dsh-llm')
const { SettingsForms } = require('@deepseek-ai/dsh-settings')
const { WebServer } = require('@deepseek-ai/dsh-host-webserver')
const { Context, Service } = require('@deepseek-ai/cordis')

const root = path.resolve(__dirname, '..')
const registrationToken = 'SYNTHETIC_PRIVATE_739162'
const json = value => JSON.parse(JSON.stringify(value))
const sourceOf = file => fs.readFileSync(path.join(root, file), 'utf8')
const transpile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true },
}).outputText

function loadSource(file, overrides = {}, globals = {}) {
  const ownRequire = createRequire(path.join(root, file))
  const module = { exports: {} }
  const context = vm.createContext({ module, exports: module.exports, URL, Buffer, console, ...globals,
    // A relative specifier resolves against the source tree, whose modules are
    // still TypeScript: the extension is added here rather than at every call
    // site, so a module that is new to the tree loads without an override.
    require: name => {
      if (Object.hasOwn(overrides, name)) return overrides[name]
      if (name.startsWith('.')) {
        try { return ownRequire(name) } catch { return ownRequire(name + '.ts') }
      }
      return ownRequire(name)
    } })
  vm.runInContext(transpile(sourceOf(file)), context, { filename: file })
  return module.exports
}

function indexFixture(host) {
  // Run the actual activation and its helpers without starting desktop discovery or gateways.
  const file = ts.createSourceFile('index.ts', sourceOf('src/index.ts'), ts.ScriptTarget.Latest, true)
  const functions = new Set(['unwrapVolatile', 'unwrapVolatileDeep', 'settingsNamespaceOf', 'registrationFingerprint', 'apply'])
  const variables = new Set(['lastRows', 'activationToken'])
  const selected = file.statements.filter(node =>
    ts.isFunctionDeclaration(node) && functions.has(node.name?.text)
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(row => variables.has(row.name.getText(file))))
  let installing
  const module = { exports: {} }
  const context = vm.createContext({ module, exports: module.exports, console, FALLBACK_SETTINGS_NS: 'fixture',
    isDeepStrictEqual: require('node:util').isDeepStrictEqual,
    safeMessage: loadSource('src/loopback.ts').safeMessage,
    installPi: bridge => { installing.bridge = bridge },
    buildAdapter: rows => ({ adapter: new LlmAdapter(), providerIds: rows.map(row => row.id) }),
    onLoad: async () => {}, onUnload: async () => {},
    startRegisteredService: async () => {},
    registerPanelRoutes() {},
  })
  vm.runInContext(transpile(selected.map(node => node.getText(file)).join('\n')), context)
  return (settings = {}, config = {}, fiber = { entry: { options: { id: 'fixture' } } }) => {
    const effects = []
    const volatileListeners = []
    const state = { fail: null, adapters: 0, providers: 0, bridge: null, discovery: null, volatileListeners }
    installing = state
    module.exports.apply({
      settings, logger: { info() {}, warn() {}, error() {} },
      get: () => undefined,
      fiber,
      // `loader/volatile-update` is captured because DSH answers a plugin's own
      // volatile write by emitting it straight back at that plugin's fiber, and
      // a test has to be able to reproduce that echo.
      on(name, listener) {
        if (name === 'loader/volatile-update') volatileListeners.push(listener)
        return () => {
          const index = volatileListeners.indexOf(listener)
          if (index >= 0) volatileListeners.splice(index, 1)
        }
      },
      effect(callback) { const dispose = callback(); if (typeof dispose === 'function') effects.push(dispose) },
      inject() {},
      emit(...args) { host?.emit(...args) },
      parallel: (...args) => host?.parallel(...args) ?? Promise.resolve(),
      llm: host?.llm ?? {
        registerAdapter() {
          if (state.fail === 'adapter') throw new Error(`fixture adapter registration failure: Bearer ${registrationToken}`)
          state.adapters += 1
          return () => { state.adapters -= 1 }
        },
        registerConfigurableProviders() {
          if (state.fail === 'rows') throw new Error(`fixture provider registration failure: Bearer ${registrationToken}`)
          state.providers += 1
          return () => { state.providers -= 1 }
        },
        registerModelDiscovery(_ns, callback) { state.discovery = callback; return () => {} },
      },
    }, config)
    // The document peel is module-internal, so the case that pins it is handed
    // the function the module actually runs.
    state.unwrapVolatileDeep = context.unwrapVolatileDeep
    state.dispose = async () => { for (const dispose of effects.splice(0).reverse()) await dispose() }
    return state
  }
}

test('DSH settings replace patched dictionaries, preserve other settings, and survive reload', async () => {
  const untouched = { enabled: false, sourceTrae: false, showComposerPoints: true,
    autoCheckin: { enabled: false, hours: [9] }, sourceDistributions: { trae: 'priority' } }
  const otherPlugin = { secret: 'fixture-only', preference: { keep: true } }
  let persisted = { fixture: json(untouched), other: json(otherPlugin) }
  const config = {}
  const sync = () => {
    for (const key of Object.keys(config)) delete config[key]
    for (const key of Object.keys(persisted.fixture)) config[key] = { get: () => persisted.fixture[key] }
  }
  sync()
  const settings = {
    // Keep the SDK's recursive update and path mutation, mocking only its persistence seam.
    update: SettingsForms.prototype.update,
    mutate: SettingsForms.prototype.mutate,
    async write(ns, change) {
      assert.equal(ns, 'fixture')
      persisted[ns] = json(change(persisted[ns], {}, {}))
      persisted = json(persisted)
      sync()
    },
  }
  const activate = indexFixture()
  const state = activate(settings, config)
  const filled = {
    creditReserves: { 'fixture-a': 100, 'fixture-b': 200 },
    preferredAccountIds: { cn: 'fixture-a', global: 'fixture-b' },
    preferredSourceAccounts: { 'trae:cn': 'fixture-a', 'qoder:global': 'fixture-b' },
    modelSelection: { cn: { listedIds: ['m', '__proto__'], overrides: {
      m: { alias: 'custom', contextWindow: 8192 }, ['__proto__']: { alias: 'ordinary-model' },
    } },
      global: { overrides: { stale: { alias: 'remove-me' } } } },
  }
  const cleared = { creditReserves: {}, preferredAccountIds: {}, preferredSourceAccounts: {},
    modelSelection: { cn: { listedIds: ['m'], overrides: {} } } }
  try {
    await state.bridge.setSettings(filled)
    assert.deepEqual(persisted.fixture, { ...untouched, ...filled })
    assert.deepEqual(json(await state.bridge.getSettings()), persisted.fixture)
    await state.bridge.setSettings(cleared)
    assert.deepEqual(persisted.fixture, { ...untouched, ...cleared })
    assert.deepEqual(json(await state.bridge.getSettings()), persisted.fixture)
    assert.deepEqual(persisted.other, otherPlugin)
    await state.dispose()
    const reloaded = activate(settings, json(persisted.fixture))
    try { assert.deepEqual(json(await reloaded.bridge.getSettings()), { ...untouched, ...cleared }) }
    finally { await reloaded.dispose() }
  } finally { await state.dispose() }
})

test('settings writes carry options.id, the name the settings service resolves entries by', async () => {
  // A bundled entry has a longer canonical id (`include:<id>`) while the
  // settings service still looks the entry up by `options.id`. Preferring the
  // canonical id made every write fail with `No configurable plugin entry`.
  const namespaces = []
  const settings = {
    update: SettingsForms.prototype.update,
    mutate: SettingsForms.prototype.mutate,
    async write(ns, change) { namespaces.push(ns); change({}, {}, {}) },
  }
  const activate = indexFixture()
  const state = activate(settings, {}, { entry: { id: 'include:fixture', options: { id: 'fixture' } } })
  try {
    await state.bridge.setSettings({ showComposerPoints: true })
  } finally { await state.dispose() }
  assert.deepEqual(namespaces, ['fixture'])
})

test('composer popup preserves its width near the left edge and follows page zoom', () => {
  const file = ts.createSourceFile('composer.tsx', sourceOf('src/client/composer.tsx'), ts.ScriptTarget.Latest, true)
  const position = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'positionStyle')
  for (const [bodyZoom, rootZoom, zoom] of [['0.8', '1', 0.8], ['normal', 'normal', 1], ['1.25', '1', 1.25], ['1.25', '0.8', 1]]) {
    const context = vm.createContext({ document: { body: { zoom: bodyZoom }, documentElement: { zoom: rootZoom } },
      getComputedStyle: element => element,
      window: { innerWidth: 1000 * zoom, innerHeight: 700 * zoom },
      PANEL_MARGIN: 8, PANEL_MIN_WIDTH: 280, PANEL_MAX_WIDTH: 360, PANEL_MAX_HEIGHT: 320 })
    vm.runInContext(transpile(position.getText(file)), context)
    const style = context.positionStyle({ top: 600 * zoom, bottom: 620 * zoom, right: 900 * zoom })
    assert.equal(style.right, '100px', `right at ${zoom}`)
    assert.equal(style.top, '592px', `top at ${zoom}`)
    assert.equal(style.maxHeight, 320)
    const short = context.positionStyle({ top: 150 * zoom, bottom: 170 * zoom, right: 900 * zoom })
    assert.equal(short.top, '178px', `below at ${zoom}`)
    const left = context.positionStyle({ top: 600 * zoom, bottom: 620 * zoom, right: 136 * zoom })
    assert.equal(left.minWidth, '280px', `left-edge width at ${zoom}`)
    assert.equal(left.maxWidth, '360px', `long-account space at ${zoom}`)
    assert.equal(left.right, '632px', `left-edge position at ${zoom}`)
    context.window.innerWidth = 240 * zoom
    const narrow = context.positionStyle({ top: 600 * zoom, bottom: 620 * zoom, right: 136 * zoom })
    assert.equal(narrow.right, '8px')
    assert.equal(narrow.minWidth, '224px')
  }
})

async function composerFixture(documents) {
  const effects = [], cleanups = [], states = [], refs = [], timers = new Map(), calls = []
  let now = 0, nextTimer = 0
  const React = {
    useRef(value) { const ref = { current: value }; refs.push(ref); return ref },
    useState(value) { const index = states.push(value) - 1; return [value, next => { states[index] = next }] },
    useEffect: callback => effects.push(callback), createElement: () => null,
  }
  const { ComposerPoints } = loadSource('src/client/composer.tsx', { react: React }, {
    Date: class extends Date { static now() { return now } },
    AbortSignal,
    window: {
      setTimeout(callback, ms) { const id = ++nextTimer; timers.set(id, { callback, ms }); return id },
      clearTimeout: id => timers.delete(id),
    },
    fetch: async (_url, init) => {
      calls.push(JSON.parse(init.body))
      const result = documents[Math.min(calls.length - 1, documents.length - 1)]
      if (result instanceof Error) throw result
      if (result instanceof Response) return result
      return { ok: true, json: async () => ({ result: await result }) }
    },
  })
  ComposerPoints({ useProjection: () => ({ next: { provider: 'fixture-p', model: 'fixture-m' } }) })
  for (const effect of effects) { const cleanup = effect(); if (typeof cleanup === 'function') cleanups.push(cleanup) }
  const flush = () => new Promise(resolve => setImmediate(resolve))
  await flush()
  return { states, timers, calls,
    async restart() { refs.at(-1).current(); await flush() },
    async tick(elapsed) {
      const [id, timer] = timers.entries().next().value
      timers.delete(id)
      now += elapsed ?? timer.ms
      timer.callback()
      await flush()
    },
    dispose() { for (const cleanup of cleanups) cleanup() },
  }
}

test('composer ignores an older poll after a manual restart', async () => {
  for (const failed of [false, true]) {
    let resolve, reject
    const older = new Promise((yes, no) => { resolve = yes; reject = no })
    const latest = { show: true, ours: true, total: 42, accounts: [] }
    const fixture = await composerFixture([older, latest])
    try {
      await fixture.restart()
      if (failed) reject(new Error('older poll failed'))
      else resolve({ ...latest, total: 1 })
      await new Promise(done => setImmediate(done))
      assert.deepEqual(json(fixture.states[0]), latest)
      assert.equal(fixture.timers.size, 1)
    } finally { fixture.dispose() }
  }
})

test('composer polls a hidden plugin roster after five seconds, then settles on a balance', async () => {
  const visible = { show: true, ours: true, total: 42, accounts: [] }
  const fixture = await composerFixture([{ show: false, ours: true }, { show: false, ours: true }, visible])
  try {
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [5000])
    assert.equal(fixture.states[0], null, 'the hidden document must not be displayed')
    await fixture.tick()
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [5000])
    await fixture.tick()
    assert.deepEqual(json(fixture.states[0]), visible)
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [300000])
    assert.equal(fixture.calls.length, 3)
    assert.deepEqual(fixture.calls[0], { channel: 'xd.composerPoints', payload: { provider: 'fixture-p', model: 'fixture-m' } })
  } finally { fixture.dispose() }
  assert.equal(fixture.timers.size, 0)
})

test('composer uses the long polling interval for a non-plugin model', async () => {
  const fixture = await composerFixture([{ show: false, ours: false }])
  try {
    assert.equal(fixture.states[0], null)
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [300000])
    await fixture.tick()
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [300000])
  } finally { fixture.dispose() }
})

test('composer limits hidden-roster warmup to its startup window', async () => {
  const fixture = await composerFixture([{ show: false, ours: true }])
  try {
    await fixture.tick(120000)
    assert.equal(fixture.states[0], null)
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [300000])
  } finally { fixture.dispose() }
})

test('composer retries a failed initial read promptly and settles after recovery', async () => {
  const visible = { show: true, ours: true, total: 42, accounts: [] }
  const fixture = await composerFixture([new Error('relay unavailable'), visible])
  try {
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [5000])
    await fixture.tick()
    assert.deepEqual(json(fixture.states[0]), visible)
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [300000])
  } finally { fixture.dispose() }
})

test('composer retries a successful response whose JSON body is truncated', async () => {
  const visible = { show: true, ours: true, total: 42 }
  const fixture = await composerFixture([new Response('{"result":'), visible])
  try {
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [5000])
    await fixture.tick()
    assert.deepEqual(json(fixture.states[0]), visible)
  } finally { fixture.dispose() }
})

test('composer gives a later failed read a bounded recovery window', async () => {
  const fixture = await composerFixture([{ show: true, ours: true, total: 42 }, new Error('relay unavailable')])
  try {
    await fixture.tick()
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [5000])
    await fixture.tick(120000)
    assert.deepEqual([...fixture.timers.values()].map(timer => timer.ms), [300000])
  } finally { fixture.dispose() }
})

test('composer closes a hidden popup before the chip becomes available again', async () => {
  for (const hidden of [{ enabled: false, show: false, ours: false }, { show: false, ours: true }, new Error('relay unavailable')]) {
    const visible = { show: true, ours: true, total: 42, accounts: [] }
    const fixture = await composerFixture([visible, hidden, visible])
    try {
      fixture.states[3] = true
      await fixture.tick()
      assert.equal(fixture.states[0], null)
      await fixture.tick()
      assert.deepEqual(json(fixture.states[0]), visible)
      assert.equal(fixture.states[3], false, 'the recovered chip must wait for a click before reopening')
    } finally { fixture.dispose() }
  }
})

function cardFixture(globals = {}) {
  const effects = [], states = []
  const timers = []
  let cursor = 0, frame, PanelCard
  const React = {
    useRef(value) { frame ??= { current: value }; return frame },
    useMemo: read => read(),
    useState(value) { const index = cursor++; if (!(index in states)) states[index] = value; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    useEffect: effect => effects.push(effect),
    createElement: (tag, props, ...children) => ({ tag, props, children }),
  }
  const { apply } = loadSource('src/client/index.tsx', {
    react: React,
    './composer.tsx': { composerEn: {}, composerZh: {} },
    './panel-url.ts': { panelUrl: () => '/fixture', PANEL_BASE: '/fixture' },
    '../ids.ts': { PLUGIN_NAME: 'fixture', ROW_ID: 'fixture' },
  }, {
    document: { hidden: false, documentElement: { dataset: { base: 'light' }, lang: 'zh-CN' },
      addEventListener() {}, removeEventListener() {} },
    window: { setInterval: callback => { timers.push(callback); return timers.length }, clearInterval() {} },
    fetch: async () => ({ ok: true }), ...globals,
  })
  apply({ effect: run => run(), locale: { register: () => () => {} },
    slots: { inject: (_key, run) => run(), register: (options, component) => { if (options.name === 'plugins.bundle.config') PanelCard = component } },
  })
  const render = () => { cursor = 0; return PanelCard({ t: key => key }) }
  const initial = render()
  const cleanups = effects.map(run => run())
  return { initial, render, frame, timers, cleanups }
}

test('a panel whose routes appear on retry replaces the initial error frame', async () => {
  let retry, calls = 0
  const { initial, render, cleanups } = cardFixture({
    fetch: async () => ({ ok: ++calls > 1, status: calls > 1 ? 200 : 404 }),
    setTimeout: callback => { retry = callback; return 1 }, clearTimeout() {},
  })
  try {
    await new Promise(setImmediate)
    retry()
    await new Promise(setImmediate)
    assert.notEqual(render().children[1].props.key, initial.children[1].props.key)
  } finally { for (const cleanup of cleanups) cleanup?.() }
})

test('a disposed panel does not request another probe', async () => {
  let retry, calls = 0
  const { cleanups } = cardFixture({
    fetch: async () => { calls++; return { ok: false, status: 404 } },
    setTimeout: callback => { retry = callback; return 1 }, clearTimeout: () => { retry = undefined },
  })
  await new Promise(setImmediate)
  assert.equal(typeof retry, 'function')
  for (const cleanup of cleanups) cleanup?.()
  retry?.()
  assert.equal(calls, 1)
})

test('the panel keeps its viewport when content grows and reloads by remounting once', () => {
  const { initial, render, frame, timers, cleanups } = cardFixture()
  const initialFrame = initial.children[1]
  try {
    let navigations = 0
    const document = { body: { scrollHeight: 5000 } }
    if (frame) frame.current = { contentDocument: document, set src(value) { navigations++ } }
    for (const height of [5000, 500]) {
      document.body.scrollHeight = height
      for (const tick of timers) tick()
      assert.deepEqual(json(render().children[1].props.style), json(initialFrame.props.style),
        'content changes must not stretch the frame and move confirmations outside the screen')
    }
    initial.children[0].children[1].children[0].props.onClick()
    assert.notEqual(render().children[1].props.key, initialFrame.props.key)
    assert.equal(navigations, 0, 'remounting is the reload; do not navigate the old frame too')
  } finally { for (const cleanup of cleanups) cleanup?.() }
})

function panelFixture() {
  // The drain-grace timers the shared body reader arms are Node's, so the
  // sandbox that loads it has to carry them.
  const timers = { setTimeout, clearTimeout }
  const loopback = loadSource('src/loopback.ts', {}, timers)
  const { registerPanelRoutes, PANEL_BASE } = loadSource('src/web-panel.ts', { './loopback.ts': loopback,
    './panel-route.ts': loadSource('src/panel-route.ts') }, timers)
  const ledger = { exact: new Map(), prefixes: new Map() }, calls = []
  let dispose
  let enabled = true
  registerPanelRoutes({ webServer: { register: route => WebServer.prototype.register.call(ledger, route) } }, {
    pluginRoot: root, logger: { warn() {} }, effect: callback => { dispose = callback() },
    invoke: async (channel, payload) => {
      calls.push({ channel, payload })
      if (channel === 'xd.setSource') enabled = payload.enabled
      return { enabled }
    },
  })
  return { base: PANEL_BASE, calls, dispose, ledger,
    route: pathname => WebServer.prototype.match.call(ledger, pathname),
    async send(suffix, { address = '127.0.0.1', headers = {}, body } = {}) {
      const req = new EventEmitter()
      Object.assign(req, { method: body === undefined ? 'GET' : 'POST', url: PANEL_BASE + suffix,
        headers: { host: 'localhost:3000', 'content-type': 'application/json', ...headers },
        socket: { remoteAddress: address === null ? undefined : address },
        // A refused body is drained through the socket's own `destroy`, which a
        // real IncomingMessage always carries.
        destroy() {} })
      const res = Object.assign(new EventEmitter(), { status: undefined, body: '', writeHead(status) { this.status = status },
        end(chunk) { this.body = chunk === undefined ? '' : String(chunk) } })
      const pending = this.route(PANEL_BASE + suffix).handler(req, res)
      if (body !== undefined) req.emit('data', Buffer.from(JSON.stringify(body)))
      req.emit('end')
      await pending
      return res
    },
  }
}

test('the panel bridge rejects invalid JSON without losing HTTP error messages', async (t) => {
  const fixture = panelFixture()
  t.after(() => fixture.dispose())
  const page = await fixture.send('/panel')
  const script = page.body.match(/<script nonce="[^"]+">([^]*?)<\/script>/)[1]
  let response
  const context = vm.createContext({ document: { documentElement: { dataset: {} } }, window: {}, fetch: async () => response })
  vm.runInContext(script, context)
  const invoke = () => context.window.pluginBridge.invoke('xd.setSource', { enabled: false })

  response = new Response('{"result":{"enabled":false}}')
  assert.deepEqual(await invoke(), { enabled: false })
  response = new Response('<html>connection interrupted</html>')
  await assert.rejects(invoke(), { name: 'SyntaxError' })
  response = new Response('unauthorized', { status: 401 })
  await assert.rejects(invoke(), /HTTP 401/)
  response = new Response('{"error":"fixture failure"}', { status: 500 })
  await assert.rejects(invoke(), /fixture failure/)
})

test('all panel resources and RPC reject remote peers even with absent or forged local headers', async () => {
  const fixture = panelFixture()
  const routes = [
    ['/invoke', { channel: 'xd.setSource', payload: { source: 'workbuddy', enabled: false } }],
    ['/invoke', { channel: 'xd.state' }], ['/invoke', { channel: 'app.getAppearance' }],
    ['/panel'], ['/panel.css'], ['/panel.js'],
  ]
  try {
    for (const address of ['192.0.2.20', '::ffff:192.0.2.20', '::ffff:c000:214', '2001:db8::20', null]) {
      for (const headers of [{}, { origin: 'http://localhost:3000', 'x-forwarded-for': '127.0.0.1' }]) {
        for (const [suffix, body] of routes) {
          const res = await fixture.send(suffix, { address, headers, body })
          assert.equal(res.status, 403, `${address} must not reach ${suffix}/${body?.channel ?? 'asset'}`)
        }
      }
    }
    assert.deepEqual(fixture.calls, [], 'remote requests must never reach the pool')
  } finally { fixture.dispose() }
})

test('the current DSH web server authenticates panel assets and growth actions', async () => {
  const fixture = panelFixture()
  const releases = []
  const peer = { signal: new AbortController().signal }
  const server = Object.assign(Object.create(WebServer.prototype), fixture.ledger, {
    config: { host: '127.0.0.1', port: 0 }, upgrades: new Map(),
    upgradedSockets: new Set(), tlsConnections: new Set(),
    ctx: {
      effect: async callback => { releases.push(await callback()) },
      waterfall: (_subject, _name, ...args) => args.at(-1)(),
      bail: (_subject, _name, request, policy) => {
        assert.equal(policy, 'required')
        return request.headers.cookie === 'session=fixture' ? { kind: 'allow', peer } : { kind: 'deny', status: 401 }
      },
      logger: { warn: assert.fail, error: assert.fail },
    },
  })
  try {
    await server[Service.init]()
    const base = server.getOrigin() + fixture.base
    const denied = await fetch(base + '/panel')
    assert.equal(denied.status, 401)
    assert.equal(await denied.text(), 'unauthorized')
    for (const asset of ['/panel', '/panel.css', '/panel.js']) {
      const response = await fetch(base + asset, { headers: { cookie: 'session=fixture' } })
      assert.equal(response.status, 200)
      await response.arrayBuffer()
    }
    for (const channel of ['xd.growthDetails', 'xd.growthAction']) {
      const response = await fetch(base + '/invoke', { method: 'POST',
        headers: { cookie: 'session=fixture', 'content-type': 'application/json' },
        body: JSON.stringify({ channel, payload: { accountId: 'fixture', action: 'login-reward' } }) })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { result: { enabled: true } })
    }
    assert.deepEqual(fixture.calls.map(call => call.channel), ['xd.growthDetails', 'xd.growthAction'])
  } finally {
    fixture.dispose()
    for (const release of releases.reverse()) await release()
  }
})

test('loopback IPv4, IPv6 and mapped peers can read assets and state and mutate the pool', async () => {
  const fixture = panelFixture()
  try {
    for (const address of ['127.0.0.1', '127.0.0.2', '::1', '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1']) {
      for (const suffix of ['/panel', '/panel.css', '/panel.js']) {
        assert.equal((await fixture.send(suffix, { address })).status, 200, `${address}/${suffix}`)
      }
      const written = await fixture.send('/invoke', { address, headers: { origin: 'http://localhost:3000',
        'x-forwarded-for': '192.0.2.20' }, body: { channel: 'xd.setSource', payload: { enabled: false } } })
      assert.equal(written.status, 200)
      const read = await fixture.send('/invoke', { address, body: { channel: 'xd.state' } })
      assert.equal(read.status, 200)
      assert.deepEqual(JSON.parse(read.body), { result: { enabled: false } })
    }
    const before = fixture.calls.length
    const hostile = await fixture.send('/invoke', { headers: { origin: 'https://remote.example' },
      body: { channel: 'xd.setSource', payload: { enabled: true } } })
    assert.equal(hostile.status, 403, 'a local peer must still pass the Origin guard')
    assert.equal(fixture.calls.length, before)
  } finally { fixture.dispose() }
})

test('a local host iframe keeps working when the HTTP server binds all IPv4 interfaces', async () => {
  const fixture = panelFixture()
  const server = createServer((req, res) => {
    const route = fixture.route(new URL(req.url, 'http://localhost').pathname)
    if (!route) { res.writeHead(404); res.end(); return }
    route.handler(req, res)
  })
  try {
    await new Promise(resolve => server.listen(0, '0.0.0.0', resolve))
    const port = server.address().port
    const send = (suffix, body) => new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body)
      const req = request({ hostname: '127.0.0.1', port, path: fixture.base + suffix,
        method: data === undefined ? 'GET' : 'POST', headers: { host: `localhost:${port}`,
          ...data === undefined ? {} : { origin: `http://localhost:${port}`, 'content-type': 'application/json' } } }, res => {
        let raw = ''
        res.on('data', chunk => { raw += chunk })
        res.on('end', () => resolve({ status: res.statusCode, raw }))
      })
      req.on('error', reject)
      req.end(data)
    })
    assert.equal((await send('/panel?base=dark&lang=en')).status, 200)
    assert.equal((await send('/invoke', { channel: 'xd.setSource', payload: { enabled: false } })).status, 200)
    const read = await send('/invoke', { channel: 'xd.state' })
    assert.equal(read.status, 200)
    assert.deepEqual(JSON.parse(read.raw), { result: { enabled: false } })
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    fixture.dispose()
  }
})

/**
 * The panel's own body cap, driven through a real panel route.
 *
 * `readJsonBody` honouring 65 536 bytes is already proved against a fake
 * request. What nothing proved is that the panel PASSES one: the cap is an
 * argument at the `/invoke` call site, and a dropped argument reads as a
 * gateway-sized limit on a route that serves the whole UI. A body one byte past
 * the cap is answered as the 413 the reader raises, so a panel POST that
 * outgrows it is the client's problem to fix rather than a 500 that reads as a
 * bug in this plugin - or worse, a body that is buffered in full.
 */
test('a panel body one byte past its cap is refused as a 413', async () => {
  const fixture = panelFixture()
  try {
    // The fixture encodes the body, so the padding is sized to leave the
    // encoded form at exactly one byte past the panel's 64 KiB cap.
    const res = await fixture.send('/invoke', { body: 'a'.repeat(65_535) })
    assert.equal(res.status, 413, 'a panel body past the cap must be refused, not buffered')
    assert.deepEqual(JSON.parse(res.body), { error: 'request body too large' })
    assert.deepEqual(fixture.calls, [], 'a refused body must never reach the pool')
    // Control: the same route with a body inside the cap still answers, so the
    // 413 above is the cap and not the route refusing every POST.
    const small = await fixture.send('/invoke', { body: { channel: 'xd.state' } })
    assert.equal(small.status, 200)
  } finally { fixture.dispose() }
})

const provider = model => ({ id: 'fixture-p', name: 'Fixture', baseUrl: 'http://127.0.0.1:1/v1', models: [{ id: model }] })

test('DSH draft discovery shows only models belonging to the entered endpoint', async () => {
  const host = new Context()
  await host.plugin(LlmRuntime)
  const state = indexFixture(host)()
  try {
    const first = { ...provider('shared'), models: [{ id: 'shared', name: 'First' }, { id: 'first-only' }] }
    const second = { ...provider('shared'), id: 'fixture-q', baseUrl: 'http://127.0.0.1:2/v1',
      models: [{ id: 'shared', name: 'Second' }, { id: 'second-only' }] }
    assert.equal(state.bridge.declareProviders([first, second]).ok, true)
    const discover = request => host.llm.discoverModels('fixture', request)
    for (const baseURL of [second.baseUrl, second.baseUrl + '/']) {
      assert.deepEqual((await discover({ baseURL })).map(model => model.name), ['Second', 'second-only'])
    }
    assert.deepEqual(await discover({ baseURL: 'http://127.0.0.1:3/v1' }), [])
    assert.deepEqual((await discover({ provider: 'draft-route', baseURL: second.baseUrl })).map(model => model.name),
      ['Second', 'second-only'])
    assert.deepEqual((await discover({ provider: first.id, baseURL: second.baseUrl })).map(model => model.name),
      ['First', 'first-only'])
  } finally { await state.dispose(); await host.fiber.dispose() }
})

test('DSH keeps registered providers when a topology listener fails', async () => {
  const host = new Context()
  await host.plugin(LlmRuntime)
  const state = indexFixture(host)()
  try {
    const row = provider('fixture-model')
    const observed = []
    host.on('llm/adapters-updated', () => { throw new Error('fixture listener failed') })
    const stopObserving = host.on('llm/adapters-updated', () => {
      observed.push(host.llm.discoverModels('fixture', { provider: row.id }))
    })
    state.bridge.declareProviders([row])
    assert.deepEqual(host.llm.listProviders().map(provider => provider.id), [row.id])
    assert.deepEqual(host.llm.listConfigurableProviders().map(entry => entry.provider), [row.id])
    assert.deepEqual((await host.llm.discoverModels('fixture', { provider: row.id })).map(model => model.id),
      ['fixture-model'])
    assert.ok((await Promise.all(observed)).some(models => models[0]?.id === 'fixture-model'),
      'other listeners must see the committed model roster')
    stopObserving()
    await state.dispose()
    assert.deepEqual(host.llm.listProviders(), [])
    assert.deepEqual(host.llm.listConfigurableProviders(), [])
    await assert.rejects(host.llm.discoverModels('fixture', { provider: row.id }), { code: 'NO_DISCOVERY' })
  } finally { await state.dispose(); await host.fiber.dispose() }
})

test('discovery clears failed adapter or directory replacements and recovers on the next registration', async () => {
  for (const failure of ['adapter', 'rows']) {
    const state = indexFixture()()
    try {
      assert.equal(state.bridge.declareProviders([provider('old-m')]).ok, true)
      assert.deepEqual(json(await state.discovery({ provider: 'fixture-p' })).map(row => row.id), ['old-m'])
      state.fail = failure
      const refused = state.bridge.declareProviders([provider('new-m')])
      assert.equal(refused.ok, false)
      assert.equal(refused.error.includes(registrationToken), false, 'registration errors sent to the panel must omit credentials')
      assert.equal(state.adapters, 0)
      assert.equal(state.providers, 0)
      assert.deepEqual(json(await state.discovery({ provider: 'fixture-p' })), [], `${failure}: no removed model may be advertised`)
      state.fail = null
      assert.equal(state.bridge.declareProviders([provider('new-m')]).ok, true)
      assert.deepEqual(json(await state.discovery({ provider: 'fixture-p' })).map(row => row.id), ['new-m'])
      assert.equal(state.adapters, 1)
      assert.equal(state.providers, 1)
      assert.equal(state.bridge.declareProviders([provider('new-m')]).changed, false)
      assert.equal(state.adapters, 1, 'an identical declaration must keep its registration')
    } finally { await state.dispose() }
  }
})

test('discovery rows belong to one activation and are empty as soon as it is disposed', async () => {
  const activate = indexFixture()
  const first = activate(), second = activate()
  try {
    assert.equal(first.bridge.declareProviders([provider('first-m')]).ok, true)
    assert.deepEqual(json(await second.discovery({ provider: 'fixture-p' })), [], 'a fresh activation must not inherit another registration')
    assert.equal(second.bridge.declareProviders([provider('second-m')]).ok, true)
    assert.deepEqual(json(await first.discovery({ provider: 'fixture-p' })).map(row => row.id), ['first-m'])
    const disposing = first.dispose()
    assert.deepEqual(json(await first.discovery({ provider: 'fixture-p' })), [], 'teardown must not advertise rows while services are closing')
    await disposing
    assert.equal(first.adapters, 0)
    assert.equal(first.providers, 0)
    assert.equal(first.bridge.declareProviders([provider('late-m')]).ok, false)
    assert.deepEqual(json(await second.discovery({ provider: 'fixture-p' })).map(row => row.id), ['second-m'])
    await second.dispose()
    assert.deepEqual(json(await second.discovery({ provider: 'fixture-p' })), [])
  } finally { await first.dispose(); await second.dispose() }
})

test('a settings write this plugin made is not read as an edit from the host', async () => {
  // DSH answers a plugin's volatile write by emitting `loader/volatile-update`
  // back at the writer's own fiber, and the loader delivers it synchronously
  // inside `mutate`. Taken for a host edit it cleared the whole credit cache, so
  // every account switch from the popup blanked the readout to `—` until a
  // warm-up poll refilled it. PI's host does not echo a plugin's own write,
  // which is why only the DSH build showed it.
  const activate = indexFixture()
  let echo = () => {}
  const written = {}
  const settings = {
    update: SettingsForms.prototype.update,
    async mutate(_ns, ops) {
      for (const op of ops) written[op.path[0]] = op.value
      echo()
    },
    async write() {},
  }
  const state = activate(settings, written)
  try {
    echo = () => { for (const listener of state.volatileListeners) listener() }
    let applied = 0
    state.bridge.onSettingsChanged(() => { applied += 1 })

    await state.bridge.setSettings({ showComposerPoints: true })
    assert.deepEqual(written, { showComposerPoints: true }, 'the write must reach the settings service')
    assert.equal(applied, 0, 'the write this plugin made must not read as an edit from the host')

    // The same event outside a write is the host's own settings UI, and still has
    // to land: dropping it unconditionally would ignore real edits.
    echo()
    assert.equal(applied, 1, 'an edit made in the host settings UI must still reach the plugin')
  } finally { await state.dispose() }
})

test('a host settings edit that races a write is re-delivered, not dropped', async () => {
  const activate = indexFixture()
  let echo = () => {}
  let duringMutate = () => {}
  const settings = {
    update: SettingsForms.prototype.update,
    async mutate(_ns, ops) { duringMutate() },
    async write() {},
  }
  const config = {}
  const state = activate(settings, config)
  try {
    echo = () => { for (const listener of state.volatileListeners) listener() }
    let applied = 0
    state.bridge.onSettingsChanged(() => { applied += 1 })
    // Two pushes land inside the one write: this plugin's own echo, and the
    // host's own edit arriving beside it.
    duringMutate = () => {
      config.showComposerPoints = true
      echo()
      config.cooldownSeconds = 120
      echo()
    }
    await state.bridge.setSettings({ showComposerPoints: true })
    assert.equal(applied, 1,
      'the extra push is a real edit and must reach the plugin once the write settles')
    duringMutate = () => {}
    echo()
    assert.equal(applied, 2, 'and later edits keep landing')
  } finally { await state.dispose() }
})

test('a host edit that already satisfied a pending patch still applies its other fields', async () => {
  const config = { showComposerPoints: false, cooldownSeconds: 60 }
  const pending = Promise.withResolvers()
  const state = indexFixture()({ async mutate() { await pending.promise } }, config)
  try {
    const edits = []
    state.bridge.onSettingsChanged(doc => edits.push(json(doc)))
    const saving = state.bridge.setSettings({ showComposerPoints: true })
    Object.assign(config, { showComposerPoints: true, cooldownSeconds: 120 })
    for (const listener of state.volatileListeners) listener([['showComposerPoints'], ['cooldownSeconds']])
    // The queued local patch now changes nothing, so the loader emits no second event.
    pending.resolve()
    await saving
    assert.deepEqual(edits, [{ showComposerPoints: true, cooldownSeconds: 120 }])
  } finally { await state.dispose() }
})

test('a host edit that raced a failed write is not mistaken for its echo', async () => {
  // A rejected mutate emits no echo. Counting the write anyway made the one
  // push that did arrive look like this plugin's own echo, so a real edit the
  // host's settings UI made during the failed write was dropped until reload.
  const activate = indexFixture()
  let echo = () => {}
  const settings = {
    update: SettingsForms.prototype.update,
    async mutate() {
      echo()
      throw new Error('the settings service is unavailable')
    },
    async write() {},
  }
  const state = activate(settings)
  try {
    echo = () => { for (const listener of state.volatileListeners) listener() }
    let applied = 0
    state.bridge.onSettingsChanged(() => { applied += 1 })
    await assert.rejects(state.bridge.setSettings({ showComposerPoints: true }))
    assert.equal(applied, 1,
      'the host edit that raced the failed write must still reach the plugin')
  } finally { await state.dispose() }
})

test('an older activation cannot deliver settings events into its replacement', async () => {
  for (const pendingWrite of [false, true]) {
    const activate = indexFixture()
    let applied = 0, release
    const first = activate({ mutate: async () => {
      first.volatileListeners[0]()
      first.volatileListeners[0]()
      await new Promise(resolve => { release = resolve })
    } })
    first.bridge.onSettingsChanged(() => { applied++ })
    const writing = pendingWrite ? first.bridge.setSettings({ showComposerPoints: true }) : Promise.resolve()
    const second = activate()
    try {
      if (pendingWrite) release()
      else first.volatileListeners[0]()
      await writing
      assert.equal(applied, 0)
    } finally { await first.dispose(); await second.dispose() }
  }
})

test('every panel route guards the response socket it writes to', () => {
  const loopback = loadSource('src/loopback.ts')
  const { registerPanelRoutes, PANEL_BASE } = loadSource('src/web-panel.ts', { './loopback.ts': loopback,
    './panel-route.ts': loadSource('src/panel-route.ts') })
  const ledger = { exact: new Map(), prefixes: new Map() }
  let dispose
  registerPanelRoutes({ webServer: { register: route => WebServer.prototype.register.call(ledger, route) } }, {
    pluginRoot: root, logger: { warn() {} }, effect: callback => { dispose = callback() },
    invoke: async () => ({}),
  })
  try {
    for (const suffix of ['/panel', '/panel.css', '/panel.js', '/invoke']) {
      const route = WebServer.prototype.match.call(ledger, PANEL_BASE + suffix)
      assert.notEqual(route, undefined, `${suffix} must be mounted`)
      const listened = []
      const res = { status: undefined,
        writeHead(status) { this.status = status },
        end() {},
        on(type, listener) { listened.push(type) } }
      // The asset routes answer before any await, so a bare call reaches the
      // guard; `/invoke` reads its body first and is driven the same way.
      const req = new EventEmitter()
      Object.assign(req, { method: suffix === '/invoke' ? 'POST' : 'GET', url: PANEL_BASE + suffix,
        headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
        socket: { remoteAddress: '127.0.0.1' } })
      void route.handler(req, res)
      if (suffix === '/invoke') {
        req.emit('data', Buffer.from(JSON.stringify({ channel: 'xd.state' })))
        req.emit('end')
      }
      assert.ok(listened.includes('error'),
        `${suffix} must install an error sink on the response it writes to`)
    }
  } finally { dispose() }
})

/**
 * A settings document cannot plant the config's prototype.
 *
 * `__proto__` is an own key of a JSON-parsed document but assigns the prototype
 * on a plain object, so a hand-edited settings file could shadow every field of
 * the config this plugin reads: a planted `{enabled: false}` turned the master
 * switch off without the document ever naming that field.
 */
test('a settings key named __proto__ cannot shadow the config', async () => {
  const activate = indexFixture()
  const state = activate({}, {})
  try {
    const planted = JSON.parse('{"__proto__":{"enabled":false},"sourceTrae":true}')
    const config = state.unwrapVolatileDeep(planted)
    assert.equal(config.enabled, undefined, 'the planted field must not shadow a real one')
    assert.equal(config.sourceTrae, true, 'the rest of the document still reads')
    assert.equal(Object.hasOwn(config, '__proto__'), true, 'the key stays an ordinary own property')
  } finally {
    await state.dispose()
  }
})
