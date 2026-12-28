const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadHost } = require('./host-fixture.cjs')
const { WorkBuddyUpstreamClient } = require('../src/upstream.ts')
const { zonedDay } = require('../src/checkin-time.ts')

function host(settings, modules = {}) {
  const plugin = {
    getSettings: async () => structuredClone(settings),
    setSettings: async patch => Object.assign(settings, structuredClone(patch)),
  }
  const { context, run, invoke } = loadHost({ plugin, modules, initial: structuredClone(settings) })
  run(`
    settings = initial
    serviceStopped = false
    statusDocument = async () => autoCheckinLast
    scheduleRefresh = saveCheckinSlots = checkinDelay = () => {}
  `)
  return { context, run, invoke }
}

test('auto check-in merges single edits in write order and rejects stale full settings', async () => {
  const settings = { autoCheckin: { enabled: true, hours: [9], perAccountDevice: false } }
  const { run, invoke, context } = host(settings)
  context.refreshAll = async () => {}
  const save = patch => invoke('xd.setAutoCheckin', patch)
  run('applyAutoCheckin()')
  settings.autoCheckin = { enabled: false, hours: [11], perAccountDevice: false }
  await save({ perAccountDevice: true })
  assert.deepEqual(settings.autoCheckin, { enabled: false, hours: [11], perAccountDevice: true })
  assert.equal(run('autoCheckinTimer'), null)
  await assert.rejects(save({ enabled: true, hours: [9], perAccountDevice: false }), { code: 'INVALID' })
  await Promise.all([save({ enabled: true }), save({ hours: [21, 11, 21] })])
  assert.deepEqual(settings.autoCheckin, { enabled: true, hours: [11, 21], perAccountDevice: true })
  assert.ok(run('autoCheckinTimer'))
  run('checkinPassRunning = true')
  await assert.rejects(save({ perAccountDevice: false }), { code: 'BUSY' })
})

test('scheduled growth stays domestic, manual growth covers both regions without reporting chat', async () => {
  const { run, invoke, context } = host({
    sourceTrae: false, sourceDoubao: false, autoCheckin: { enabled: true, hours: [9] },
  })
  const events = []
  const accounts = ['cn', 'global'].map(id => ({
    id, label: id, credential: { id, domain: id === 'cn' ? 'workbuddy.cn' : 'workbuddy.ai' },
  }))
  const core = run('core')
  core.pool = {
    list: () => accounts, isDisabled: () => false, activeHold: () => undefined,
    readAfterRefresh: (id, read) => read(accounts.find(row => row.id === id).credential),
  }
  core.client = {
    fetchCheckinStatus: () => ({ active: false }),
    makeupCards: () => 1, missedYesterday: () => true,
    useMakeupCard: ({ id }) => events.push(id + ':makeup'),
    reportChatActivity: ({ id }) => events.push(id + ':chat'),
    growthStreakFull: () => ({ tiers: [{ tier: 7, status: 'unlocked' }] }),
    redeemStreakTier({ id }) { events.push(id + ':tier'); return { credit: 3, energy: 0 } },
    lotteryChances: () => 1,
    drawLottery({ id }) { events.push(id + ':draw'); return { credit: 2 } },
  }
  context.travelAllAccounts = async () => ({ credit: 0 })
  await invoke('xd.checkinAll', { source: 'workbuddy' })
  assert.deepEqual(events, [])
  const scheduled = await context.autoCheckinTick(new Date('2026-01-01T10:00:00+08:00'))
  const domestic = ['cn:makeup', 'cn:tier', 'cn:draw']
  const manual = [...domestic, 'global:makeup', 'global:tier']
  const scheduledEvents = events.splice(0)
  await invoke('xd.runCheckinNow')
  const immediateEvents = events.splice(0)
  const { growth } = await invoke('xd.growthRun')
  assert.deepEqual([scheduledEvents, immediateEvents, events], [domestic, manual, manual])
  assert.equal(scheduled.growth.credit, 5)
  assert.equal(growth.credit, 8)
  assert.deepEqual(structuredClone(growth.detail), { accounts: 2, makeup: 2, streak: 2, lottery: 1, failed: 0 })
})

const envelope = data => ({ code: 0, data })
const workbuddyCredential = { accessToken: 'token', refreshToken: 'refresh', domain: 'cn', uid: 'uid' }

const workbuddy = value => new WorkBuddyUpstreamClient({ fetchImpl: async () => Response.json(value) })

test('WorkBuddy only spends a makeup card for an explicit zero score', async () => {
  const missed = score => workbuddy(envelope({ cells: [{ date: zonedDay(-1), score }] })).missedYesterday(workbuddyCredential)
  for (const score of [undefined, null, 'n/a', '', false, '0x0', '1e-999']) {
    await assert.rejects(missed(score), /no usable yesterday score/)
  }
  for (const score of [0, '0', '0.0']) assert.equal(await missed(score), true)
  assert.equal(await missed(1), false)
})

test('WorkBuddy balances reject billing errors and respect credit expiry', async () => {
  const read = Response => workbuddy(envelope({ Response })).fetchCredits(workbuddyCredential)
  const Data = { Accounts: [] }
  const failure = { Error: { Code: 'InternalError' } }
  await assert.rejects(read({}), /missing Response\.Data\.Accounts/)
  await assert.rejects(read(failure), /InternalError/)
  await assert.rejects(read({ ...failure, Data }), /InternalError/)
  assert.equal((await read({ Data })).total, 0)

  const future = Math.floor(Date.now() / 1000) + 3600
  const pack = { CapacitySize: 80, CapacityRemain: 80 }
  for (const scale of [1, 1000]) {
    const end = String(future * scale)
    const Accounts = [
      { ...pack, ExpiredTime: String((future - 7200) * scale) },
      { ...pack, ExpiredTime: '0', CycleEndTime: end },
      { CapacityType: 4, CycleCapacityRemain: 5, CycleEndTime: end },
    ]
    const result = await read({ Data: { Accounts } })
    assert.deepEqual([result.total, result.expiringSoon, result.nearestExpiryMs], [85, 80, future * 1000])
    assert.equal(result.packages[1].refreshAtMs, future * 1000 + 1000)
  }
})

test('Trae CLI-only rows keep usage and skip probe, manual, scheduled and shared-device claims', async () => {
  const credential = { source: 'cli', local: true, userId: 'sample', edition: 'cn' }
  const calls = []
  const client = {
    status: { code: 0, enable: true, credits: 5 },
    async fetchUsageSummary() { return { remainingAmount: 23, packs: [] } },
    async fetchCheckinStatus() { calls.push('status'); return this.status },
    async claimCheckin() { calls.push('claim'); return { code: 0 } },
  }
  const { context, invoke, run } = host({
    sourceWorkbuddy: false, sourceQoder: false, sourceDoubao: false, autoCheckin: { enabled: true, hours: [9] },
  }, {
    'trae-discovery': { ...require('../src/trae-discovery.ts'), traeStorageCandidates: () => [] },
    'trae-upstream': { ...require('../src/trae-upstream.ts'), TraeSoloUpstreamClient: class { constructor() { return client } } },
    'trae-identity': {},
  })
  context.discoverSourceCredentials = async () => ({ credentials: [credential], failures: [] })
  const row = { id: context.traeAccountId(credential), region: 'cn', edition: 'cn' }
  run('traeAccountRows').push(row)
  const refresh = () => run('refreshSourceAccounts(loadGeneration)')
  const claim = () => invoke('xd.sourceCheckin', { source: 'trae', region: 'cn', accountId: row.id })

  await refresh()
  await invoke('xd.checkinAll', { source: 'trae' })
  await context.autoCheckinTick(new Date('2026-01-01T10:00:00+08:00'))
  await assert.rejects(claim(), { code: 'NOT_FOUND' })
  assert.deepEqual(calls, [])
  assert.equal(row.usage.credits.total, 23)
  assert.equal(row.checkin, undefined)
  run('traeAccountRows').push({ id: 'peer', region: 'cn', edition: 'cn' })
  context.markTraeCheckinRow('peer', 'cn', { outcome: 'claimed' })
  assert.equal(row.checkin, undefined)
  credential.managed = true
  await refresh()
  assert.equal(row.checkin.active, true)
  assert.equal((await claim()).result.outcome, 'claimed')
  credential.source = 'desktop'
  credential.managed = false
  const batch = await invoke('xd.checkinAll', { source: 'trae' })
  assert.equal(batch.trae.claimed, 1)
  credential.source = 'cli'
  credential.expiresAtMs = 1
  await refresh()
  assert.equal(row.expired, true)
  assert.equal(row.checkin, undefined)
})
