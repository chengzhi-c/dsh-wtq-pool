const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
require('../tools/ts-loader.cjs')
const { WorkBuddyAccountPool } = require('../src/accounts.ts')
const { refreshQoderSignIn, refreshTraeSignIn } = require('../src/source-login.ts')
const { SourceSignInStore, parseSourceSignIns, sourceSignInId } = require('../src/source-signins.ts')
const { discoverTraeCredentials, normalizeTraeCredential, traeAccountKey } = require('../src/trae-discovery.ts')
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
const qoder = (id, region = 'cn') => ({ region, userID: id, name: id, email: '', token: `access-${id}`, expiresAtMs: Date.now() + 3_600_000, refreshToken: `refresh-${id}`, machineID: 'fixture-device' })

async function scratch(t) {
  const dir = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'source-signins-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('WorkBuddy renewal skips accounts that are disabled', async t => {
  const dir = await scratch(t)
  await fs.writeFile(path.join(dir, 'workbuddy-desktop.info'), JSON.stringify({
    auth: {
      accessToken: 't-answer-disabled',
      refreshToken: 'r-answer-disabled',
      expiresAt: Date.now() + 3_600_000,
      domain: 'www.codebuddy.cn',
    },
    account: { uin: 'u-answer-disabled', nickname: 'answer-disabled' },
  }))
  const refreshed = []
  const pool = new WorkBuddyAccountPool({
    authDirs: [dir],
    client: { refreshToken: async credential => { refreshed.push(credential); return { accessToken: 'new' } } },
  })
  await pool.scan()
  const [account] = pool.list()
  assert.ok(account)
  pool.applyConfig({ disabledAccountIds: [account.id] })
  assert.equal(await pool.ensureFresh(account, true), 'fresh')
  assert.equal(await pool.refreshAccountOutcome(account.id), 'failed')
  assert.deepEqual(refreshed, [])
  assert.equal(account.credential.accessToken, 't-answer-disabled')
})

test('Qoder imports machine_id and retains the device and account across renewal', async () => {
  const [original] = parseSourceSignIns('qoder', JSON.stringify({
    token: 'access', user: { id: 'one' }, region: 'cn', refresh_token: 'refresh', machine_id: 'native-device',
  }))
  assert.equal(original.machineID, 'native-device')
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

test('Qoder renewal respects a concurrent correction with unchanged tokens', async t => {
  const original = { ...qoder('one'), expiresAtMs: Date.now() - 1 }
  const edited = { ...original, machineID: 'corrected', name: 'new', expiresAtMs: Date.now() + 7_200_000 }
  const store = new SourceSignInStore(await scratch(t), async () => {
    await store.save('qoder', [edited])
    return json({ device_token: 'late', expires_in: 3600 })
  })
  await store.save('qoder', [original])
  const [selected] = await store.discover('qoder', [], ['cn'])
  assert.equal(selected.token, original.token)
  const [saved] = await store.read('qoder')
  for (const key of Object.keys(edited)) assert.equal(saved[key], edited[key], key)
})

test('Trae keeps distinct unnamed sessions and merges copies of the same login', async t => {
  const dir = await scratch(t)
  const candidates = []
  async function add(source, text) {
    const file = path.join(dir, String(candidates.length))
    await fs.writeFile(file, text)
    candidates.push({ path: file, edition: 'cn', source })
  }
  for (const entry of [
    { token: 'fixture-one' }, { token: 'fixture-two' },
    { token: 'fixture-one', account: { username: 'alias' } },
    { token: 'fixture-desktop', userId: 'known' }, { token: 'fixture-copy', userId: 'known' },
  ]) {
    await add('desktop', JSON.stringify({ 'iCubeAuthInfo://icube.cloudide': JSON.stringify(entry) }))
  }
  const claims = Buffer.from(JSON.stringify({ data: { user_id: 'known' } })).toString('base64url')
  await add('cli', `fixture.${claims}.fixture`)
  const { credentials, failures } = await discoverTraeCredentials(candidates)
  assert.deepEqual(failures, [])
  assert.deepEqual(credentials.map(row => row.accessToken).sort(), ['fixture-desktop', 'fixture-one', 'fixture-two'])
  for (const row of credentials) assert.ok(!traeAccountKey(row).includes(row.accessToken))
  const store = new SourceSignInStore(dir)
  const rows = await store.discover('trae', credentials, ['cn'])
  assert.equal(new Set(rows.map(sourceSignInId)).size, 3)
  assert.deepEqual(await store.saveDiscovered('trae', rows), { count: 1, skipped: 2 })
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

test('import reports explicitly named invalid files while retaining valid rows and ignoring scan noise', async t => {
  const dir = await scratch(t)
  const bad = 'private-file.info'
  const good = 'demo.info'
  await fs.writeFile(path.join(dir, bad), '{"auth":{"accessToken":"private-fragment"')
  await fs.writeFile(path.join(dir, good), JSON.stringify({ accessToken: 'private-fixture', uid: 'private-id' }))

  const run = (...inputs) => {
    const result = spawnSync(process.execPath, [
      path.join(__dirname, '../tools/import-signins.cjs'), '--dry-run', '--data', dir, '--from', ...inputs,
    ], { cwd: dir, encoding: 'utf8' })
    assert.ifError(result.error)
    assert.ok(!/private-|source-signins-/.test(result.stdout + result.stderr))
    return result
  }

  const mixed = run(good, bad)
  assert.equal(mixed.status, 1)
  assert.match(mixed.stderr, /--from #2.*invalid/i)
  assert.match(mixed.stdout, /1 to import, 0 skipped, 1 failed/)
  const single = run(bad)
  assert.equal(single.status, 1)
  assert.match(single.stdout, /0 to import, 0 skipped, 1 failed/)
  const scan = run('.')
  assert.equal(scan.status, 0)
  assert.match(scan.stdout, /1 to import, 0 skipped/)
  assert.equal(scan.stderr, '')
})
