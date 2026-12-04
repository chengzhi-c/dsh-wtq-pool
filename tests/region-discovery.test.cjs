const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
require('./ts-loader.cjs')
const { discoverTraeCredentials, traeStorageCandidates } = require('../src/trae-discovery.ts')
const { discoverQoderCredentials } = require('../src/qoder-credentials.ts')
const { WorkBuddyAccountPool } = require('../src/accounts.ts')

for (const [source, abroad] of [['trae', 'ai'], ['qoder', 'global']]) {
  test(`${source} opens only candidates in the requested regions`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wtq-scope-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const reads = []
    const read = fs.readFile
    t.mock.method(fs, 'readFile', async (file, ...args) => { reads.push(file); return read(file, ...args) })
    const candidates = ['cn', abroad].map((region, i) => ({ region, edition: i ? 'sg' : 'cn',
      source: 'desktop', kind: 'auth-v1', appDir: path.join(root, region), path: path.join(root, region, 'missing') }))
    const discover = source === 'trae' ? discoverTraeCredentials : discoverQoderCredentials
    for (const regions of [[], [abroad], ['cn'], ['cn', abroad]]) {
      reads.length = 0
      await discover(candidates, regions)
      assert.deepEqual(reads, candidates.filter(c => regions.includes(c.region)).map(c => c.path))
    }
  })
}

test('Trae keeps the desktop sign-in for check-in when the same account also uses the CLI', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wtq-trae-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const desktop = { edition: 'cn', source: 'desktop', path: path.join(root, 'storage.json') }
  const cli = { edition: 'cn', source: 'cli', path: path.join(root, 'trae-jwt-token') }
  const expires = Date.now() + 60_000
  const payload = Buffer.from(JSON.stringify({ exp: Math.ceil(expires / 1000) + 3600, data: { user_id: 'fixture' } })).toString('base64url')
  await fs.writeFile(cli.path, `fixture.${payload}.fixture`)
  const store = expiredAt => fs.writeFile(desktop.path, JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': JSON.stringify({ userId: 'fixture', token: 'fixture', expiredAt }) }))
  const sources = async () => (await discoverTraeCredentials([desktop, cli], ['cn'])).credentials.map(c => c.source)
  await store(expires)
  assert.deepEqual(await sources(), ['desktop'])
  await store(expires - 120_000)
  assert.deepEqual(await sources(), ['cli'])
})

test('Trae keeps a shared Linux path in its original region unless the document identifies another', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wtq-scope-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const shared = path.join(root, '.config', 'trae', 'User', 'globalStorage', 'storage.json')
  await fs.mkdir(path.dirname(shared), { recursive: true })
  const candidates = traeStorageCandidates('linux', root, {}, ['ai'])
  const store = userRegion => fs.writeFile(shared, JSON.stringify({ 'iCubeAuthInfo://icube.cloudide':
    JSON.stringify({ userId: 'fixture', token: 'fixture', userRegion }) }))
  await store(undefined)
  assert.equal((await discoverTraeCredentials(candidates, ['ai'])).credentials.length, 0)
  await store('SG')
  assert.equal((await discoverTraeCredentials(candidates, ['ai'])).credentials.length, 1)
})

test('WorkBuddy single-region walks skip the parked live file and keep it out of the roster and archive', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wtq-scope-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const auth = path.join(root, 'auth'), data = path.join(root, 'data')
  await fs.mkdir(auth); await fs.mkdir(data)
  const names = ['workbuddy-desktop.info', 'workbuddy-desktop-ai.info', 'legacy.info']
  for (const [i, name] of names.entries()) await fs.writeFile(path.join(auth, name), JSON.stringify({
    auth: { accessToken: 'fixture', domain: i ? 'workbuddy.ai' : '', expiresAt: Date.now() + 3600000 }, account: { uin: `fixture-${i}` },
  }))
  const pool = new WorkBuddyAccountPool({ authDirs: [auth], dataPath: () => data })
  const reads = [], read = fs.readFile
  t.mock.method(fs, 'readFile', async (file, ...args) => {
    if (path.dirname(file) === auth) reads.push(path.basename(file))
    return read(file, ...args)
  })
  const walk = async regions => {
    pool.applyConfig({ regions }); reads.length = 0
    return (await pool.scan()).map(row => row.credential.uin).sort()
  }
  assert.deepEqual(await walk(['cn']), ['fixture-0'])
  assert.ok(reads.includes(names[0]) && !reads.includes(names[1]))
  const archive = JSON.parse(await read(path.join(data, 'credentials-archive.json'), 'utf8'))
  assert.deepEqual(Object.values(archive.entries).map(row => row.uin), ['fixture-0'])
  assert.deepEqual(await walk([]), [])
  assert.deepEqual(reads, [])
  assert.deepEqual(await walk(['global']), ['fixture-1', 'fixture-2'])
  assert.ok(!reads.includes(names[0]) && reads.includes(names[1]))
  assert.deepEqual(await walk(['cn', 'global']), ['fixture-0', 'fixture-1', 'fixture-2'])
})

for (const reset of ['region switch', 'pool clear']) test(`WorkBuddy refreshes the current account after a ${reset}`, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wtq-scope-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const auth = path.join(root, 'auth'), data = path.join(root, 'data')
  await fs.mkdir(auth); await fs.mkdir(data)
  await fs.writeFile(path.join(auth, 'workbuddy-desktop.info'), JSON.stringify({
    auth: { accessToken: 'fixture', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3600000 },
    account: { uin: 'fixture' },
  }))
  const pending = Promise.withResolvers()
  let requests = 0
  const pool = new WorkBuddyAccountPool({ authDirs: [auth], dataPath: () => data, client: {
    refreshToken: async () => ++requests === 1 ? pending.promise
      : { accessToken: 'current-token', refreshToken: 'current-refresh', expiresInSec: 3600 },
  } })
  const [account] = await pool.scan()
  const old = pool.refreshAccountOutcome(account.id)
  if (reset === 'pool clear') pool.clear()
  else {
    pool.applyConfig({ regions: ['global'] })
    pool.applyConfig({ regions: ['cn', 'global'] })
  }
  await pool.scan()
  const current = pool.refreshAccountOutcome(account.id)
  pending.resolve({ accessToken: 'retired-token', expiresInSec: 3600 })
  assert.equal(await old, 'failed')
  assert.equal(await current, 'refreshed')
  assert.equal(pool.list('cn')[0].credential.accessToken, 'current-token')
})

test('WorkBuddy starts with the constructor region scope before the first settings read', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wtq-scope-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.writeFile(path.join(root, 'workbuddy-desktop.info'), JSON.stringify({
    auth: { accessToken: 'fixture', expiresAt: Date.now() + 3600000 }, account: { uin: 'fixture' },
  }))
  const pool = new WorkBuddyAccountPool({ authDirs: [root], regions: [] })
  assert.deepEqual(await pool.scan(), [])
  pool.applyConfig({ regions: ['cn'] })
  assert.equal((await pool.scan()).length, 1)
})
