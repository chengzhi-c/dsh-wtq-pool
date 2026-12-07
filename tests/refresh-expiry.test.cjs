const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
require('./ts-loader.cjs')
const { WorkBuddyAccountPool, ownSignInOf, parseWorkBuddyAuth, readArchivedCredentials, writeOwnSignIn } = require('../src/accounts.ts')
const { WorkBuddyUpstreamClient } = require('../src/upstream.ts')
const { pollDeviceLogin } = require('../src/login.ts')

test('slow account details do not extend the issued token lifetimes', async t => {
  const issued = Date.now()
  let now = issued
  t.mock.method(Date, 'now', () => now)
  const login = await pollDeviceLogin('cn', 'fixture-state', async url => {
    if (url.includes('/auth/token?')) return Response.json({ code: 0, data: {
      accessToken: 'access', refreshToken: 'refresh', expiresIn: 60, refreshExpiresIn: 120,
    } })
    now += 30_000
    return Response.json({ code: 0, data: { uin: 'fixture', nickname: 'Fixture' } })
  })
  assert.equal(login.status, 'ok')
  assert.equal(login.signIn.expiresAtMs, issued + 60_000)
  assert.equal(login.signIn.refreshExpiresAtMs, issued + 120_000)
})

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'refresh-expiry-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('copying a sign-in preserves the refresh token deadline', async t => {
  const directory = fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const file = await writeOwnSignIn(directory, ownSignInOf({
    accessToken: 'access', refreshToken: 'refresh', expiresAtMs: now + 3_600_000,
    refreshExpiresAtMs: now + 1000, domain: 'www.codebuddy.cn', uin: 'fixture', sourcePath: 'snapshot.info',
  }))
  now += 1000
  const loaded = parseWorkBuddyAuth(fs.readFileSync(file, 'utf8'), file)
  assert.equal(loaded.accessToken, 'access')
  assert.equal(loaded.refreshToken, '', 'a copied refresh token must expire at the same time as its source')
})

test('an archived expired refresh token cannot renew an otherwise live access token', async t => {
  const directory = fixture(t)
  const file = path.join(directory, 'credentials-archive.json')
  fs.writeFileSync(file, JSON.stringify({ entries: [{
    id: 'fixture', accessToken: 'access', refreshToken: 'expired-refresh',
    expiresAtMs: Date.now() + 3_600_000, refreshExpiresAtMs: Date.now() - 1000,
  }] }))
  const loaded = (await readArchivedCredentials(file)).stored.get('fixture')
  assert.equal(loaded.accessToken, 'access')
  assert.equal(loaded.refreshToken, '')
})

for (const rotation of ['replaced', 'unchanged', 'omitted']) {
  test(`${rotation} refresh tokens keep only their own deadline`, async t => {
    const directory = fixture(t)
    const signins = path.join(directory, 'signins')
    fs.mkdirSync(signins)
    const file = path.join(signins, 'workbuddy-panel-fixture.info')
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const expires = now + 1000
    fs.writeFileSync(file, JSON.stringify({
      auth: { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: now + 60_000,
        refreshExpiresAt: expires, lastRefreshTime: now, domain: 'www.codebuddy.cn' },
      account: { uin: 'fixture' },
    }))
    const pool = new WorkBuddyAccountPool({
      authDirs: [signins], dataPath: () => directory,
      client: { refreshToken: async () => ({ accessToken: 'new-access', expiresInSec: 3600,
        ...rotation === 'omitted' ? {} : { refreshToken: rotation === 'replaced' ? 'new-refresh' : 'old-refresh' },
      }) },
    })
    t.after(() => pool.clear())
    const [account] = await pool.scan()
    assert.equal(await pool.ensureFresh(account, true), 'refreshed')
    now += 2000
    const loaded = parseWorkBuddyAuth(fs.readFileSync(file, 'utf8'), file)
    assert.equal(loaded.accessToken, 'new-access')
    assert.equal(loaded.refreshToken, rotation === 'replaced' ? 'new-refresh' : '',
      'rotation must drop the previous token deadline, while reuse must preserve it')
    assert.equal(account.credential.refreshExpiresAtMs, rotation === 'replaced' ? undefined : expires)
  })
}

test('a refresh token that expires after scanning is not sent upstream', async t => {
  const directory = fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  fs.writeFileSync(path.join(directory, 'snapshot.info'), JSON.stringify({
    auth: { accessToken: 'access', refreshToken: 'refresh', expiresAt: now + 1000,
      refreshExpiresAt: now + 1000, domain: 'www.codebuddy.cn' }, account: { uin: 'fixture' },
  }))
  let requests = 0
  const pool = new WorkBuddyAccountPool({ authDirs: [directory], client: { refreshToken: async () => {
    requests += 1
    return { accessToken: 'unexpected', expiresInSec: 3600 }
  } } })
  t.after(() => pool.clear())
  const [account] = await pool.scan()
  now += 2000
  assert.equal(await pool.ensureFresh(account, true), 'noToken')
  assert.equal(requests, 0)
  assert.deepEqual(pool.available(now), [])
})

test('the refresh response deadline survives a pool restart', async t => {
  const directory = fixture(t)
  const signins = path.join(directory, 'signins')
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const file = await writeOwnSignIn(signins, {
    region: 'cn', domain: 'www.codebuddy.cn', uin: 'fixture', uid: '', nickname: '', enterpriseId: '',
    accessToken: 'old-access', refreshToken: 'old-refresh', expiresAtMs: now + 60_000,
  })
  const client = new WorkBuddyUpstreamClient({ fetchImpl: async () => Response.json({ code: 0, data: {
    accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 3600, refreshExpiresIn: 7200,
  } }) })
  const options = { authDirs: [signins], dataPath: () => directory, client }
  const pool = new WorkBuddyAccountPool(options)
  t.after(() => pool.clear())
  const [account] = await pool.scan()
  assert.equal(await pool.ensureFresh(account, true), 'refreshed')
  const restarted = new WorkBuddyAccountPool(options)
  t.after(() => restarted.clear())
  const [loaded] = await restarted.scan()
  assert.equal(loaded.credential.refreshExpiresAtMs, now + 7_200_000)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).auth.refreshExpiresAt, now + 7_200_000)
})

test('a panel login saves the refresh deadline returned by the token endpoint', async t => {
  const directory = fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const login = await pollDeviceLogin('cn', 'fixture-state', async url => Response.json({ code: 0,
    data: url.includes('/auth/token?')
      ? { accessToken: 'access', refreshToken: 'refresh', expiresIn: 3600, refreshExpiresIn: 1 }
      : { uin: 'fixture', nickname: 'Fixture' },
  }))
  assert.equal(login.status, 'ok')
  const file = await writeOwnSignIn(directory, login.signIn)
  now += 1000
  const loaded = parseWorkBuddyAuth(fs.readFileSync(file, 'utf8'), file)
  assert.equal(loaded.accessToken, 'access')
  assert.equal(loaded.refreshToken, '')
})
