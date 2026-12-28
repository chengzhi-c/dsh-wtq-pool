const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
require('../tools/ts-loader.cjs')
const { DockStore } = require('../src/doubao-dock/store.ts')
const {
  getAccountScheduler, retireAccountScheduler, RequestSessionChangedError,
} = require('../src/doubao-dock/doubao/request-scheduler.ts')

function storeDirectory(t) {
  const dir = fs.mkdtempSync(path.join(process.env.PI_SCRATCH_DIR || os.tmpdir(), 'doubao-recovery-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('legacy pool, request and activity data round-trip outside editable state', async t => {
  const dir = storeDirectory(t)
  const file = path.join(dir, 'state.json')
  const time = '2025-01-01T00:00:00.000Z'
  const owner = 'a'.repeat(64)
  const legacy = {
    autoSwitch: true, accountPoolIds: ['earlier'],
    requestBarriers: { [owner]: { code: 'REQUEST_RESTRICTED', recordedAt: time } },
    requestIntents: { [owner]: { operationId: '1'.repeat(36), createdAt: time } },
    activities: [{ id: 'one', action: 'account.add', time, status: 'success', extra: { original: true } }],
  }
  fs.writeFileSync(file, JSON.stringify({ version: 2, accounts: [], models: [], ...legacy }))
  const store = new DockStore(dir)
  assert.equal(store.automaticMode(), false)
  await store.mutate(state => {
    for (const key of Object.keys(legacy)) assert.equal(Object.hasOwn(state, key), false, key)
    state.autoCheckin = true
  })
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const [key, value] of Object.entries(legacy)) assert.deepEqual(saved[key], value)
  assert.equal(saved.autoCheckin, true)
})

test('retiring a scheduler cancels queued work and releases the account entry', async () => {
  const id = 'removed'
  const scheduler = getAccountScheduler(id)
  const signal = new AbortController().signal
  await scheduler.acquire(signal)
  const pending = scheduler.acquire(signal)
  retireAccountScheduler(id)
  await assert.rejects(pending, RequestSessionChangedError)
  assert.throws(() => scheduler.assertAvailable(), RequestSessionChangedError)
  const replacement = getAccountScheduler(id)
  assert.notEqual(replacement, scheduler)
  replacement.assertAvailable()
  retireAccountScheduler(id)
})

test('credential recovery keeps earlier backups when another account later fails to unseal', async t => {
  const dir = storeDirectory(t)
  const stateFile = path.join(dir, 'state.json')
  const account = (id) => ({
    id, label: id, source: 'manual', createdAt: '2025-01-01T00:00:00.000Z', identity: { userId: id, nickname: id },
    session: { sealed: 'aes:AAAA' },
  })
  const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  const writeState = (accounts, credentialRecovery) => fs.writeFileSync(stateFile, JSON.stringify({
    version: 2, accounts, activeAccountId: accounts[0]?.id ?? null, accountPoolIds: [], models: [], modelRevision: 0,
    credentialRecovery,
  }))
  writeState([account('one')])
  await new DockStore(dir).migrate()
  const first = readState()
  const firstBackup = first.credentialRecovery.accounts.find(row => row.id === 'one').backupFile
  assert.match(firstBackup, /^state\.credential-recovery-[\w-]+\.json$/)
  writeState([account('two')], first.credentialRecovery)
  await new DockStore(dir).migrate()
  const saved = readState()
  const backups = Object.fromEntries(saved.credentialRecovery.accounts.map(row => [row.id, row.backupFile]))
  assert.equal(backups.one, firstBackup)
  assert.notEqual(backups.two, firstBackup)
  const backupAccounts = Object.fromEntries(Object.entries(backups).map(([id, file]) => {
    const backup = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
    return [id, backup.accounts.map(row => row.id)]
  }))
  assert.deepEqual(backupAccounts, { one: ['one'], two: ['two'] })

  const legacyCookie = 'sessionid=legacy-cookie-value'
  writeState([
    { ...account('legacy'), session: { cookie: legacyCookie, userAgent: 'legacy-agent', query: { aid: '1', device_id: '2' } } },
    { ...account('broken'), session: { sealed: 'aes:BBBB', private: 'sealed-extra-field' } },
  ])
  const migrated = new DockStore(dir)
  await migrated.migrate()
  const mixed = readState()
  const mixedBackupFile = mixed.credentialRecovery.accounts.find(row => row.id === 'broken').backupFile
  const mixedBackupText = fs.readFileSync(path.join(dir, mixedBackupFile), 'utf8')
  const mixedBackup = JSON.parse(mixedBackupText)
  assert.equal(mixedBackupText.includes(legacyCookie), false)
  assert.equal(mixedBackupText.includes('legacy-agent'), false)
  assert.equal(mixedBackupText.includes('sealed-extra-field'), false)
  assert.equal('session' in mixedBackup.accounts.find(row => row.id === 'legacy'), false)
  assert.deepEqual(mixedBackup.accounts.find(row => row.id === 'broken').session, { sealed: 'aes:BBBB' })
})
