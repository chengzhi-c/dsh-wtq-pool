/**
 * Regressions for the settings-document and credential-expiry paths.
 *
 * Each case is stated as the observable the user or the panel sees.
 *
 * `src/host.ts` carries no type annotations of its own and is transpiled here
 * the way the other suites do it. The internals the cases need are appended to
 * the transpiled module after its own exports, so nothing about the shipped
 * module surface changes.
 */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { root, transpile } = require('./ts-loader.cjs')
const { startRegisteredService } = require('../src/pi-compat.ts')

test('a saved conversation mode loads as priority', async t => {
  const entry = loadHost({ settings: { enabled: false, distribution: 'sticky' } })
  t.after(async () => { await entry.stop(); entry.cleanup() })
  await entry.read('onLoad()')
  assert.equal((await entry.read('onPanelInvoke("xd.state")')).distribution, 'priority')
})

/**
 * Load `src/host.ts` in an isolated context.
 *
 * `settings` is the document the bridge starts with, `readFails` makes every
 * read reject (what a broken host RPC does), and `holdRead` keeps the next read
 * open so a case can land a save inside that window. The bridge is a stub, so
 * nothing here touches a real install.
 */
function loadHost(options = {}) {
  const temporary = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'dsh-reg-'))
  const logs = []
  let settingsDocument = options.settings ?? {}
  let readFails = false
  let gate = null
  let writeGate = null
  let controlledReads = null
  let readCount = 0
  const ownRequire = createRequire(path.join(root, 'src/host.ts'))
  const bridge = {
    getSettings: async () => {
      readCount += 1
      if (controlledReads !== null) {
        return await new Promise(resolve => controlledReads.push(resolve))
      }
      // Snapshot BEFORE the gate: a read issued before a save must answer with
      // the document as it stood then, which is the whole point of the race
      // case. Reading after the gate would hand back the newer document and make
      // the case pass for the wrong reason.
      const snapshot = { ...settingsDocument }
      if (gate !== null) await gate
      if (readFails) throw new Error('settings service unavailable')
      return snapshot
    },
    setSettings: async (patch) => {
      if (writeGate !== null) await writeGate
      settingsDocument = { ...settingsDocument, ...patch }
    },
    getDataPath: () => temporary,
    declareProviders: options.declareProviders ?? (() => ({ ok: true, changed: false })),
  }
  const { installPi } = ownRequire('./pi-compat.ts')
  installPi(bridge)
  const context = vm.createContext({
    require: (id) => (options.require && Object.prototype.hasOwnProperty.call(options.require, id) ? options.require[id] : ownRequire(id)),
    module: { exports: {} }, exports: {}, console: { log: (line) => logs.push(String(line)), warn: (line) => logs.push(String(line)), error: (line) => logs.push(String(line)) },
    AbortController, AbortSignal, fetch, setTimeout, clearTimeout, setInterval, clearInterval, URL, Buffer, process,
  })
  context.exports = context.module.exports
  // The internals under test are module-scope bindings, so they are published
  // alongside the module's own exports rather than reached by name.
  const internals = ['loadSettings', 'adoptHostSettings', 'saveSettings', 'mutateSettings', 'onHostSettingsChanged', 'onServiceStart', 'normalizeSelection', 'parseSelection',
    'parseKnownModelIds', 'mergeSelectionForPartialRoster',
    'orderSourceCredentials', 'traeClaimFor', 'gatewaySelectionFor', 'sourceDistribution',
    'sourceRosterFor', 'traeNativeOf', 'traeDeclarationModels', 'traeGateways',
    'qoderNativeOf', 'qoderDeclarationModels', 'qoderGateways',
    'creditReserves', 'isSelectableSourceModel', 'gatewayEnabledIds', 'sourceModelView', 'refreshAll']
  vm.runInContext(transpile(fs.readFileSync(path.join(root, 'src/host.ts'), 'utf8'))
    + `\nmodule.exports.__internals = { ${internals.join(', ')} }\n`
    + '\nmodule.exports.__settings = (next) => { settings = next }\n'
    + '\nmodule.exports.__readSettings = () => settings\n'
    + '\nmodule.exports.__setCorePool = (pool) => { core.pool = pool; core.client = {} }\n'
    + '\nmodule.exports.__start = () => { serviceStopped = false }\n', context)
  const internalsApi = context.module.exports.__internals
  return {
    logs, temporary, bridge,
    internals: internalsApi,
    setReadFails() { readFails = true },
    setDocument(value) { settingsDocument = value },
    getSettingsDocument: () => settingsDocument,
    /** Keep every later read pending until the returned release is called. */
    holdRead() {
      let release
      gate = new Promise((resolve) => { release = resolve })
      return release
    },
    /** Keep every later write pending until the returned release is called. */
    holdWrite() {
      let release
      writeGate = new Promise((resolve) => { release = resolve })
      return release
    },
    queueReads() {
      controlledReads = []
    },
    releaseRead(index, value) {
      controlledReads[index](value)
    },
    readCount() { return readCount },
    readSettings() { return context.module.exports.__readSettings() },
    setCorePool(pool) { context.module.exports.__setCorePool(pool) },
    start() { context.module.exports.__start() },
    stop() { return context.module.exports.onUnload() },
    read(expression) { return vm.runInContext(expression, context) },
    cleanup() { fs.rmSync(temporary, { recursive: true, force: true }) },
  }
}

test('retired account deletion stops before touching replacement settings and pool', async t => {
  for (const stage of ['delete', 'rescan', 'settings']) await t.test(stage, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    const entry = loadHost()
    t.after(() => entry.cleanup())
    entry.read(`serviceStopped = false;
      core.pool = { list: () => [{ id: 'same' }], storedIds: id => [id], ownsSignIn: () => true,
        removeOwnSignIn: async () => true, rescan: async () => [], clear() {}, applyConfig() {}, prefer() {} };
      statusDocument = async () => ({});`)
    const hold = async () => { entered.resolve(); await release.promise }
    const pool = entry.read('core.pool')
    const bridge = entry.bridge
    if (stage === 'settings') {
      const write = bridge.setSettings
      bridge.setSettings = async patch => { await write(patch); await hold() }
    } else {
      pool[stage === 'delete' ? 'removeOwnSignIn' : 'rescan'] = async () => { await hold(); return stage === 'delete' ? true : [] }
    }
    const pending = entry.read('onPanelInvoke')('xd.setAccountState', { region: 'cn', accountId: 'same', state: 'deleted' })
    const stopped = assert.rejects(pending, { code: 'STOPPED' })
    await entered.promise
    await entry.read('module.exports.onUnload()')
    const replacement = { disabledAccountIds: ['same', 'other'], creditReserves: { same: 70, other: 30 },
      preferredAccountIds: { cn: 'same', global: 'other' } }
    entry.setDocument(replacement)
    await entry.read('adoptHostSettings()')
    entry.read(`serviceStopped = false; globalThis.actions = [];
      core.pool = { rescan: async () => { actions.push('rescan'); return [] },
        applyConfig: () => actions.push('apply'), prefer: () => actions.push('prefer') };`)
    bridge.setSettings = async () => { entry.read('actions').push('settings-write') }
    bridge.setCreditReserve = async () => { entry.read('actions').push('reserve-write'); return replacement.creditReserves }
    release.resolve()
    await stopped
    assert.deepEqual(JSON.parse(JSON.stringify(entry.getSettingsDocument())), replacement)
    assert.deepEqual(Array.from(entry.read('actions')), [])
  })
})

test('a login write finishing after unload cannot rescan the retired pool', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const accounts = require('../src/accounts.ts')
  const entry = loadHost({ require: {
    './accounts': { ...accounts, writeOwnSignIn: async () => { entered.resolve(); await release.promise } },
    './login': { pollDeviceLogin: async () => ({ status: 'ok', signIn: { nickname: 'Fixture', region: 'cn' } }) },
  } })
  t.after(() => entry.cleanup())
  entry.read(`serviceStopped = false; dataPath = 'fixture'; globalThis.scans = 0;
    core.pool = { clear() {}, rescan: async () => { scans++; return [] } };
    deviceLogins.set('cn', { state: 'fixture', at: Date.now() });
    statusDocument = async () => ({});`)
  const pending = entry.read('onPanelInvoke')('xd.pollLogin', { realm: 'cn' })
  const stopped = assert.rejects(pending, { code: 'STOPPED' })
  await entered.promise
  await entry.read('module.exports.onUnload()')
  release.resolve()
  await stopped
  assert.equal(entry.read('scans'), 0)
})

test('account preference survives a competing panel choice while the former account is retired', async t => {
  for (const state of ['disabled', 'removed', 'deleted']) await t.test(state, async t => {
    const host = loadHost({ settings: { preferredAccountIds: { cn: 'old', global: 'other' } } })
    t.after(() => host.cleanup())
    host.read(`globalThis.pick = 'old'; core.pool = { list: () => [{ id: 'old' }, { id: 'new' }],
      storedIds: id => [id], applyConfig() {}, applyRemoved() {}, prefer: id => { pick = id },
      ownsSignIn: () => true, removeOwnSignIn: async () => true, rescan: async () => [] };
      statusDocument = async () => ({});`)
    await host.internals.adoptHostSettings()
    const invoke = host.read('onPanelInvoke')
    const write = host.bridge.setSettings
    let choose
    host.bridge.setSettings = async patch => {
      await write(patch)
      if ('removedAccounts' in patch) choose = invoke('xd.preferAccount', { region: 'cn', accountId: 'new' })
    }
    host.bridge.setCreditReserve = async () => {
      choose = invoke('xd.preferAccount', { region: 'cn', accountId: 'new' })
      return {}
    }
    await invoke('xd.setAccountState', { region: 'cn', accountId: 'old', state })
    await choose
    assert.deepEqual(JSON.parse(JSON.stringify(host.getSettingsDocument().preferredAccountIds)), { cn: 'new', global: 'other' })
    assert.equal(host.read('pick'), 'new')
  })
})

/**
 * A failed settings read must not be answered with an empty document.
 *
 * The settings service is a separate part of the host, so it fails for reasons
 * that have nothing to do with the user's file. The old code turned that failure
 * into `{}` and assigned it over this process's copy of the document; the
 * panel's save helpers spread that copy before writing the one key they are
 * responsible for, so the very next click made the loss permanent.
 */
test('a failed settings read keeps the last known document instead of wiping it', async () => {
  const host = loadHost({
    settings: {
      disabledAccountIds: ['account-one'],
      removedAccounts: [{ id: 'account-two', label: 'Two', region: 'cn' }],
      creditReserves: { 'account-three': 25 },
      modelSelection: { cn: { enabledModelIds: ['model-a'] } },
      preferredAccountIds: { cn: 'account-one' },
    },
  })
  try {
    assert.equal(await host.internals.adoptHostSettings(), true, 'the first read must land')
    host.setReadFails()
    assert.equal(await host.internals.adoptHostSettings(), false, 'a failed read must not be adopted')
    assert.match(host.logs.join('\n'), /could not read settings/)

    // What the panel does on one switch-off click: re-derive the list from the
    // document it holds, then write it back.
    await host.internals.saveSettings({ disabledAccountIds: ['account-one', 'account-four'] })
    const stored = host.getSettingsDocument()
    assert.deepEqual(stored.disabledAccountIds, ['account-one', 'account-four'])
    assert.deepEqual(stored.removedAccounts.map((row) => row.id), ['account-two'],
      'a removed account must not come back because a read failed')
    assert.equal(stored.creditReserves['account-three'], 25,
      'a credit floor must not be dropped because a read failed')
    assert.deepEqual(stored.preferredAccountIds, { cn: 'account-one' })
    assert.deepEqual(stored.modelSelection, { cn: { enabledModelIds: ['model-a'] } })
  } finally {
    host.cleanup()
  }
})

test('a cold settings failure recovers on the background retry', async t => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 0, data: { models: [] } }))
  const scan = t.mock.method(WorkBuddyAccountPool.prototype, 'scan')
  const published = []
  const host = loadHost({ declareProviders: rows => {
    published.push(rows.map(row => row.id)); return { ok: true, changed: true }
  } })
  t.after(async () => { await host.stop(); host.cleanup() })
  const authFile = path.join(host.temporary, 'auth.info')
  fs.writeFileSync(authFile, JSON.stringify({ auth: { domain: 'www.codebuddy.cn',
    accessToken: 'fixture', expiresAt: Date.now() + 86400000 }, account: { uin: '1234' } }))
  host.setDocument({ authFile, sourceWorkbuddy: true, sourceTrae: false, sourceQoder: false,
    disabledRegions: ['workbuddy:global'], autoCheckin: { enabled: false } })
  const read = host.bridge.getSettings
  let available = false, attempts = 0
  host.bridge.getSettings = () => {
    if (available) return read()
    if (++attempts % 2 === 1) throw new Error('volatile value unavailable')
    return null
  }
  host.read('reservePort = async () => 0')
  await host.read('module.exports.onLoad()')
  await startRegisteredService()
  const pending = await host.read('module.exports.onPanelInvoke')("xd.state", {})
  assert.equal(scan.mock.callCount(), 0)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(published.flat(), [])
  assert.deepEqual(JSON.parse(JSON.stringify(pending.sources)), { workbuddy: false, trae: false, qoder: false })
  available = true
  await t.waitFor(() => assert.ok(published.some(ids => ids.includes('wtqpool-cn'))), { timeout: 8000 })
  assert.ok(scan.mock.callCount() > 0)
  assert.deepEqual(Array.from(published.at(-1)), ['wtqpool-cn'])
})

test('rescan and doctor open only active edition files', async t => {
  const trae = require('../src/trae-discovery.ts')
  const qoder = require('../src/qoder-credentials.ts')
  const { qoderStorageCandidates } = require('../src/qoder-discovery.ts')
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 0, data: { models: [] } }))
  const host = loadHost({ settings: { sourceWorkbuddy: false, sourceTrae: true, sourceQoder: true,
    disabledRegions: ['trae:ai', 'qoder:global'], autoCheckin: { enabled: false } } })
  const previous = {}
  for (const key of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME']) {
    previous[key] = process.env[key]
    process.env[key] = host.temporary
  }
  t.mock.method(os, 'homedir', () => host.temporary)
  t.after(async () => {
    await host.stop()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    trae.resetTraeCredentialCache(); qoder.resetQoderCredentialCache()
    host.cleanup()
  })
  trae.resetTraeCredentialCache(); qoder.resetQoderCredentialCache()
  const buckets = new Map()
  for (const c of trae.traeStorageCandidates()) buckets.set(c.path, ['sg', 'solo-sg'].includes(c.edition) ? 'trae:ai' : 'trae:cn')
  for (const c of qoderStorageCandidates()) buckets.set(c.path, 'qoder:' + c.region)
  const opened = new Set(), read = fs.promises.readFile
  t.mock.method(fs.promises, 'readFile', async (file, ...args) => {
    if (buckets.has(file)) opened.add(buckets.get(file))
    return read(file, ...args)
  })
  host.read('reservePort = async () => 0')
  await host.read('module.exports.onLoad()')
  const invoke = host.read('module.exports.onPanelInvoke')
  for (const channel of ['xd.rescan', 'xd.doctor']) {
    opened.clear()
    await invoke(channel, {})
    assert.deepEqual([...opened].sort(), ['qoder:cn', 'trae:cn'], channel)
  }
  await invoke('xd.setRegionEnabled', { source: 'trae', region: 'cn', enabled: false })
  await invoke('xd.setRegionEnabled', { source: 'qoder', region: 'cn', enabled: false })
  opened.clear()
  const report = await invoke('xd.doctor', {})
  assert.deepEqual([...opened], [])
  for (const id of ['source-trae', 'source-qoder']) assert.equal(report.findings.find(row => row.id === id).ok, true)
})

/**
 * A host edit that raced a local save is re-read, not dropped with the stale
 * event payload.
 *
 * The host announces its stored document, and an announcement already in flight
 * when this process saves carries the pre-save copy. Dropping it left an edit
 * made in the host settings page unapplied until something else re-read the
 * file. The host's copy after the save is the merge of both.
 */
test('a host edit that raced a local save is re-read, not dropped', async () => {
  const host = loadHost({
    settings: {
      enabled: false, sourceWorkbuddy: false, sourceTrae: false, sourceQoder: false,
      cooldownSeconds: 60,
    },
  })
  try {
    await host.internals.adoptHostSettings()
    host.start()
    host.setCorePool({
      applyConfig: () => false, applyRemoved: () => {}, prefer: () => {},
      list: () => [], isDisabled: () => false, clear: () => {},
    })
    const release = host.holdWrite()
    const saving = host.internals.saveSettings({ showComposerPoints: true })
    // The host stored its own edit while the save was in flight. The event it
    // already sent carries the document from before the save.
    host.setDocument({ sourceTrae: false, cooldownSeconds: 120, showComposerPoints: true })
    const changed = host.internals.onHostSettingsChanged({ sourceTrae: false, cooldownSeconds: 120 })
    release()
    await saving
    await changed
    const current = host.readSettings()
    assert.equal(current.showComposerPoints, true, 'the local save must survive the host event')
    assert.equal(current.cooldownSeconds, 120, 'the host edit that raced the save must land too')
    for (const patch of [{ disabledRegions: ['workbuddy:cn'] }, { enabled: false }]) {
      host.read('growthRead = { rows: [] }')
      await host.internals.onHostSettingsChanged({ ...host.readSettings(), ...patch })
      assert.equal(host.read('growthRead'), null, 'host scope changes invalidate the growth read')
    }
  } finally {
    await host.stop()
    host.cleanup()
  }
})

/**
 * A save from a partial roster keeps what the page could not show.
 *
 * The panel cannot display a model the current roster read did not list, so it
 * cannot offer to keep or drop it. Treating its absence from the payload as a
 * deliberate removal wiped that model's tick and edits whenever the static
 * fallback stood in for a live list, or a source directory answered with fewer
 * rows than it would carry later.
 */
test('a save from a partial roster keeps the models the page did not show', async () => {
  const host = loadHost({
    settings: {
      modelSelection: {
        cn: {
          enabledModelIds: ['shown', 'hidden'],
          overrides: { shown: { contextWindow: 8000 }, hidden: { alias: 'Hidden' } },
        },
      },
    },
  })
  try {
    assert.equal(await host.internals.adoptHostSettings(), true)
    const prior = host.internals.gatewaySelectionFor('cn')
    // What the panel sends after the user cleared `shown`'s window edit and
    // unticked `hidden`, while only `shown` was on the page.
    const selection = host.internals.parseSelection({ enabledModelIds: ['shown'], overrides: {} })
    const merged = host.internals.mergeSelectionForPartialRoster(
      selection, prior, host.internals.parseKnownModelIds(['shown']))

    assert.deepEqual([...merged.enabledModelIds], ['shown', 'hidden'], 'the unseen model stays enabled')
    assert.equal(merged.overrides.hidden.alias, 'Hidden', 'and keeps its per-model edits')
    assert.equal(merged.overrides.shown, undefined, 'an edit cleared on the page is still removed')
    // An older panel sends no id list: its payload is the whole selection, so
    // nothing is carried over.
    assert.deepEqual(host.internals.mergeSelectionForPartialRoster(selection, prior, undefined), selection)
  } finally {
    host.cleanup()
  }
})

/**
 * A settings read that raced a local save is older than that save.
 *
 * A refresh pass reads the document and then awaits for seconds. A save landing
 * inside that window is by definition newer than the document the read returns,
 * so adopting it reverts the switch the user just flipped.
 */
test('a settings read that raced a save does not revert it', async () => {
  const host = loadHost({ settings: { sourceTrae: false } })
  try {
    const release = host.holdRead()
    const adopting = host.internals.adoptHostSettings()
    await host.internals.saveSettings({ sourceTrae: true })
    release()
    assert.equal(await adopting, false, 'an older read must not be adopted')
    assert.equal(host.getSettingsDocument().sourceTrae, true,
      'the switch the user flipped must not be reverted by an older read')

    // Control: a read that raced nothing is still adopted, so the guard above is
    // not simply refusing every read.
    host.setDocument({ sourceTrae: false })
    assert.equal(await host.internals.adoptHostSettings(), true)
    assert.equal(host.getSettingsDocument().sourceTrae, false)
  } finally {
    host.cleanup()
  }
})

test('overlapping settings reads keep the newest document', async () => {
  const host = loadHost()
  try {
    host.queueReads()
    const older = host.internals.adoptHostSettings()
    const newer = host.internals.adoptHostSettings()
    await new Promise((resolve) => setImmediate(resolve))
    host.releaseRead(1, { sourceTrae: true })
    host.releaseRead(0, { sourceTrae: false })
    assert.equal(await newer, true)
    assert.equal(await older, false)
    assert.equal(host.readSettings().sourceTrae, true)
  } finally {
    host.cleanup()
  }
})

test('an activation replaced while waiting for a write does not read settings', async () => {
  const host = loadHost()
  try {
    host.read(`
      loadGeneration = 1
      serviceStopped = false
      applySettingsToCore = () => {}
      syncDeclaration = () => ({ ok: true })
      startAccountWatch = () => {}
    `)
    host.queueReads()
    const release = host.holdWrite()
    const saving = host.internals.saveSettings({ sourceTrae: true })
    await new Promise((resolve) => setImmediate(resolve))
    const starting = host.internals.onServiceStart()
    await new Promise((resolve) => setImmediate(resolve))
    host.read('loadGeneration += 1')
    release()
    await saving
    await starting
    assert.equal(host.readCount(), 0)
  } finally {
    host.cleanup()
  }
})

test('a replacement load waits for an in-flight settings write', async () => {
  for (const start of ['module.exports.onLoad()', 'module.exports.__internals.onServiceStart()']) {
    const host = loadHost({
      settings: {
        enabled: false, sourceWorkbuddy: false, sourceTrae: false, sourceQoder: false,
        cooldownSeconds: 60,
      },
    })
    try {
      const release = host.holdWrite()
      const saving = host.internals.saveSettings({ cooldownSeconds: 120 })
      await new Promise((resolve) => setImmediate(resolve))
      if (start.includes('onServiceStart')) host.read('loadGeneration += 1')
      let loaded = false
      const loading = host.read(start).then(() => { loaded = true })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(loaded, false, `${start} must not read settings around the old write`)
      release()
      assert.equal(await saving, false, 'the retired activation still reports that its write did not commit')
      await loading
      assert.equal(host.readSettings().cooldownSeconds, 120,
        `${start} must read the host document after the old write lands`)
    } finally {
      await host.stop()
      host.cleanup()
    }
  }
})

/**
 * A model id of `__proto__` is an ordinary key in a JSON document.
 *
 * `JSON.parse` makes it an own property, but assigning it onto a plain object
 * with `map[id] = …` sets the prototype instead. Both the save and the immediate
 * read then reported success while nothing had been stored.
 */
test('a model id of __proto__ is stored and read back like any other', async () => {
  const host = loadHost()
  try {
    const parsed = host.internals.parseSelection(JSON.parse('{"overrides":{"__proto__":{"alias":"picked"},"model-b":{"alias":"b"}}}'))
    assert.notEqual(parsed, undefined)
    assert.equal(parsed.overrides['__proto__'].alias, 'picked')
    assert.equal(parsed.overrides['model-b'].alias, 'b')
    assert.equal(Object.getPrototypeOf(parsed.overrides), null)

    // The read-back path has to agree with the save path, or the override is
    // written and then silently invisible. The document goes through JSON on the
    // way in, exactly as a saved one does.
    host.setDocument({ modelSelection: { cn: JSON.parse(JSON.stringify(parsed)) } })
    await host.internals.adoptHostSettings()
    const normalized = host.internals.gatewaySelectionFor('cn')
    assert.equal(normalized.overrides['__proto__'].alias, 'picked',
      'a stored __proto__ override must read back')
  } finally {
    host.cleanup()
  }
})

/**
 * An expiry past `Date`'s range must not fail the whole panel document.
 *
 * `xd.state` formats each row's expiry with `toISOString()`, which throws for a
 * timestamp outside `Date`'s range. A hand-edited or upstream-garbled sentinel
 * (1e15, 1e16) is exactly that, and one bad row would take the entire panel down
 * instead of the one field.
 */
test('an absurd stored expiry cannot fail the panel document', () => {
  // The control first: this is the value that throws at the format site.
  assert.throws(() => new Date(1e16).toISOString(), RangeError)
  const { parseWorkBuddyAuth } = require('../src/accounts.ts')
  const absurd = parseWorkBuddyAuth(JSON.stringify({ auth: { accessToken: 'test-token', expiresAt: 1e16 } }), 'fixture')
  assert.equal(absurd.expiresAtMs, 0, 'an expiry past 2100 must read as "no expiry"')
  const real = parseWorkBuddyAuth(JSON.stringify({ auth: { accessToken: 'test-token', expiresAt: 1893456000 } }), 'fixture')
  assert.equal(real.expiresAtMs, 1893456000 * 1000, 'a real expiry must still be read')
})

/**
 * A refreshed token's expiry is bounded the same way a stored one is.
 *
 * `expiresIn` comes from the vendor's answer, so it is not trusted input either.
 * A garbled one stored a timestamp past `Date`'s range, which is the same
 * `toISOString()` failure reached by a live refresh rather than a file on disk.
 */
test('a garbled token lifetime from a refresh cannot store an out-of-range expiry', async () => {
  const temporary = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'dsh-refresh-'))
  try {
    const authDir = path.join(temporary, 'auth')
    fs.mkdirSync(authDir)
    // Expired, with a refresh token: that is what makes the pool refresh it.
    fs.writeFileSync(path.join(authDir, 'workbuddy-desktop.info'), JSON.stringify({
      auth: { accessToken: 'old-token', refreshToken: 'refresh-token', expiresAt: 1, domain: '' },
      account: { uin: 'refresh-fixture' },
    }))
    const { WorkBuddyAccountPool } = require('../src/accounts.ts')
    for (const [expiresInSec, label] of [[1e300, 'absurd'], [Infinity, 'infinite'], [3600, 'real']]) {
      const pool = new WorkBuddyAccountPool({
        authDirs: [authDir],
        client: { refreshToken: async () => ({ accessToken: 'new-token', expiresInSec }) },
      })
      await pool.scan()
      const account = pool.list()[0]
      assert.notEqual(account, undefined, `${label}: the fixture sign-in must be picked up`)
      assert.equal(await pool.refreshAccount(account.id), true, `${label}: the token must be refreshed`)
      const at = pool.list()[0].credential.expiresAtMs
      assert.equal(Number.isFinite(at), true, `${label}: a refreshed expiry must be a usable number`)
      assert.equal(at > Date.now(), true, `${label}: a refreshed token must read as fresh`)
      assert.doesNotThrow(() => new Date(at).toISOString(), `${label}: the panel must be able to format it`)
      if (label === 'real') {
        assert.equal(Math.abs(at - (Date.now() + 3600 * 1000)) < 10_000, true)
      } else {
        assert.equal(at <= 4_102_444_800_000, true, `${label}: the expiry must stay inside Date's range`)
      }
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
})

/**
 * A stopped check-in program is not a check-in to claim.
 *
 * The panel disables its button on the same flag, so the batch has to agree:
 * sending the mutation and counting the refusal against an account that is
 * simply not enrolled reports a failure the user cannot act on.
 */
test('a check-in whose program is off is skipped, not claimed', async () => {
  const calls = []
  const host = loadHost({
    require: {
      './trae-upstream': {
        TRAE_CHECKIN_DEVICE_CLAIMED: 9095,
        TraeSoloUpstreamClient: class {
          async fetchCheckinStatus() { calls.push('status'); return { code: 0, enable: false } }
          async claimCheckin() { calls.push('claim'); return { code: 0 } }
        },
      },
    },
  })
  try {
    const outcome = await host.internals.traeClaimFor(
      { accessToken: 't', userId: 'u', accountName: 'n', edition: 'cn', expiresAtMs: 0 }, [])
    assert.equal(outcome.outcome, 'skipped', 'an account with the program off must be skipped')
    assert.deepEqual(calls, ['status'], 'no claim may be sent for an account that is not enrolled')
  } finally {
    host.cleanup()
  }
})

/**
 * A Trae model's credit rate has to reach the panel, not stop at the parser.
 *
 * The directory states each model's effective (post-discount) rate and the
 * client already parsed it, but the pool's own model view never carried it
 * across - so a Trae row showed no cost while the IDE showed 0.79x for the same
 * model, and comparing cost between the two sources was impossible. The rate is
 * the observable here: what the panel's cost chip reads, and what the
 * declaration names the model by.
 */
test('a Trae model that states a credit rate carries it to the panel', () => {
  const host = loadHost()
  try {
    // The shape the directory reader produces: `creditMultiplier` only when the
    // row stated one, so the second model stands for the rows that state none.
    host.internals.traeGateways.set('cn', {
      gateway: {
        models: () => [
          { id: 'doubao-seed-evolving', name: 'Doubao Seed Evolving', contextWindow: 256000, maxTokens: 32000, creditMultiplier: 0.79, requiredPlans: ['Pro', 'Ultra'] },
          { id: 'kimi-k3', name: 'Kimi K3', contextWindow: 256000, maxTokens: 32000 },
        ],
      },
    })

    const roster = host.internals.sourceRosterFor(
      'trae:cn', host.internals.traeGateways.get('cn').gateway.models(), host.internals.traeNativeOf)
    const rated = [...roster].find((row) => row.id === 'doubao-seed-evolving')
    const unrated = [...roster].find((row) => row.id === 'kimi-k3')
    assert.equal(rated.multiplier, 0.79,
      'a model the directory prices must reach the panel with that price')
    assert.deepEqual(Array.from(rated.requiredPlans || []), ['Pro', 'Ultra'])
    assert.equal(unrated.multiplier, undefined,
      'a model the directory does not price must stay unlabelled, not read as free')

    // The same value on the published declaration, which is the name the host's
    // model picker shows. It has to match what a WorkBuddy row reads as.
    const declared = [...host.internals.traeDeclarationModels('cn')]
    const row = declared.find((model) => model.id === 'doubao-seed-evolving')
    assert.equal(row.name, 'Doubao Seed Evolving · x0.79',
      'the picker must show the same cost suffix for a Trae model as for a WorkBuddy one')
  } finally {
    host.cleanup()
  }
})

test('a stale composer selection cannot switch accounts after DSH refuses the model registration', async () => {
  let registered = true
  const host = loadHost({ settings: { showComposerPoints: true, sourceWorkbuddy: false, sourceQoder: false,
    disabledRegions: ['trae:ai'], preferredSourceAccounts: { 'trae:cn': { id: 'first' } } },
    declareProviders: () => ({ ok: registered, changed: registered }) })
  try {
    await host.internals.adoptHostSettings()
    const model = { id: 'fixture-model', name: 'Fixture' }
    host.internals.traeGateways.set('cn', { gateway: { models: () => [model] } })
    host.read(`traeAccountRows = ['first', 'second'].map(id => ({ id, label: id, region: 'cn' }))`)
    const publish = host.read('syncDeclaration'), invoke = host.read('onPanelInvoke')
    const selection = { provider: 'wtqpool-trae-cn', model: model.id, source: 'trae', region: 'cn', accountId: 'second' }
    assert.equal(publish().ok, true)
    assert.equal((await invoke('xd.composerPoints', selection)).label, 'first')

    registered = false
    model.name = 'Updated fixture'
    assert.equal(publish().ok, false)
    const points = await invoke('xd.composerPoints', selection)
    const clicked = await invoke('xd.composerPrefer', selection)
    assert.deepEqual([points.show, clicked.saved === true, host.getSettingsDocument().preferredSourceAccounts['trae:cn'].id],
      [false, false, 'first'])

    registered = true
    assert.equal(publish().ok, true)
    assert.equal((await invoke('xd.composerPrefer', selection)).label, 'second')
    host.internals.traeGateways.delete('cn')
    assert.equal(publish().ok, true)
    assert.equal((await invoke('xd.composerPoints', selection)).label, 'second',
      'the host retained this model while its gateway was warming')
    await host.stop()
    assert.equal((await invoke('xd.composerPoints', selection)).show, false, 'an unloaded registration is gone')
  } finally { host.cleanup() }
})

/**
 * A default thinking level saved for a Trae or Qoder model has to be published.
 *
 * The panel stores it per model, and the host applies a declaration's
 * `defaultThinkingLevel` to requests that name no effort. The source
 * declarations never carried the field, so picking one of those models fell
 * back to the catalog's own default while the saved setting read as accepted.
 */
test('a saved source default thinking level reaches the declaration', () => {
  const host = loadHost()
  try {
    host.read('settings = ' + JSON.stringify({
      modelSelection: {
        'trae:cn': { overrides: { 'kimi-k3': { defaultThinkingLevel: 'high' } } },
        'qoder:cn': { overrides: { gmodel: { defaultThinkingLevel: 'max' } } },
      },
    }))
    host.internals.traeGateways.set('cn', {
      gateway: {
        models: () => [{
          id: 'kimi-k3', name: 'Kimi K3', contextWindow: 256000, maxTokens: 32000,
          reasoning: { supported: ['off', 'low', 'high'], defaultEffort: 'low' },
        }],
      },
    })
    const trae = host.internals.traeDeclarationModels('cn')
    assert.equal(trae[0].defaultThinkingLevel, 'high',
      'the Trae default the panel saved must be the one the host applies')

    host.internals.qoderGateways.set('cn', {
      gateway: {
        models: () => [{
          id: 'gmodel', name: 'GLM-5.3', contextWindow: 1000000, maxInputTokens: 180000,
          supportsImages: true, effortLevels: ['low', 'high', 'max'], defaultEffort: 'high', alwaysThinking: true,
        }],
      },
    })
    const qoder = host.internals.qoderDeclarationModels('cn')
    assert.equal(qoder[0].defaultThinkingLevel, 'max',
      'and the Qoder default must reach its declaration too')
  } finally {
    host.cleanup()
  }
})

/**
 * Trae lists its own helper slots in the same directory as the models, and it
 * suffixes some of them over time (`fast_apply_new`). A name-equality filter let
 * the suffixed ones through, so the picker offered a row that answers nothing.
 * The prefix match has to drop the variants and keep a real model.
 */
test('a Trae helper slot with a variant suffix is not offered as a model', () => {
  const host = loadHost()
  try {
    host.internals.traeGateways.set('cn', {
      gateway: {
        models: () => [
          { id: 'fast_apply_new', name: 'Fast Apply', contextWindow: 128000, maxTokens: 16000 },
          { id: 'title_generation_v2', name: 'Title Generation', contextWindow: 128000, maxTokens: 16000 },
          { id: 'summary', name: 'Summary', contextWindow: 128000, maxTokens: 16000 },
          { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 128000, maxTokens: 16000 },
        ],
      },
    })

    const ids = [...host.internals.sourceRosterFor(
      'trae:cn', host.internals.traeGateways.get('cn').gateway.models(), host.internals.traeNativeOf,
    )].map((row) => row.id)
    assert.deepEqual(ids, ['deepseek-v4.1-flash'],
      'only the real model survives the helper-slot filter')
  } finally {
    host.cleanup()
  }
})

/**
 * Two dictionary writes in flight at once both survive.
 *
 * A dictionary-shaped setting is read as a whole, edited and written back as a
 * whole. The panel's channels used to do that read before they wrote, so two
 * overlapping calls had the second overwrite the first with the stale copy it
 * had read, and the panel answered success for a change that was already gone.
 * The write queue makes the read part of the same serialised step.
 */
test('two overlapping dictionary writes both survive', async () => {
  const host = loadHost({ settings: { creditReserves: {}, modelSelection: {} } })
  try {
    await host.internals.adoptHostSettings()
    // Both start before either finishes: the second must see what the first
    // stored rather than the document it read at the same moment.
    const [first, second] = await Promise.all([
      host.internals.mutateSettings('creditReserves', (current) => ({ ...(current ?? {}), 'account-a': 10 })),
      host.internals.mutateSettings('creditReserves', (current) => ({ ...(current ?? {}), 'account-b': 20 })),
    ])
    assert.equal(first, true)
    assert.equal(second, true)
    assert.deepEqual(host.getSettingsDocument().creditReserves, { 'account-a': 10, 'account-b': 20 },
      'both edits must be present; the second must not have overwritten the first')
  } finally { host.cleanup() }
})

/**
 * A write picks up what the host stored while it was waiting in the queue.
 *
 * The host's own settings dialog writes the same document the panel does. A
 * queued write that re-reads before it edits keeps that edit; one that trusted
 * the copy it read when the click happened would write it back out.
 */
test('a queued write sees the edit the host made while it waited', async () => {
  const host = loadHost({ settings: { creditReserves: { 'account-a': 5 } } })
  try {
    await host.internals.adoptHostSettings()
    const release = host.holdRead()
    const queued = host.internals.mutateSettings('creditReserves', (current) => ({ ...(current ?? {}), 'account-b': 20 }))
    // The host lands its own edit while the queued write is still waiting.
    host.setDocument({ creditReserves: { 'account-a': 99 } })
    release()
    assert.equal(await queued, true)
    assert.deepEqual(host.getSettingsDocument().creditReserves, { 'account-a': 99, 'account-b': 20 },
      'the host edit must survive alongside the queued one')
  } finally { host.cleanup() }
})

test('a dictionary write that loses a settings read race does not overwrite the host value', async () => {
  const host = loadHost({ settings: { creditReserves: { persisted: 1 } } })
  try {
    assert.equal(await host.internals.adoptHostSettings(), true)
    host.queueReads()
    const queued = host.internals.mutateSettings(
      'creditReserves',
      (current) => ({ ...(current ?? {}), mine: 2 }),
    )
    await new Promise((resolve) => setImmediate(resolve))
    const newest = host.internals.adoptHostSettings()
    await new Promise((resolve) => setImmediate(resolve))

    // The queued mutation gets an older read while a newer host read is still
    // pending. It must not edit the stale document and commit it first.
    host.releaseRead(0, { creditReserves: { persisted: 1 } })
    await new Promise((resolve) => setImmediate(resolve))
    host.releaseRead(2, { creditReserves: { host: 99 } })
    assert.equal(await queued, true)
    host.releaseRead(1, { creditReserves: { host: 99 } })
    await newest

    assert.deepEqual(host.getSettingsDocument().creditReserves, { host: 99, mine: 2 },
      'the mutation must merge into the host value it retried to read')
  } finally { host.cleanup() }
})

/**
 * The host bounds the panel's save path already enforces are applied on the way
 * in too.
 *
 * A hand-edited or legacy settings document can carry a figure no save could
 * have produced. The read path used to fold those in verbatim: an unbounded
 * credit floor parked an account for good, an out-of-range token budget made the
 * host reject the whole provider declaration, and a stored model id longer than
 * the declaration can publish named a row nothing could route to.
 */
test('a hand-edited settings document is held to the bounds the panel saves against', async () => {
  const host = loadHost({
    settings: {
      creditReserves: { 'account-a': 1e308, 'account-b': 25 },
      modelSelection: {
        'trae:cn': { overrides: { 'model-a': { contextWindow: 1e20, maxOutputTokens: 1e20 } } },
        // The window raised to the Max tier: the declaration then states that tier's
        // smaller budget, which is exactly where the two figures used to diverge.
        'trae:ai': { overrides: { 'model-b': { contextWindow: 1000000 } } },
      },
    },
  })
  try {
    assert.equal(await host.internals.adoptHostSettings(), true)
    const floors = host.internals.creditReserves()
    assert.equal(floors['account-a'], 1e9, 'a floor past the ceiling the panel enforces is clamped')
    assert.equal(floors['account-b'], 25, 'a floor inside the ceiling is kept')

    const view = host.internals.sourceModelView('trae:cn', { id: 'model-a' },
      { contextWindow: 128000, maxTokens: 32000, supportsImages: false })
    assert.equal(view.contextWindow, 128000, 'the stored context window is clamped to what the model accepts')
    assert.equal(view.maxOutputTokens, 32000, 'the stored output limit is clamped to what the model accepts')

    // The editor's default-tier ceiling is the default tier's budget, not the one
    // for the window a stored override happens to name. Filling it with the
    // window-dependent figure made the field report the Max tier's smaller budget
    // while the draft was back on the default window.
    const raised = host.internals.sourceModelView('trae:ai', { id: 'model-b' },
      { contextWindow: 200000, maxTokens: 32000, maxTokensAtCeiling: 16000, maxContextWindow: 1000000, supportsImages: false })
    assert.equal(raised.contextWindow, 1000000, 'the stored window reaches the Max tier')
    assert.equal(raised.maxOutputTokens, 16000, 'and the declaration states that tier\'s budget')
    assert.equal(raised.nativeMaxOutputTokens, 32000, 'the default-tier ceiling stays at 32000')
    assert.equal(raised.maxOutputAtCeiling, 16000, 'and the raised tier states its own')

    assert.equal(host.internals.parseSelection({ enabledModelIds: ['x'.repeat(300)] }), undefined,
      'an id longer than the declaration can publish is refused rather than stored')
    const ids = Array.from({ length: 600 }, (_, index) => `model-${index}`)
    assert.equal(host.internals.parseSelection({ enabledModelIds: ids }).enabledModelIds.length, 512,
      'an untrusted id list is capped to what a gateway can publish')
    const overrides = Object.fromEntries(ids.map((id) => [id, { alias: 'alias' }]))
    assert.equal(host.internals.parseSelection({ overrides }), undefined,
      'an untrusted override map is capped on the same term as the id list')
  } finally { host.cleanup() }
})

/**
 * An empty model list disables every model for a vendor gateway too, and an
 * alias the user chose is never read as a placeholder catalog name.
 *
 * `enabledModelIds: []` means "disable everything" for the WorkBuddy catalog,
 * and the panel refuses to save it; for Trae and Qoder the same stored list used
 * to be read as unset, so the two settings with one meaning behaved oppositely.
 * Separately, the placeholder test was fed the display name, so an alias made
 * only of punctuation deleted the model from the roster, the picker and the
 * declaration.
 */
test('an empty model list disables every model, and a punctuation alias keeps its model', async () => {
  const host = loadHost({ settings: { modelSelection: { 'trae:cn': { enabledModelIds: [] } } } })
  try {
    assert.equal(await host.internals.adoptHostSettings(), true)
    assert.equal(host.internals.gatewayEnabledIds('trae:cn', ['model-a']).size, 0,
      'an empty list disables every model rather than publishing all of them')
    assert.equal(host.internals.gatewayEnabledIds('trae:us', ['model-a']), null,
      'an absent list still publishes everything')
    assert.equal(host.internals.isSelectableSourceModel('qoder', { id: 'm-1', name: '★', nativeName: 'qmodel' }), true,
      'an alias made only of punctuation must not delete the model')
    assert.equal(host.internals.isSelectableSourceModel('qoder', { id: 'm-1', name: '—', nativeName: '—' }), false,
      'a catalog name with nothing to show is still dropped')
  } finally { host.cleanup() }
})

async function loadTraeDirectory(t, directory, selection = {}) {
  let providers
  const host = loadHost({
    settings: {
      sourceWorkbuddy: false, sourceQoder: false, disabledRegions: ['trae:ai'],
      modelSelection: { 'trae:cn': selection },
    },
    declareProviders(rows) { providers = rows; return { ok: true, changed: true } },
  })
  t.after(async () => { await host.stop(); host.cleanup() })
  host.read('factory => { createTraeRuntime = factory }')(async region => ({
    source: 'trae', region, baseUrl: 'http://127.0.0.1:1',
    gateway: { models: () => directory, port: () => 1, close() {} },
  }))
  const plugin = host.read('module.exports')
  await plugin.onLoad()
  return {
    host, invoke: plugin.onPanelInvoke,
    models: () => Array.from(providers.find(row => row.id === 'wtqpool-trae-cn')?.models ?? []),
  }
}

test('saving only an alias keeps following the full catalog when the partial roster grows', async t => {
  const directory = [{ id: 'shown' }]
  const { host, invoke, models } = await loadTraeDirectory(t, directory)
  await invoke('xd.saveModels', { gateway: 'trae:cn', knownModelIds: ['shown'],
    selection: { enabledModelIds: ['shown'], overrides: { shown: { alias: 'My model' } } } })
  const stored = host.getSettingsDocument().modelSelection['trae:cn']
  assert.equal(stored.overrides.shown.alias, 'My model')
  directory.push({ id: 'new' })
  await startRegisteredService()
  assert.deepEqual(models().map(row => row.name), ['My model', 'new'])
  assert.equal(stored.enabledModelIds, undefined)
  await invoke('xd.saveModels', { gateway: 'trae:cn', knownModelIds: ['shown', 'new'], selection: { enabledModelIds: ['shown'] } })
  assert.deepEqual(models().map(row => row.id), ['shown'], 'an explicit subset stays selected')
})

test('the published Trae roster follows the visible selection when a saved model becomes a helper', async t => {
  const directory = [{ id: 'summary', name: 'Summary' }, { id: 'model-a', name: 'Model A' }]
  const { host, invoke, models } = await loadTraeDirectory(t, directory, { enabledModelIds: ['summary'] })
  const editor = (await invoke('xd.state')).trae.gateways[0]
  assert.deepEqual(Array.from(editor.roster, row => row.id), ['model-a'])
  assert.equal(editor.selection.enabledModelIds, undefined)
  assert.deepEqual(models().map(row => row.id), ['model-a'])
  host.setDocument({ ...host.getSettingsDocument(), modelSelection: { 'trae:cn': { enabledModelIds: [] } } })
  await startRegisteredService()
  assert.deepEqual(models(), [], 'an explicitly empty selection still disables every model')
})

test('service start releases the listening WorkBuddy gateway and schedules when settings changed to disabled', async t => {
  const { createConnection } = require('node:net')
  const { once } = require('node:events')
  const host = loadHost()
  t.after(async () => { await host.stop(); host.cleanup() })
  const auth = path.join(host.temporary, 'empty-auth')
  fs.mkdirSync(auth)
  const initial = { enabled: true, authFile: path.join(auth, 'fixture.info'), sourceTrae: false,
    sourceQoder: false, disabledRegions: ['workbuddy:global'], autoCheckin: { enabled: true } }
  host.setDocument(initial)
  host.read('reservePort = async () => 0')
  await host.read('module.exports.onLoad()')
  await startRegisteredService()
  const port = Number(new URL(host.read('runtimes.get("cn").baseUrl')).port)
  async function connect() {
    const socket = createConnection({ host: '127.0.0.1', port })
    try { await once(socket, 'connect') } finally { socket.destroy() }
  }
  const schedules = () => ({
    checkin: host.read('autoCheckinTimer !== null'),
    watch: host.read('accountWatchTimer !== null'),
  })
  await connect()
  assert.deepEqual(schedules(), { checkin: true, watch: true })
  host.setDocument({ ...initial, enabled: false })
  await startRegisteredService()
  await assert.rejects(connect(), { code: 'ECONNREFUSED' })
  assert.deepEqual(schedules(), { checkin: false, watch: false })
})

test('refreshing disabled WorkBuddy regions does not discover or archive sign-ins', async (t) => {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  for (const settings of [
    { sourceWorkbuddy: false },
    { sourceWorkbuddy: true, disabledRegions: ['workbuddy:cn', 'workbuddy:global'] },
  ]) {
    await t.test(settings.sourceWorkbuddy ? 'both regions parked' : 'source disabled', async () => {
      const host = loadHost()
      const auth = path.join(host.temporary, 'auth')
      const data = path.join(host.temporary, 'data')
      fs.mkdirSync(auth)
      fs.writeFileSync(path.join(auth, 'fixture.info'), JSON.stringify({
        auth: { accessToken: 'fixture-token', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3600000 },
        account: { uin: 'fixture-off', nickname: 'Fixture' },
      }))
      host.setDocument({
        enabled: true, sourceTrae: false, sourceQoder: false, autoCheckin: { enabled: false },
        authFile: path.join(auth, 'fixture.info'), ...settings,
      })
      const pool = new WorkBuddyAccountPool({ authDirs: [auth], dataPath: () => data })
      host.setCorePool(pool)
      host.start()
      try {
        await host.internals.refreshAll('test', true)
        assert.deepEqual({
          accounts: pool.list().length,
          archived: fs.existsSync(path.join(data, 'credentials-archive.json')),
        }, { accounts: 0, archived: false })
      } finally {
        await host.stop()
        host.cleanup()
      }
    })
  }
})

test('source probes stop pending identity and usage requests when their region or activation stops', async t => {
  for (const [source, region, action] of [
    ['trae', 'cn', 'disable'], ['trae', 'ai', 'disable'], ['qoder', 'cn', 'disable'],
    ['qoder', 'cn', 'stop'], ['qoder', 'cn', 'reload'],
  ]) await t.test(source + ':' + region + ':' + action, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    const requests = []
    const fetchImpl = async (url, { signal }) => {
      signal.throwIfAborted()
      requests.push(new URL(url).pathname)
      entered.resolve()
      await release.promise
      signal.throwIfAborted()
      throw new Error('fixture usage unavailable')
    }
    const identity = async () => {
      entered.resolve(); await release.promise
      return { machineId: 'fixture', deviceId: 'fixture', platform: 'win32' }
    }
    const upstream = require('../src/' + (source === 'trae' ? 'trae-upstream' : 'qoder-client') + '.ts')
    class Client extends upstream[(source === 'trae' ? 'TraeSoloUpstreamClient' : 'QoderUpstreamClient')] {
      constructor(options) { super({ ...options, fetchImpl, identity }) }
    }
    const settings = { sourceWorkbuddy: false, sourceTrae: source === 'trae', sourceQoder: source === 'qoder' }
    const entry = loadHost({ settings, require: { [('./' + (source === 'trae' ? 'trae-upstream' : 'qoder-client'))]: { ...upstream, [(source === 'trae' ? 'TraeSoloUpstreamClient' : 'QoderUpstreamClient')]: Client } } })
    t.after(() => entry.cleanup())
    await entry.read('adoptHostSettings()')
    const credential = { edition: region === 'cn' ? 'cn' : 'sg', region, source: 'desktop',
      userId: 'fixture', userID: 'fixture', accessToken: 'fixture-token', token: 'fixture-token' }
    const probe = entry.read('refreshSourceRow')(source, credential, { id: 'fixture', region }, () => true)
    let reload, finishReload
    try {
      await entered.promise
      if (action === 'stop') await entry.stop()
      else if (action === 'reload') {
        const loading = Promise.withResolvers()
        finishReload = Promise.withResolvers()
        entry.bridge.getSettings = () => { loading.resolve(); return finishReload.promise }
        reload = entry.read('onLoad()')
        await loading.promise
      } else {
        entry.setDocument({ ...settings, disabledRegions: [source + ':' + region] })
        await entry.read('adoptHostSettings()')
      }
    } finally { release.resolve() }
    await probe
    if (reload) {
      await entry.stop()
      finishReload.resolve(settings)
      await reload
    }
    assert.deepEqual(requests, source === 'qoder' ? ['/sash/api/v2/me/usage'] : [])
  })
})

for (const source of ['trae', 'qoder']) {
  test(`access scope retires a pending ${source} refresh across source and region switches`, async t => {
    for (const channel of ['xd.setSource', 'xd.setRegionEnabled']) await t.test(channel, async t => {
      let pending, entered
      const calls = []
      const credential = { edition: 'cn', region: 'cn', source: 'desktop', name: 'fixture', userId: 'a', userID: 'a' }
      const result = { credentials: [credential], failures: [] }
      const discover = async () => { entered.resolve(); return pending ? pending.promise : result }
      class TraeClient {
        async fetchCheckinStatus() { calls.push('status'); return {} }
        async fetchUsageSummary() { calls.push('usage'); return { packs: [] } }
      }
      class QoderClient {
        async fetchUsage() { calls.push('usage'); return { dedicatedPackages: [] } }
      }
      const entry = loadHost({ settings: { sourceWorkbuddy: false, sourceTrae: source === 'trae', sourceQoder: source === 'qoder' }, require: {
        './trae-discovery': { ...require('../src/trae-discovery.ts'), discoverTraeCredentials: discover },
        './qoder-credentials': { ...require('../src/qoder-credentials.ts'), discoverQoderCredentials: discover },
        './trae-upstream': { ...require('../src/trae-upstream.ts'), TraeSoloUpstreamClient: TraeClient },
        './qoder-client': { ...require('../src/qoder-client.ts'), QoderUpstreamClient: QoderClient },
      } })
      t.after(() => entry.cleanup())
      entry.read(`serviceStopped = false; core.pool = { applyConfig() {}, applyRemoved() {}, prefer() {}, clear() {} };
        scheduleRefresh = startAccountWatch = applyAutoCheckin = () => {};
        reconcileTraeGateways = reconcileQoderGateways = refreshAll = async () => {};
        statusDocument = async () => ({});`)
      await entry.read('adoptHostSettings()')
      const toggle = enabled => entry.read('onPanelInvoke')(channel, { source, region: 'cn', enabled })
      for (const restoreBeforeRelease of [false, true]) {
        pending = Promise.withResolvers()
        entered = Promise.withResolvers()
        // The first discovery pauses, while the next refresh may run normally.
        const old = entry.read('refreshSourceAccounts(loadGeneration)')
        await entered.promise
        await toggle(false)
        if (restoreBeforeRelease) await toggle(true)
        pending.resolve(result)
        pending = null
        await old
        assert.deepEqual(calls, [], 'retired discovery must issue zero queries')
        if (!restoreBeforeRelease) await toggle(true)
        await entry.read('refreshSourceAccounts(loadGeneration)')
        assert.deepEqual(calls.splice(0), source === 'trae' ? ['status', 'usage'] : ['usage'])
        assert.equal(entry.read(`${source}AccountRows.length`), 1)
      }
    })
  })
}
