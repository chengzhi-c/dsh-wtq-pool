const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadHost } = require('./host-fixture.cjs')

const expiresAtMs = Date.now() + 24 * 3600 * 1000

function panelHost(saved = {}, plugin = {}) {
  const host = loadHost({ plugin: {
    getSettings: async () => structuredClone(saved),
    setSettings: async patch => Object.assign(saved, structuredClone(patch)),
    ...plugin,
  } })
  host.run(`
    settings = {};
    statusDocument = async () => settings;
    syncDeclaration = () => ({ ok: true });
    applyEffectiveSelection = () => {};
  `)
  return host
}

test('overlapping edits keep a live model and merge independent fields', async () => {
  const saved = {}
  const { run, invoke } = panelHost(saved)
  run(`
    const models = () => [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }];
    traeGateways.set('cn', { gateway: { models } });
    qoderGateways.set('cn', { gateway: { models } });
  `)
  for (const gateway of ['cn', 'trae:cn', 'qoder:cn']) {
    const save = (enabledModelIds, enabledEdits, overrides = {}) => invoke('xd.saveModels', {
      gateway, knownModelIds: ['A', 'B'], selection: { enabledModelIds, overrides }, enabledEdits, overrideEdits: {},
    })
    const first = save(['B'], { A: false })
    const second = save(['A'], { B: false })
    await first
    await assert.rejects(second, { code: 'STALE_SELECTION' })
    assert.deepEqual(saved.modelSelection[gateway].enabledModelIds, ['B'])
    await save(['A', 'B'], {}, { B: { alias: 'Beta' } })
    assert.deepEqual(saved.modelSelection[gateway], { enabledModelIds: ['B'], overrides: { B: { alias: 'Beta' } } })
  }
})

function workBuddyPool() {
  const { WorkBuddyAccountPool } = require('../src/accounts.ts')
  const pool = new WorkBuddyAccountPool({ authDirs: [] })
  pool.accounts = [{
    id: 'A', label: 'Alpha', cooldownUntilMs: 0, modelCooldowns: {}, modelBlocks: {},
    credential: { uin: 'A', domain: 'www.codebuddy.cn', expiresAtMs, accessToken: 'test', sourcePath: 'fixture' },
  }]
  return pool
}

test('removing a disabled account keeps it out of rotation even if persistence fails', async () => {
  const saved = { disabledAccountIds: ['A', 'B'], removedAccounts: [] }
  let fail = true
  const { run, invoke } = panelHost(saved, {
    async setSettings(patch) {
      if (fail && patch.removedAccounts) throw new Error('write failed')
      Object.assign(saved, structuredClone(patch))
    },
  })
  const pool = workBuddyPool()
  pool.applyConfig(saved)
  run('core').pool = pool
  const remove = () => invoke('xd.setAccountState', { region: 'cn', accountId: 'A', state: 'removed' })
  await assert.rejects(remove(), { code: 'SAVE_FAILED' })
  const reloaded = workBuddyPool()
  reloaded.applyConfig(saved)
  assert.equal(reloaded.available(Date.now()).length, 0)
  fail = false
  await remove()
  assert.deepEqual(saved.disabledAccountIds, ['B'])
  assert.deepEqual(saved.removedAccounts, [{ id: 'A', label: 'Alpha', region: 'cn' }])
  assert.equal(pool.list().length, 0)
})

function probeHost(client) {
  const { context, run } = loadHost()
  const pool = workBuddyPool()
  Object.assign(run('core'), { pool, client })
  return { pool, accountProbe: context.accountProbe, probesStale: context.probesStale }
}

test('a disabled or removed account stops probing after the pending balance read', async () => {
  for (const state of ['disabled', 'removed']) {
    const balance = Promise.withResolvers()
    const calls = []
    const host = probeHost({
      fetchCredits() { calls.push('balance'); return balance.promise },
      async fetchCheckinStatus() { calls.push('checkin'); return { active: true } },
    })
    const [account] = host.pool.list()
    const pending = host.accountProbe(account, true)
    if (state === 'disabled') host.pool.applyConfig({ disabledAccountIds: ['A'] })
    else host.pool.applyRemoved(['A'])
    balance.resolve({ total: 80 })
    await pending
    assert.deepEqual(calls, ['balance'], state)
  }
})

test('only a balance requested after depletion can release the hold', async () => {
  const checking = Promise.withResolvers()
  const checkin = Promise.withResolvers()
  const host = probeHost({
    async fetchCredits() { return { total: 80 } },
    fetchCheckinStatus() { checking.resolve(); return checkin.promise },
  })
  const [account] = host.pool.list()
  const pending = host.accountProbe(account, true)
  await checking.promise
  host.pool.penalize('A', undefined, undefined, 'spent')
  checkin.resolve({ active: true })
  await pending
  assert.equal(host.pool.available(Date.now()).length, 0)
  assert.equal(host.probesStale(), true)
  await host.accountProbe(account, true)
  assert.equal(host.pool.available(Date.now()).length, 1)
})
