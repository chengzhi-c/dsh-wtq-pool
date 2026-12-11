const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { transpile } = require('./ts-loader.cjs')

async function runtime(t, source, roster) {
  const dir = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'source-failure-race-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const dsh = !fs.existsSync(path.join(__dirname, '../main.js'))
  const entry = path.resolve(__dirname, dsh ? '../src/host.ts' : '../main.js')
  const ownRequire = createRequire(entry)
  const modulePath = name => (dsh ? './' : './lib/') + name
  const actual = name => ownRequire(modulePath(name) + (dsh ? '.ts' : ''))
  const discover = async () => ({ credentials: roster.value, failures: [] })
  let options
  const gateway = config => {
    options = config
    return { ready: Promise.resolve(), baseUrl: () => 'http://127.0.0.1:1', port: () => 1 }
  }
  const settings = { sourceTrae: source === 'trae', sourceQoder: source === 'qoder', sourceWorkbuddy: false }
  const plugin = { getSettings: () => settings, setSettings() {} }
  const overrides = {
    [modulePath('trae-discovery')]: { ...actual('trae-discovery'), discoverTraeCredentials: discover },
    [modulePath('qoder-credentials')]: { ...actual('qoder-credentials'), discoverQoderCredentials: discover },
    [modulePath('trae-gateway')]: { createTraeGateway: gateway },
    [modulePath('qoder-gateway')]: { createQoderGateway: gateway },
  }
  if (dsh) ownRequire('./pi-compat.ts').installPi(plugin)
  const context = vm.createContext({
    require: name => overrides[name] ?? ownRequire(name), module: { exports: {} }, __dirname,
    pi: { plugin }, console: { log() {} }, AbortController, AbortSignal, fetch,
    setTimeout, clearTimeout, setInterval, clearInterval,
  })
  context.exports = context.module.exports
  const text = fs.readFileSync(entry, 'utf8')
  vm.runInContext(dsh ? transpile(text) : text, context)
  vm.runInContext(`serviceStopped = false; loadGeneration = 1; dataPath = ${JSON.stringify(dir)}`, context)
  context.reservePort = async preferred => preferred
  context.warmSourceDirectoryAtStartup = async () => true
  await context.adoptHostSettings()
  if (dsh) await context[source === 'trae' ? 'createTraeRuntime' : 'createQoderRuntime']('cn')
  else await context.createSourceRuntime(source, 'cn')
  return options
}

const credential = (source, id) => source === 'qoder'
  ? { region: 'cn', userID: id, name: id, email: '', token: 'old-' + id, expiresAtMs: Date.now() + 3_600_000 }
  : { edition: 'cn', source: 'desktop', userId: id, accountName: id, host: 'https://api.trae.cn', accessToken: 'old-' + id, expiresAtMs: Date.now() + 3_600_000 }

for (const source of ['trae', 'qoder']) test(`${source} a late failure from a superseded access token cannot cool its renewed account`, async t => {
  const token = source === 'qoder' ? 'token' : 'accessToken'
  const roster = { value: [credential(source, 'preferred'), credential(source, 'other')] }
  const options = await runtime(t, source, roster)
  const [old] = await options.credentials('chat')
  roster.value[0] = { ...roster.value[0], [token]: 'renewed-preferred' }
  const [renewed] = await options.credentials('chat')
  assert.equal(renewed[token], 'renewed-preferred')
  options.onAttemptFailure(old, { kind: 'authentication' })
  const [afterLateFailure] = await options.credentials('chat')
  assert.equal(afterLateFailure[token], 'renewed-preferred')
  options.onAttemptFailure(afterLateFailure, { kind: 'authentication' })
  assert.equal((await options.credentials('chat'))[0][token], 'old-other', 'a failure of the current token still cools that account')
})

for (const source of ['trae', 'qoder']) test(`${source} keeps a soft-rate hold after its credential is renewed`, async t => {
  const token = source === 'qoder' ? 'token' : 'accessToken'
  const roster = { value: [credential(source, 'preferred'), credential(source, 'other')] }
  const options = await runtime(t, source, roster)
  const [old] = await options.credentials('chat')
  options.onAttemptFailure(old, { kind: 'soft_rate', retryAfter: '60' })
  roster.value[0] = { ...roster.value[0], [token]: 'renewed-preferred' }
  assert.equal((await options.credentials('chat'))[0][token], 'old-other')
})
