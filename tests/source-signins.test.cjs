const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
require('./ts-loader.cjs')
const { startQoderLogin, pollQoderLogin, refreshQoderSignIn, refreshTraeSignIn } = require('../src/source-login.ts')
const { SourceSignInStore, parseSourceSignIns, sourceSignInId } = require('../src/source-signins.ts')
const { normalizeTraeCredential } = require('../src/trae-discovery.ts')
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
const qoder = (id, region = 'cn') => ({ region, userID: id, name: id, email: '', token: `access-${id}`, expiresAtMs: Date.now() + 3_600_000, refreshToken: `refresh-${id}`, machineID: 'fixture-device' })
const trae = (id, edition = 'cn') => ({ userId: id, edition, source: 'desktop', accountName: id, host: 'https://api.trae.cn', accessToken: `access-${id}`, refreshToken: `refresh-${id}`, expiresAtMs: Date.now() + 3_600_000 })
async function scratch(t) {
  const dir = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'source-signins-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

for (const region of ['cn', 'global']) test(`Qoder ${region} signs in with a private PKCE verifier and its own hosts`, async () => {
  const session = startQoderLogin(region, 'fixture-device')
  const url = new URL(session.authUrl)
  assert.equal(url.hostname, region === 'cn' ? 'qoder.cn' : 'qoder.com')
  assert.equal(url.searchParams.get('challenge'), createHash('sha256').update(session.verifier).digest('base64url'))
  assert.equal(url.searchParams.has('verifier'), false)
  assert.equal(url.searchParams.get('machine_id'), 'fixture-device')
  let request
  const credential = await pollQoderLogin(session, async (url, init) => {
    request = { url: new URL(url), init }
    return json(region === 'cn'
      ? { token: 'fixture-access', refresh_token: 'fixture-refresh', user_id: 'user', user_name: 'Name', email: 'user@example.test', expires_at: 1900000000 }
      : { token: 'fixture-access', refresh_token: 'fixture-refresh', user: { id: 'user', name: 'Name', email: 'user@example.test' }, expires_at: 1900000000 })
  })
  assert.equal(request.url.hostname, region === 'cn' ? 'openapi.qoder.com.cn' : 'openapi.qoder.sh')
  assert.equal(request.url.searchParams.get('verifier'), session.verifier)
  assert.equal(request.init.redirect, 'error')
  assert.equal(credential.machineID, session.machineID)
  assert.equal(credential.expiresAtMs, 1900000000000)
  assert.equal(credential.region, region)
  assert.equal(credential.name, 'Name')
  assert.equal(credential.email, 'user@example.test')
})

test('Qoder renewal retains account and device identity when the exchange omits them', async () => {
  const original = qoder('one')
  const renewed = await refreshQoderSignIn(original, async (url, init) => {
    assert.equal(new URL(url).pathname, '/api/v1/deviceToken/refresh')
    assert.deepEqual(JSON.parse(init.body), { refresh_token: original.refreshToken, machine_id: original.machineID })
    return json({ device_token: 'renewed', refresh_token: 'rotated', expires_at: '2030-01-01T00:00:00Z' })
  })
  assert.equal(renewed.userID, original.userID)
  assert.equal(renewed.machineID, original.machineID)
  assert.equal(renewed.token, 'renewed')
  assert.equal(renewed.refreshToken, 'rotated')
})

test('Trae international credentials in a shared Linux slot renew on their actual region', async () => {
  const credential = normalizeTraeCredential({ token: 'access', refreshToken: 'refresh', userId: 'user', userRegion: 'SG', host: 'https://api.trae.ai' }, 'cn', 'desktop')
  let requests = 0
  const renewed = await refreshTraeSignIn(credential, async (url, init) => {
    requests++
    assert.equal(new URL(url).origin, 'https://api.trae.ai')
    assert.equal(JSON.parse(init.body).ClientID, 'ono9krqynydwx5')
    return json({ Result: { Token: 'international', TokenExpireAt: 1900000000 } })
  })
  assert.equal(requests, 1)
  assert.equal(renewed.accessToken, 'international')
})

test('a repeated import replaces the earlier explicit copy and discovery preserves it', async t => {
  const dir = await scratch(t)
  const store = new SourceSignInStore(dir)
  await store.save('qoder', [{ ...qoder('one'), token: 'first-import' }])
  await store.save('qoder', [{ ...qoder('one'), token: 'second-import' }])
  assert.equal((await store.read('qoder'))[0].token, 'second-import', 'a second import must win')
  const done = { ...qoder('one'), token: 'desktop-after-login', expiresAtMs: Date.now() + 7_200_000 }
  await store.saveDiscovered('qoder', [done])
  assert.equal((await store.read('qoder'))[0].token, 'second-import', 'explicit import keeps precedence over the aggregate discovery list')
})

test('saved accounts remain isolated by region and corrupt stores are not overwritten', async t => {
  const dir = await scratch(t)
  const store = new SourceSignInStore(dir)
  await store.save('qoder', [qoder('same', 'cn'), qoder('same', 'global')])
  assert.equal((await store.read('qoder')).length, 2)
  assert.equal((await store.discover('qoder', [], ['global']))[0].region, 'global')
  const file = path.join(dir, 'source-signins', 'qoder.json')
  const broken = '{"token":"fixture-private-json'
  await fs.writeFile(file, broken)
  await assert.rejects(store.save('qoder', [qoder('new')]), error => !error.message.includes('fixture-private-json'))
  assert.equal(await fs.readFile(file, 'utf8'), broken)
})

for (const source of ['trae', 'qoder']) test(`${source} saving another desktop account preserves a rotated saved session`, async t => {
  const dir = await scratch(t)
  const create = source === 'trae' ? trae : qoder
  const old = { ...create('one'), expiresAtMs: Date.now() + 60_000 }
  const store = new SourceSignInStore(dir, async () => json(source === 'qoder'
    ? { token: 'rotated-access', refresh_token: 'rotated-refresh', expires_at: 1900000000 }
    : { Result: { Token: 'rotated-access', RefreshToken: 'rotated-refresh', TokenExpireAt: 1900000000 } }))
  await store.saveDiscovered(source, [old])
  await store.discover(source, [], ['cn'])
  await store.saveDiscovered(source, [old, create('two')])
  const saved = (await store.read(source)).find(item => sourceSignInId(item) === sourceSignInId(old))
  assert.equal(saved.refreshToken, 'rotated-refresh')
  assert.equal(source === 'qoder' ? saved.token : saved.accessToken, 'rotated-access')
})

test('Qoder import retains machine_id for renewal', async () => {
  const [imported] = parseSourceSignIns('qoder', JSON.stringify({
    token: 'access', user: { id: 'one' }, region: 'cn', refresh_token: 'refresh', machine_id: 'native-device',
  }))
  const renewed = await refreshQoderSignIn(imported, async (_url, init) => {
    assert.equal(JSON.parse(init.body).machine_id, 'native-device')
    return json({ token: 'renewed', expires_at: 1900000000 })
  })
  assert.equal(renewed.token, 'renewed')
})
