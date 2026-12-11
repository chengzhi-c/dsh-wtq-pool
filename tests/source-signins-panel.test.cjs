const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { transpile } = require('./ts-loader.cjs')

async function host(t, source) {
  const dir = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'source-panel-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const dsh = !fs.existsSync(path.join(__dirname, '../main.js'))
  const entry = path.resolve(__dirname, dsh ? '../src/host.ts' : '../main.js')
  const ownRequire = createRequire(entry)
  const modulePath = name => (dsh ? './' : './lib/') + name
  const local = { value: [] }
  let settings = { sourceTrae: source === 'trae', sourceQoder: source === 'qoder', sourceWorkbuddy: false }
  const settingsHost = { getSettings: () => settings, setSettings: patch => { settings = { ...settings, ...patch } } }
  let pollResult
  const actual = name => ownRequire(modulePath(name) + (dsh ? '.ts' : ''))
  const overrides = {
    [modulePath('trae-discovery')]: { ...actual('trae-discovery'), discoverTraeCredentials: async () => ({ credentials: local.value, failures: [] }) },
    [modulePath('qoder-credentials')]: { ...actual('qoder-credentials'), discoverQoderCredentials: async () => ({ credentials: local.value, failures: [] }) },
    [modulePath('source-login')]: { ...actual('source-login'), pollQoderLogin: async () => pollResult },
  }
  if (dsh) ownRequire('./pi-compat.ts').installPi(settingsHost)
  const context = vm.createContext({
    require: name => overrides[name] ?? ownRequire(name), module: { exports: {} }, __dirname,
    pi: { plugin: settingsHost }, console: { log() {} }, AbortController, AbortSignal, fetch,
    setTimeout, clearTimeout, setInterval, clearInterval,
  })
  context.exports = context.module.exports
  const text = fs.readFileSync(entry, 'utf8')
  vm.runInContext(dsh ? transpile(text) : text, context)
  vm.runInContext(`serviceStopped = false; loadGeneration = 1; dataPath = ${JSON.stringify(dir)}`, context)
  context.delay = async () => {}
  context.traeRowProbe = context.qoderRowProbe = async () => ({})
  context.refreshAll = () => context.refreshSourceAccounts(1)
  context.statusDocument = async () => vm.runInContext('({ trae: { accounts: traeAccountRows }, qoder: { accounts: qoderAccountRows } })', context)
  await context.adoptHostSettings()
  return { context, local, dir, poll: value => { pollResult = value } }
}
const qoder = id => ({ region: 'cn', userID: id, name: id, email: '', token: `private-${id}`, expiresAtMs: Date.now() + 3_600_000 })
const trae = id => ({ userId: id, edition: 'cn', source: 'desktop', accountName: id, host: 'https://api.trae.cn', accessToken: `private-${id}`, expiresAtMs: Date.now() + 3_600_000 })

test('WorkBuddy international accounts cannot use the CN check-in action', async t => {
  const { context } = await host(t, 'workbuddy')
  context.checkinFixture = {
    id: 'global-account',
    credential: { domain: 'www.workbuddy.ai' },
  }
  vm.runInContext('settings.sourceWorkbuddy = true; core.pool = { list: () => [checkinFixture], isDisabled: () => false }', context)
  await assert.rejects(context.onPanelInvoke('xd.checkin', { accountId: 'global-account' }), error => error.code === 'INVALID')
})

test('Qoder import exposes a missing renewal device to the panel', async t => {
  const { context, dir } = await host(t, 'qoder')
  const answer = await context.onPanelInvoke('xd.saveSourceAccounts', {
    source: 'qoder', region: 'cn', text: JSON.stringify({ ...qoder('renewable'), refreshToken: 'private-refresh-token' }),
  })
  assert.equal(answer.state.qoder.accounts[0].refreshErrorReason, 'missing-machine-id')
  assert.equal(JSON.stringify(answer).includes('private-refresh-token'), false)
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'source-signins', 'qoder.json'), 'utf8')).credentials[0]
  assert.equal(Object.hasOwn(stored, 'refreshErrorReason'), false)
})

for (const source of ['trae', 'qoder']) test(`${source} panel commands save, select and delete independent accounts without exposing tokens`, async t => {
  const { context, local } = await host(t, source)
  const create = source === 'trae' ? trae : qoder
  local.value = [create('one')]
  let answer = await context.onPanelInvoke('xd.saveSourceAccounts', { source, region: 'cn' })
  assert.equal(answer.count, 1)
  local.value = [create('two')]
  answer = await context.onPanelInvoke('xd.saveSourceAccounts', { source, region: 'cn' })
  assert.equal(answer.state[source].accounts.length, 2)
  assert.equal(JSON.stringify(answer).includes('private-'), false)
  const first = answer.state[source].accounts.find(row => row.label === 'one')
  assert.equal(first.managed, true)
  assert.equal(first.local, false)
  await context.onPanelInvoke('xd.preferSourceAccount', { source, region: 'cn', accountId: first.id })
  assert.equal(context.sourceComposerAccounts(source, 'cn').find(row => row.active).id, first.id)
  answer = await context.onPanelInvoke('xd.deleteSourceAccount', { source, accountId: first.id })
  assert.equal(answer.state[source].accounts.length, 1)
  assert.equal(context.preferredSourceAccount(source, 'cn'), '', 'deleting the selected account restores automatic choice')
  answer = await context.onPanelInvoke('xd.saveSourceAccounts', { source, region: 'cn', text: JSON.stringify(create('three')) })
  assert.equal(answer.state[source].accounts.length, 2)
  await assert.rejects(context.onPanelInvoke('xd.saveSourceAccounts', {
    source, region: 'cn', text: JSON.stringify(source === 'qoder' ? { ...qoder('foreign'), region: 'global' } : { ...trae('foreign'), edition: 'sg', host: 'https://api.trae.ai' }),
  }), error => error.code === 'INVALID')
})

test('Qoder browser authorization writes only a completed credential to its pool', async t => {
  const { context, poll } = await host(t, 'qoder')
  const start = await context.onPanelInvoke('xd.startQoderLogin', { region: 'cn' })
  assert.match(start.authUrl, /^https:\/\/qoder.cn\/device\/selectAccounts\?/)
  assert.equal(JSON.stringify(start).includes('verifier'), false)
  let answer = await context.onPanelInvoke('xd.pollQoderLogin', { region: 'cn' })
  assert.equal(answer.status, 'pending')
  poll(qoder('browser'))
  answer = await context.onPanelInvoke('xd.pollQoderLogin', { region: 'cn' })
  assert.equal(answer.status, 'ok')
  assert.equal(answer.state.qoder.accounts[0].label, 'browser')
  assert.equal(answer.state.qoder.accounts[0].managed, true)
  assert.equal(JSON.stringify(answer).includes('private-'), false)
})

for (const source of ['trae', 'qoder']) {
test(`${source} saving desktop accounts deduplicates identities and reports skipped rows`, async t => {
    const { context, local } = await host(t, source)
    const create = source === 'trae' ? trae : qoder
    local.value = [create('good'), create('good'), create('')]
    const answer = await context.onPanelInvoke('xd.saveSourceAccounts', { source, region: 'cn' })
    assert.equal(answer.count, 1)
    assert.equal(answer.skipped, 1)
    assert.equal(answer.state[source].accounts.filter(row => row.managed).length, 1)
    assert.equal((await context.sourceSignInStore().read(source)).length, 1)
  })
}
