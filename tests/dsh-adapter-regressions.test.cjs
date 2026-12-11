const assert = require('node:assert/strict')

const { test } = require('node:test')

const fs = require('node:fs')

const { EventEmitter } = require('node:events')

const { createRequire } = require('node:module')

const { LlmAdapter } = require('@deepseek-ai/dsh-llm')

const { SettingsForms } = require('@deepseek-ai/dsh-settings')

const { WebServer } = require('@deepseek-ai/dsh-host-webserver')

const { Service } = require('@deepseek-ai/cordis')

const path = require('node:path')

const vm = require('node:vm')

const ts = require('typescript')

const root = path.resolve(__dirname, '..')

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
    const state = { bridge: null, volatileListeners }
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
          return () => {}
        },
        registerConfigurableProviders() {
          return () => {}
        },
        registerModelDiscovery() { return () => {} },
      },
    }, config)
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
    modelSelection: { cn: { listedIds: ['m'], overrides: {
      m: { alias: 'custom', contextWindow: 8192 },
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

test('panel RPC rejects a remote peer spoofing local headers', async () => {
  const fixture = panelFixture()
  try {
    const response = await fixture.send('/invoke', {
      address: '192.0.2.20',
      headers: { origin: 'http://localhost:3000', 'x-forwarded-for': '127.0.0.1' },
      body: { channel: 'xd.setSource', payload: { source: 'workbuddy', enabled: false } },
    })
    assert.equal(response.status, 403)
    assert.deepEqual(fixture.calls, [])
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
