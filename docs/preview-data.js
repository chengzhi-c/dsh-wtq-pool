/*
 * Demo data for the panel preview page (docs/index.html).
 *
 * Synthetic only - accounts, credits and model ids here are illustrative and
 * belong to nobody. The shapes follow what renderer/panel.js actually reads, so
 * the preview exercises the real component.
 */
(function () {
  const iso = (days) => new Date(Date.now() + days * 86400000).toISOString()
  const ms = (days) => Date.now() + days * 86400000
  const doubaoModel = {
    contextWindow: 300000, nativeContextWindow: 300000, maxContextWindow: 1000000,
    maxTokens: 8192, nativeMaxOutputTokens: 8192, outputBudgetCeiling: 1000000,
    images: false, tools: true,
    contextLengthOptions: [
      { key: '256k', name: '256K', tokens: 256000 }, { key: '300k', name: '300K', tokens: 300000 }, { key: '1m', name: '1M', tokens: 1000000 },
    ],
  }

  const state = {
    enabled: true,
    sources: { workbuddy: true, trae: true, qoder: true, doubao: true },
    disabledRegions: [],
    unpublishedDeclarations: [],
    modelCap: 64,
    distribution: 'priority',
    showComposerPoints: true,
    autoCheckin: { enabled: false, hours: [9], perAccountDevice: false },

    keepAlive: {
      at: iso(-0.05),
      refreshed: 2,
      fresh: 3,
      failed: 0,
      noToken: 0,
    },
    growth: {
      readEpoch: 0,
      read: {
        readAt: Date.now(),
        accounts: 5,
        failed: 0,
        rows: [
          { id: 'wb-cn-1', region: 'cn', makeupCards: 2, lottery: 1 },
          { id: 'wb-cn-2', region: 'cn', makeupCards: 0, lottery: 1 },
          { id: 'wb-cn-3', region: 'cn', makeupCards: 1, lottery: 0 },
          { id: 'wb-cn-4', region: 'cn', makeupCards: 0, lottery: 0, failed: true },
          { id: 'wb-global-1', region: 'global', makeupCards: 1, lottery: 0 },
        ],
      },
    },
    preferredAccountIds: { cn: 'wb-cn-1', global: '' },
    removedAccounts: [],
    declaration: { ok: true, changed: false, providerCount: 6 },
    addressDrift: false,
    shims: {
      cn: { running: true, baseUrl: 'http://127.0.0.1:42831/v1' },
      global: { running: true, baseUrl: 'http://127.0.0.1:42841/v1' },
    },
    warnings: {},
    staleSelectionRegions: [],
    refreshing: false,

    accounts: [
      {
        id: 'wb-cn-1',
        label: '工作账号',
        region: 'cn',
        expiresAt: iso(0.02),
        cooling: false,
        rateLimitHits: 0,
        active: true,
        preferred: true,
        disabled: false,
        creditReserve: 2000,
        credits: {
          total: 18320,
          expiringSoon: 3200,
          nearestExpiryMs: ms(2),
          packages: [
            { nameKey: 'credits.planQuota', remain: 15120, size: 20000, monthly: true, refreshAtMs: ms(21) },
            { nameKey: 'credits.addOnQuota', remain: 3200, size: 3200, expiresAtMs: ms(2) },
          ],
        },
        checkin: {
          active: true,
          todayCheckedIn: false,
          streakDays: 12,
          dailyCredit: 20,
          todayCredit: 0,
          isStreakDay: false,
          nextStreakDay: 14,
          streakBonusCredit: 100,
        },
      },
      {
        id: 'wb-cn-2',
        label: '项目账号',
        region: 'cn',
        // Signed in from the panel rather than the desktop app: this is what
        // draws the delete action beside the switch.
        own: true,
        expiresAt: iso(4),
        cooling: false,
        rateLimitHits: 1,
        active: false,
        preferred: false,
        disabled: false,
        credits: {
          total: 4100,
          packages: [
            { nameKey: 'credits.planQuota', remain: 4100, size: 8000, monthly: true, refreshAtMs: ms(12) },
          ],
        },
        checkin: { active: true, todayCheckedIn: true, todayCredit: 20, streakDays: 5, dailyCredit: 20 },
      },
      {
        id: 'wb-cn-3',
        label: '备用账号',
        region: 'cn',
        expiresAt: iso(6),
        cooling: true,
        cooldownUntil: new Date(Date.now() + 9 * 60000).toISOString(),
        modelCooldowns: [{ modelId: 'deepseek-v4.1-flash', until: new Date(Date.now() + 5 * 60000).toISOString() }],
        rateLimitHits: 4,
        active: false,
        preferred: false,
        disabled: false,
        credits: { total: 980, packages: [{ packageName: 'Top-up', remain: 980, size: 1000 }] },
        checkin: { active: true, todayCheckedIn: false, streakDays: 3, dailyCredit: 20, todayCredit: 0 },
      },
      {
        id: 'wb-cn-4',
        label: '测试账号',
        region: 'cn',
        // A sign-in the upstream refused. Its own expiry still reads as weeks
        // away: the upstream revokes the session without rewriting the token's
        // expiry, so the refusal stays invisible until a read spends an upstream
        // call on it.
        expiresAt: iso(12),
        cooling: true,
        cooldownUntil: new Date(Date.now() + 6 * 3600 * 1000).toISOString(),
        // What the panel renders the row from: the refused sign-in, and the
        // hold that stops every pass from paying for it again.
        hold: 'session',
        rateLimitHits: 1,
        active: false,
        preferred: false,
        disabled: false,
        // No credits and no check-in state: the reads that would fill them are
        // the ones the hold stands in front of.
      },
      {
        id: 'wb-global-1',
        label: '国际账号',
        region: 'global',
        expiresAt: iso(9),
        cooling: false,
        rateLimitHits: 0,
        active: true,
        preferred: false,
        disabled: false,
        credits: {
          total: 6400,
          packages: [{ nameKey: 'credits.planQuota', remain: 6400, size: 10000, monthly: true, refreshAtMs: ms(17) }],
        },
        checkin: { active: false, todayCheckedIn: false, streakDays: 0, dailyCredit: 100, todayCredit: 0 },
      },
    ],

    models: [
      {
        id: 'hy4flash-free', name: 'Hy4 Flash Free', region: 'cn', multiplier: 0,
        supportsImages: true, contextWindow: 200000, maxOutputTokens: 128000,
        nativeContextWindow: 200000, nativeMaxOutputTokens: 128000, nativeSupportsImages: true,
        nativeThinkingLevels: ['off', 'low', 'medium', 'high', 'max'], advanced: false,
      },
      {
        id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', region: 'cn', multiplier: 0.15,
        supportsImages: false, contextWindow: 200000, maxOutputTokens: 128000,
        nativeContextWindow: 200000, nativeMaxOutputTokens: 128000, nativeSupportsImages: false,
        nativeThinkingLevels: ['off', 'low', 'medium', 'high', 'max'], advanced: true,
      },
      {
        id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', region: 'cn', multiplier: 0.25,
        supportsImages: true, contextWindow: 256000, maxOutputTokens: 128000,
        nativeContextWindow: 256000, nativeMaxOutputTokens: 128000, nativeSupportsImages: true,
        nativeThinkingLevels: ['off', 'low', 'medium', 'high'], advanced: false,
      },
      {
        id: 'deepseek-v4.1-flash-sg', name: 'DeepSeek V4.1 Flash SG', region: 'global', multiplier: 0.2,
        supportsImages: false, contextWindow: 200000, maxOutputTokens: 128000,
        nativeContextWindow: 200000, nativeMaxOutputTokens: 128000, nativeSupportsImages: false,
        nativeThinkingLevels: ['off', 'low', 'medium', 'high', 'max'], advanced: false,
      },
    ],

    selectionByRegion: {
      cn: {
        enabledModelIds: ['hy4flash-free', 'deepseek-v4.1-flash', 'kimi-k3.1-pro'],
        overrides: {
          'deepseek-v4.1-flash': { defaultThinkingLevel: 'max' },
        },
      },
      global: {
        enabledModelIds: ['deepseek-v4.1-flash-sg'],
        overrides: {},
      },
    },

    trae: {
      distribution: 'priority',
      preferred: { cn: '', ai: '' },
      accounts: [
        {
          id: 'trae-cn-1', label: 'Trae CN', region: 'cn', app: 'Trae CN',
          expiresAt: ms(3), expired: false, managed: true, local: true,
          usage: {
            credits: {
              total: 1200, nearestExpiryMs: ms(2),
              packages: [
                { packageName: 'daily', remain: 200, size: 200, expiresAtMs: ms(2) },
                { packageName: 'monthly', remain: 1000, size: 5000, monthly: true, refreshAtMs: ms(15) },
              ],
            },
          },
          checkin: { active: true, todayCheckedIn: false, deviceCheckedIn: false, amount: 100, unit: 'credits' },
        },
        {
          id: 'trae-ai-1', label: 'Trae International', region: 'ai', app: 'Trae', local: true,
          expiresAt: ms(8), expired: false,
          usage: { plan: { name: 'Pro', inTrial: false } },
          checkin: { active: false, todayCheckedIn: false, deviceCheckedIn: false },
        },
      ],
      gateways: [
        {
          region: 'cn', port: 42851, models: 3, portFallback: false, lastError: '',
          roster: [
            { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', alias: '', nativeContextWindow: 200000,
              nativeMaxOutputTokens: 128000, nativeSupportsImages: false,
              nativeThinkingLevels: ['off', 'low', 'medium', 'high', 'max'], advanced: true },
            { id: 'qwen3.8-flash', name: 'Qwen3.8-Flash', multiplier: 0.08, nativeContextWindow: 300000,
              nativeMaxOutputTokens: 32000, nativeSupportsImages: true, advanced: false },
            { id: 'glm-5.4', name: 'GLM-5.4', multiplier: 0.78, requiredPlans: ['Lite', 'Pro', 'Pro+', 'Ultra', 'Express'],
              nativeContextWindow: 200000, nativeMaxOutputTokens: 32000, nativeSupportsImages: true, advanced: false },
          ],
          selection: { enabledModelIds: ['deepseek-v4.1-flash'], overrides: {} },
        },
        {
          region: 'ai', port: 42861, models: 3, portFallback: false, lastError: '',
          roster: [
            { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', requiredPlans: ['Pro', 'Pro+', 'Ultra'],
              nativeContextWindow: 272000, nativeMaxOutputTokens: 32000, nativeSupportsImages: true, advanced: false },
            { id: 'gpt-5.2', name: 'GPT-5.2', requiredPlans: ['Lite', 'Pro', 'Pro+', 'Ultra'],
              nativeContextWindow: 272000, nativeMaxOutputTokens: 32000, nativeSupportsImages: true, advanced: false },
            { id: 'kimi-k2.5', name: 'Kimi-K2.5', requiredPlans: ['Lite', 'Pro', 'Pro+', 'Ultra'],
              nativeContextWindow: 200000, nativeMaxOutputTokens: 32000, nativeSupportsImages: true, advanced: false },
          ],
          selection: { enabledModelIds: ['gpt-6.2-sol'], overrides: {} },
        },
      ],
    },

    qoder: {
      distribution: 'priority',
      preferred: { cn: '', global: '' },
      accounts: [
        {
          id: 'qoder-cn-1', label: 'Qoder CN', region: 'cn', expiresAt: ms(11), expired: false, managed: true, local: false,
          usage: {
            credits: {
              total: 500,
              packages: [
                { nameKey: 'credits.planQuota', remain: 500, size: 500, neverExpires: true },
                { nameKey: 'credits.addOnQuota', remain: 0, size: 0 },
              ],
            },
          },
        },
        {
          id: 'qoder-global-1', label: 'Qoder Global', region: 'global', expiresAt: ms(5), expired: false, local: true,
          usage: { plan: { name: 'Trial', inTrial: true } },
        },
      ],
      gateways: [
        {
          region: 'cn', port: 42871, models: 2, portFallback: false, lastError: '',
          roster: [
            { id: 'qmodel_latest', name: 'Qwen 3.8 Max', alias: '', nativeContextWindow: 256000,
              nativeMaxOutputTokens: 128000, nativeSupportsImages: true,
              nativeThinkingLevels: ['off', 'low', 'medium', 'high'], advanced: false },
            { id: 'dfmodel', name: 'DeepSeek Flash', alias: '', nativeContextWindow: 200000,
              nativeMaxOutputTokens: 128000, nativeSupportsImages: false,
              nativeThinkingLevels: ['off', 'low', 'medium', 'high', 'max'], advanced: false },
          ],
          selection: { enabledModelIds: ['qmodel_latest', 'dfmodel'], overrides: {} },
        },
        {
          region: 'global', port: 42881, models: 1, portFallback: false, lastError: '',
          roster: [
            { id: 'dfmodel', name: 'DeepSeek Flash', alias: '', nativeContextWindow: 200000,
              nativeMaxOutputTokens: 128000, nativeSupportsImages: false,
              nativeThinkingLevels: ['off', 'low', 'medium', 'high', 'max'], advanced: false },
          ],
          selection: { enabledModelIds: ['dfmodel'], overrides: {} },
        },
      ],
    },

    doubao: {
      enabled: true, automatic: false, distribution: 'priority', modelRevision: 0, checkinSupported: true,
      login: { state: 'idle', message: '' }, activeAccountId: 'doubao-1', error: '',
      accounts: [
        {
          id: 'doubao-1', label: '豆包主账号', source: 'browser', active: true,
          quota: { available: 380, expiringSoon: 30, updatedAt: iso(0), windows: [
            { name: '5 小时额度', category: '会员', limit: true, remaining: 78, total: 100, unit: '%', rolling: true, resetAt: iso(0.125) },
            { name: '月度积分', category: '会员', remaining: 350, total: 500, resetAt: iso(21) },
            { name: '签到奖励', category: '活动赠送', remaining: 30, total: 30, resetAt: iso(2) },
          ] },
          checkin: { status: 'success', reward: 30 },
        },
        {
          id: 'doubao-2', label: '豆包备用账号', source: 'browser', active: false,
          quota: { available: 120, updatedAt: iso(0), windows: [{ name: '创作积分', category: '创作额度包', remaining: 120, total: 200, resetAt: iso(9) }] },
          checkin: { status: 'pending', reward: 20 },
        },
      ],
      models: [
        { ...doubaoModel, id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', enabled: true,
          reasoning: true, nativeThinkingLevels: ['off', 'low', 'medium', 'high'], defaultThinkingLevel: 'medium' },
        { ...doubaoModel, id: 'deepseek-v4.1-flash-task', name: 'DeepSeek V4.1 Flash (任务)', enabled: false,
          reasoning: true, nativeThinkingLevels: ['off', 'low', 'medium', 'high'] },
        { ...doubaoModel, id: 'glm-5.4', name: 'GLM-5.4', enabled: false, reasoning: false },
      ],
      selection: { enabledModelIds: ['deepseek-v4.1-flash'], overrides: {} },
    },
  }

  function doctor(doc) {
    const findings = []
    const add = (id, detail, ok = true) => findings.push({ id, detail, ok })
    const disabled = 'disabled in plugin settings'
    add('plugin-enabled', 'enabled')
    add('source-workbuddy', doc.sources.workbuddy ? 'enabled' : disabled)
    const endpoints = []
    for (const source of ['trae', 'qoder']) {
      const { accounts, gateways } = doc[source]
      const regions = gateways.map(({ region, models, port }) => {
        const label = (source === 'trae' ? 'Trae' : 'Qoder') + (region === 'cn' ? ' CN' : ' Intl')
        endpoints.push([label, 'http://127.0.0.1:' + port + '/v1'])
        const usable = accounts.filter(row => row.region === region && !row.disabled && !row.expired).length
        return { usable, detail: region + ': ' + usable + ' usable, ' + models + ' models' }
      })
      add('source-' + source, regions.map(row => row.detail).join(', ') || disabled, regions.every(row => row.usable > 0))
    }
    const models = doubao.automatic ? [...profiles.values()].flatMap(row => row.enabledModelIds) : doc.doubao.selection.enabledModelIds
    const count = new Set(models).size
    const accountInfo = doc.doubao.activeAccountId ? 'Enabled models: ' + count : 'Select a Doubao Work account'
    add('source-doubao', doc.sources.doubao ? accountInfo : disabled, !doc.sources.doubao || count > 0)
    const ready = doc.accounts.filter(row => !row.disabled && !row.cooling).length
    const active = Object.keys(doc.shims).length > 0
    add('accounts', active ? 'Accounts found: ' + doc.accounts.length : disabled, !active || doc.accounts.length > 0)
    add('rotation', active ? 'Ready accounts: ' + ready + '/' + doc.accounts.length : disabled, !active || ready > 0)
    add('at-rest-key', 'no at-rest key failure')
    add('host-registered-providers', 'the host is serving every provider this plugin declares')
    for (const [region, shim] of Object.entries(doc.shims)) {
      const label = region === 'cn' ? 'WB CN' : 'WB Intl'
      endpoints.push([label, shim.baseUrl])
      add(label + ': endpoint', 'listening on ' + shim.baseUrl)
      add(label + ': models', 'Models: ' + doc.models.filter(model => model.region === region).length)
      add(label + ': declared', 'registered with the running host')
    }
    for (const [label, url] of endpoints) add(label + ': published address', 'matches the endpoint this gateway bound (' + url + ')')
    add('declaration-written', 'up to date')
    const ok = findings.every(row => row.ok)
    const report = ['WTQ Pool doctor (demo)', new Date().toISOString(), 'overall: ' + (ok ? 'PASS' : 'FAIL'), '',
      ...findings.map(row => (row.ok ? 'PASS  ' : 'FAIL  ') + row.id + ' - ' + row.detail)].join('\n')
    return { ok, findings, report }
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
  const month = today.slice(0, 7)
  const copy = value => JSON.parse(JSON.stringify(value))
  const growthDetails = {}
  const progress = [16, 9, 3, 0, 8]
  const tiers = [
    { tier: '7d', days: 7, credit: 0, energy: 2 },
    { tier: '14d', days: 14, credit: 50, energy: 3 },
    { tier: '28d', days: 28, credit: 150, energy: 5 },
  ]
  state.growth.read.rows.forEach((row, index) => {
    row.label = state.accounts.find(account => account.id === row.id).label
    row.days = progress[index]
    row.tierList = tiers.map(tier => ({ ...tier, status: row.days < tier.days ? 'locked' : index === 0 && tier.days === 7 ? 'claimed' : 'unlocked' }))
    row.tiers = row.tierList.filter(tier => tier.status === 'unlocked').length
    const next = row.tierList.find(tier => tier.days > row.days)
    row.nextTier = next.tier
    row.nextTierRemaining = next.days - row.days
    const domestic = row.region === 'cn'
    const cells = Array.from({ length: Number(today.slice(8)) }, (_, day) => ({
      date: month + '-' + String(day + 1).padStart(2, '0'),
      score: day >= Number(today.slice(8)) - row.days ? 2 : day % 3 === 0 || day === Number(today.slice(8)) - row.days - 1 ? 0 : 2,
    }))
    growthDetails[row.id] = {
      buddy: domestic && !row.failed ? { id: 1, name: '猫猫' } : null,
      heatmap: { today: { date: today, score: 2, is_active: true }, cells },
      travel: domestic ? {
        locations: [{ id: 1, name: '咖啡馆' }, { id: 2, name: '商场店铺' }, { id: 3, name: '健身房' }, { id: 4, name: '古镇客栈' }],
        status: { state: index === 0 ? 'arrived' : index === 1 ? 'idle' : 'traveling',
          location: { id: 4, name: '古镇客栈' }, arrive_at: Math.floor(Date.now() / 1000) + 3600,
          daily_limit_reached: false, reward_credit: 9 },
      } : {},
      lottery: { chances: row.lottery, module: { enabled: domestic } },
      errors: row.failed ? { heatmap: '演示：账号登录已失效' } : {},
    }
    if (row.failed) {
      growthDetails[row.id].heatmap = null
      growthDetails[row.id].travel = {}
    }
  })
  state.growth.read.failed = state.growth.read.rows.filter(row => row.failed).length

  function growthAction({ id, action, value }) {
    const row = state.growth.read.rows.find(item => item.id === id)
    const details = growthDetails[id]
    let result = {}
    switch (action) {
      case 'streak': {
        const tier = row.tierList.find(item => item.tier === value)
        if (tier.status !== 'unlocked') throw new Error('该档位当前不可领取')
        tier.status = 'claimed'
        row.tiers -= 1
        row.makeupCards += 1
        if (details.lottery.module.enabled) details.lottery.chances += 1
        result = { credit_granted: tier.credit, cards_granted: 1, chances_granted: details.lottery.module.enabled ? 1 : 0 }
        break
      }
      case 'lottery':
        if (details.lottery.chances <= 0) throw new Error('抽奖次数已达上限')
        details.lottery.chances -= 1
        result = { prize_name: '10 积分', prize_type: 'credit', credit: 10 }
        break
      case 'travelClaim':
        if (details.travel.status.state !== 'arrived') throw new Error('旅行尚未到达')
        details.travel.status.state = 'idle'
        result = { credit: details.travel.status.reward_credit }
        break
      case 'travelDepart':
        details.travel.status = { state: 'traveling', location: details.travel.locations.find(item => item.id === value),
          arrive_at: Math.floor(Date.now() / 1000) + 3600, daily_limit_reached: true }
        break
      case 'makeup': {
        const cell = details.heatmap.cells.find(item => item.date === value)
        if (cell.score > 0 || row.makeupCards === 0) throw new Error('当前日期不可补签')
        cell.score = 1
        row.makeupCards -= 1
        break
      }
      default: throw new Error('不支持的成长操作')
    }
    row.lottery = details.lottery.chances
    const credit = result.credit_granted ?? result.reward_credit ?? result.credit ?? 0
    const account = state.accounts.find(item => item.id === id)
    if (account.credits && credit) addCredits(account.credits, credit)
    return result
  }

  async function invokeGrowth(channel, payload) {
    if (channel === 'xd.growthState') {
      state.growth.read.readAt = Date.now()
      return { growth: copy(growthRead()), readEpoch: state.growth.readEpoch }
    }
    if (channel === 'xd.growthDetails') return { details: copy(growthDetails[payload.id]) }
    if (channel === 'xd.growthAction') return { result: growthAction(payload) }
    if (channel === 'xd.growthRun') {
      const detail = { accounts: 0, makeup: 0, activity: 0, streak: 0, lottery: 0, failed: 0 }
      const travel = { departed: 0, claimed: 0, failed: 0, credit: 0 }
      let credit = 0
      for (const row of growthRead().rows.filter(item => !item.failed)) {
        detail.accounts += 1
        for (const tier of row.tierList.filter(item => item.status === 'unlocked')) {
          credit += growthAction({ id: row.id, action: 'streak', value: tier.tier }).credit_granted
          detail.streak += 1
        }
        while (growthDetails[row.id].lottery.module.enabled && row.lottery > 0) {
          credit += growthAction({ id: row.id, action: 'lottery' }).credit
          detail.lottery += 1
        }
        const trip = growthDetails[row.id].travel.status
        if (trip?.state === 'arrived') {
          travel.credit += growthAction({ id: row.id, action: 'travelClaim' }).credit
          travel.claimed += 1
        } else if (trip?.state === 'idle' && !trip.daily_limit_reached) {
          growthAction({ id: row.id, action: 'travelDepart', value: 4 })
          travel.departed += 1
        }
      }
      const growth = { credit: credit + travel.credit, streak: detail.streak, failed: 0, detail, travel }
      state.growth.last = { at: new Date().toISOString(), ...growth }
      return { state: snapshot(), growth }
    }
    throw new Error('不支持的成长操作')
  }
  const { doubao } = state
  const profiles = new Map(doubao.accounts.map(({ id }) => [id, copy(doubao.selection)]))
  const pool = source => source === 'workbuddy' ? state : state[source]
  const available = (source, region) => state.sources[source] && !state.disabledRegions.includes(source + ':' + region)
  const enabledAccounts = source => pool(source).accounts.filter(row => available(source, row.region) && !row.disabled && !row.removed)

  function growthRead() {
    const ids = new Set(enabledAccounts('workbuddy').map(row => row.id))
    const rows = state.growth.read.rows.filter(row => ids.has(row.id))
    return { ...state.growth.read, rows, accounts: rows.length, failed: rows.filter(row => row.failed).length }
  }

  // Keep parked regions and per-account choices in the demo until the page reloads.
  function snapshot() {
    const doc = copy(state)
    doc.growth.read = copy(growthRead())
    for (const source of ['workbuddy', 'trae', 'qoder']) {
      const view = source === 'workbuddy' ? doc : doc[source]
      view.removedAccounts = view.accounts.filter(row => row.removed)
      view.accounts = view.accounts.filter(row => !row.removed && available(source, row.region))
      if (source === 'workbuddy') {
        doc.models = doc.models.filter(model => available(source, model.region))
        for (const region of Object.keys(doc.shims)) {
          if (!available(source, region)) delete doc.shims[region]
          const candidates = doc.accounts.filter(row => row.region === region && !row.disabled && !row.cooling)
          const chosen = candidates.find(row => row.id === doc.preferredAccountIds[region]) ?? candidates[0]
          for (const row of doc.accounts.filter(row => row.region === region)) {
            row.preferred = row.id === doc.preferredAccountIds[region]
            row.active = row === chosen
          }
        }
      } else {
        view.gateways = view.gateways.filter(row => available(source, row.region))
      }
    }
    doc.doubao.enabled = doc.sources.doubao
    if (!doc.sources.doubao || !doubao.activeAccountId) doc.doubao.models = []
    if (!doc.sources.doubao) doc.doubao.accounts = []
    for (const model of doc.models) model.alias = doc.selectionByRegion[model.region].overrides[model.id]?.alias
    for (const gateway of [...doc.trae.gateways, ...doc.qoder.gateways]) {
      gateway.models = gateway.selection.enabledModelIds.length
      for (const model of gateway.roster) model.alias = gateway.selection.overrides[model.id]?.alias
    }
    doc.doubao.selection = copy(profiles.get(doubao.activeAccountId) ?? { enabledModelIds: [], overrides: {} })
    for (const model of doc.doubao.models) {
      model.enabled = doc.doubao.selection.enabledModelIds.includes(model.id)
      model.alias = doc.doubao.selection.overrides[model.id]?.alias
    }
    for (const row of doc.doubao.accounts) row.active = row.id === doubao.activeAccountId
    return doc
  }

  function saveModels({ gateway, selection, overrideEdits }) {
    const [source, region] = gateway.split(':')
    const saved = region ? state[source].gateways.find(row => row.region === region).selection : state.selectionByRegion[source]
    saved.enabledModelIds = selection.enabledModelIds
    for (const [id, names] of Object.entries(overrideEdits)) {
      const fields = saved.overrides[id] ?? {}
      for (const name of names) delete fields[name]
      Object.assign(fields, selection.overrides[id])
      if (Object.keys(fields).length) saved.overrides[id] = fields
      else delete saved.overrides[id]
    }
  }

  function addCredits(credits, amount) {
    credits.total += amount
    let rewards = credits.packages.find(row => row.packageName === '签到奖励')
    if (!rewards) {
      rewards = { packageName: '签到奖励', remain: 0, size: 0 }
      credits.packages.push(rewards)
    }
    rewards.remain += amount
    rewards.size += amount
  }

  function claim(source, id) {
    let claimed = 0
    for (const row of enabledAccounts(source)) {
      if (id && row.id !== id) continue
      const check = row.checkin
      if (!check || check.todayCheckedIn || check.deviceCheckedIn) continue
      if (source === 'doubao') {
        if (check.status !== 'pending') continue
        check.status = 'success'
        row.quota.available += check.reward
        row.quota.windows.push({ name: '签到奖励', category: '活动赠送', remaining: check.reward, total: check.reward, resetAt: iso(2) })
      } else {
        if (!check.active) continue
        check.todayCredit = check.dailyCredit ?? check.amount
        const credits = row.credits ?? row.usage.credits
        addCredits(credits, check.todayCredit)
      }
      check.todayCheckedIn = true
      claimed++
    }
    return { claimed, skipped: 0, failed: 0 }
  }

  async function invoke(channel, payload = {}) {
    const { source = 'workbuddy', region, accountId, enabled } = payload
    const group = pool(source)
    const account = group.accounts.find(row => row.id === accountId)
    const preferred = group.preferred ?? state.preferredAccountIds
    switch (channel) {
      case 'xd.state': case 'xd.rescan': case 'xd.fetchModels': case 'xd.doubao.refreshModels': break
      case 'xd.startLogin': case 'xd.startQoderLogin': case 'xd.doubao.startLogin':
        throw new Error(document.documentElement.lang === 'en'
          ? 'Demo accounts only. Sign in from the installed plugin.' : '演示页仅使用示例账号，请在插件内登录。')
      case 'xd.saveSourceAccounts': {
        const rows = group.accounts.filter(row => row.region === region && row.local)
        for (const row of rows) row.managed = true
        return { count: rows.length, state: snapshot() }
      }
      case 'xd.deleteSourceAccount':
        if (account.local) account.managed = false
        else {
          group.accounts = group.accounts.filter(row => row !== account)
          if (preferred[region] === accountId) preferred[region] = ''
        }
        return { state: snapshot() }
      case 'xd.setSource':
        state.sources[source] = enabled
        if (source === 'workbuddy') state.growth.readEpoch++
        break
      case 'xd.setRegionEnabled': {
        const key = source + ':' + region
        state.disabledRegions = state.disabledRegions.filter(value => value !== key)
        if (!enabled) state.disabledRegions.push(key)
        if (source === 'workbuddy') state.growth.readEpoch++
        break
      }
      case 'xd.distribution': case 'xd.sourceDistribution': group.distribution = payload.distribution; break
      case 'xd.preferAccount': case 'xd.preferSourceAccount': preferred[region] = accountId; break
      case 'xd.setAccountState':
        if (payload.state === 'deleted') state.accounts = state.accounts.filter(row => row !== account)
        account.disabled = payload.state === 'disabled'
        account.removed = payload.state === 'removed'
        if (preferred[region] === accountId) preferred[region] = ''
        if (source === 'workbuddy') state.growth.readEpoch++
        break
      case 'xd.setCreditReserve': account.creditReserve = payload.reserve; break
      case 'xd.resetCooldowns':
        for (const row of state.accounts) {
          if (!row.hold) Object.assign(row, { cooling: false, cooldownUntil: null, modelCooldowns: [], rateLimitHits: 0 })
        }
        break
      case 'xd.setComposerPoints': state.showComposerPoints = enabled; break
      case 'xd.setAutoCheckin':
        Object.assign(state.autoCheckin, payload)
        if (payload.hours) state.autoCheckin.hours = payload.hours.length ? payload.hours.sort((a, b) => a - b) : [9]
        break
      case 'xd.keepAlive': state.keepAlive.at = iso(0); break
      case 'xd.checkin': case 'xd.sourceCheckin': {
        const { claimed } = claim(source, accountId)
        return { state: snapshot(), result: { outcome: claimed ? 'claimed' : 'skipped', credit: account.checkin.todayCredit } }
      }
      case 'xd.checkinAll': case 'xd.runCheckinNow': {
        const batch = channel === 'xd.checkinAll'
        const wanted = name => (!batch || source === name) && available(name, 'cn')
        const slot = today + 'T' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', timeZone: 'Asia/Shanghai' })
        const last = { manual: true, slot, at: iso(0), workbuddy: wanted('workbuddy') }
        if (last.workbuddy) Object.assign(last, claim('workbuddy'))
        if (wanted('trae')) last.trae = claim('trae')
        if (wanted('doubao')) last.doubao = claim('doubao')
        if (!batch && last.workbuddy) {
          const { growth } = await invokeGrowth('xd.growthRun')
          last.growth = growth
          last.travel = growth.travel
        }
        state.autoCheckin.last = last
        if (batch) return { state: snapshot(), ...last }
        break
      }
      case 'xd.doubao.selectAccount':
        doubao.automatic = !accountId
        doubao.activeAccountId = accountId || doubao.activeAccountId
        break
      case 'xd.doubao.deleteAccount':
        doubao.accounts = doubao.accounts.filter(row => row.id !== accountId)
        profiles.delete(accountId)
        if (accountId === doubao.activeAccountId) doubao.activeAccountId = doubao.automatic ? doubao.accounts[0]?.id : undefined
        break
      case 'xd.doubao.refreshQuota': {
        const row = doubao.accounts.find(row => row.id === accountId)
        row.quota.updatedAt = iso(0)
        return { doubao: { accounts: [copy(row)] } }
      }
      case 'xd.doubao.checkin': claim('doubao', accountId); break
      case 'xd.doubao.saveModels':
        profiles.set(accountId, { enabledModelIds: payload.enabledModelIds, overrides: payload.overrides })
        doubao.modelRevision++
        break
      case 'xd.saveModels': saveModels(payload); break
      case 'xd.doctor': return doctor(snapshot())
      default: return invokeGrowth(channel, payload)
    }
    return snapshot()
  }
  const api = { state, invoke, invokeGrowth }

  if (typeof module !== 'undefined' && module.exports) module.exports = api
  if (typeof window !== 'undefined') window.__previewData = api
})();
