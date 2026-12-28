import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { AuthError, BrowserLoginManager, browserCandidates, requestInBrowser } from './doubao-dock/auth.js'
import { checkinWithBrowser, getCheckinStatusWithBrowser } from './doubao-dock/browser-checkin.js'
import { DoubaoClient, DoubaoError } from './doubao-dock/doubao/client.js'
import { IMAGE_CHAT_ID, IMAGE_TASK_ID } from './doubao-dock/doubao/image-routing.js'
import { hasAvailablePoints, storableModel, withMenuContext, type CheckinResult } from './doubao-dock/doubao/protocol.js'
import { DockStore } from './doubao-dock/store.js'
import { tryLockEntry } from './doubao-dock/file-io.js'
import { FileConversationStore, type ConversationStore } from './doubao-dock/conversations.js'
import { getAccountScheduler, resumeAccountScheduler, retireAccountScheduler } from './doubao-dock/doubao/request-scheduler.js'
import { cookiePairs, sessionIdCookie } from './doubao-dock/identity.js'
import { MAX_CATALOG_MODELS } from './doubao-dock/validation.js'
import {
  defaultThinkingLevelForModel,
  HOST_THINKING_LEVELS,
  nativeThinkingLevelsForModel,
  supportsThinkingLevel,
  thinkingLevelsForModel,
} from './doubao-dock/thinking-levels.js'
import { zonedDay } from './checkin-time.js'
import { safeMessage } from './loopback'
import { uniqueSourceLabels } from './source-pool.js'
import type { AccountDistribution } from './accounts'
import type { Account, CheckinCheck, CheckinStatus, DockState, ModelConfig, QuotaSummary } from './doubao-dock/types.js'

export { PROVIDER_ID as DOUBAO_PROVIDER_ID, PROVIDER_NAME as DOUBAO_PROVIDER_NAME } from './doubao-dock/protocol/host.js'

const DOUBAO_DATA_DIR = 'doubao-work'

type Candidate = { id: string; model: ModelConfig; quota: QuotaSummary | undefined }
type ModelRefresh = { startedAt: number; enableModelId?: string }
interface AccountPool {
  distribution(): AccountDistribution
  pick(accounts: Candidate[], advance?: boolean): Candidate
}

function distinguishDoubaoModes(models: ModelConfig[], enabledOnly = false): ModelConfig[] {
  const chatNames = new Set(models.filter(model => model.requestMode === 'chat' && (!enabledOnly || model.enabled)).map(model => model.alias || model.name))
  for (const model of models) {
    if (model.requestMode === 'task' && !model.alias && chatNames.has(model.name)) model.name += ' (任务)'
  }
  return models
}

export class DoubaoWorkService {
  private store?: DockStore
  private pool?: AccountPool
  private routeModels?: DockStore['modelsFor']
  private login?: BrowserLoginManager
  private readonly modelRequests = new Map<string, ModelRefresh>()
  private modelLifetime = new AbortController()
  private readonly modelErrors = new Map<string, string>()
  private selectionRequest = 0
  private enabled = true
  private storageError = ''
  private accountErrors?: { accountId: string; setup?: string; request?: string }
  private conversations?: ConversationStore
  private readonly checkinRunning = new Set<string>()
  private checkinBrowsers: string[] = []
  private adapterError = ''
  private changed: () => void = () => {}
  private modelsChanged: () => void = () => {}

  setChangeHandler(onChanged: () => void): void {
    this.changed = onChanged
  }

  setModelsChangeHandler(onChanged: () => void): void {
    this.modelsChanged = onChanged
  }

  setAdapterState(conversations: ConversationStore | undefined, message = ''): void {
    this.conversations = conversations
    this.adapterError = message
    if (message) void this.login?.cancel()
    this.changed()
  }

  initialize(dataDirectory: string, enabled: boolean, pool?: AccountPool): void {
    this.cancelModelRefresh()
    this.pool = pool
    this.checkinBrowsers = browserCandidates()
    void this.login?.cancel()
    this.login = undefined
    if (!dataDirectory) {
      this.store = undefined
      this.enabled = enabled
      this.storageError = 'Doubao Work local storage is unavailable.'
      this.changed()
      this.modelsChanged()
      throw new Error(this.storageError)
    }
    try {
      this.store = new DockStore(join(dataDirectory, DOUBAO_DATA_DIR))
    } catch (error) {
      this.store = undefined
      this.storageError = error instanceof Error ? safeMessage(error) : 'Doubao Work account storage could not be opened.'
      this.modelsChanged()
      throw error
    }
    this.storageError = ''
    this.accountErrors = undefined
    this.enabled = enabled
    const store = this.store
    void store.migrate().then(() => {
      if (store !== this.store || !this.enabled) return
      const accounts = this.isAutomatic() ? store.allAccounts() : [this.getAccount()].filter((account): account is Account => account !== undefined)
      if (accounts.some(account => !store.modelsFor(account.id).length)) return this.refreshModels()
    }).catch(() => {})
    this.login = new BrowserLoginManager({
      directory: store.directory,
      onSession: async (session, identity, signal) => {
        const saved = await store.saveSession(session, identity, identity.nickname?.slice(0, 80), 'browser', signal)
        if (store !== this.store) return
        resumeAccountScheduler(saved.id)
        if (saved.id === this.getAccount()?.id) this.accountErrors = undefined
        this.changed()
        this.modelsChanged()
        if (this.isAutomatic()) await this.refreshModels(signal).catch(() => {})
      },
    })
    this.modelsChanged()
  }

  async stop(): Promise<void> {
    this.cancelModelRefresh()
    const login = this.login
    this.login = undefined
    this.store = undefined
    await login?.cancel()
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return
    this.enabled = enabled
    if (!enabled) {
      this.cancelModelRefresh()
      void this.login?.cancel()
    }
    this.changed()
    this.modelsChanged()
  }

  private cancelModelRefresh(): void {
    this.selectionRequest++
    this.modelLifetime.abort()
    this.modelLifetime = new AbortController()
    this.modelRequests.clear()
    this.modelErrors.clear()
  }

  getModelCatalog() {
    if (!this.store || !this.enabled || this.adapterError) return { automatic: false, models: [] }
    const { automatic, models } = this.store.modelCatalog()
    return { automatic, models: distinguishDoubaoModes(models, true) }
  }

  getModels(accountId?: string): ModelConfig[] {
    if (!accountId) return this.getModelCatalog().models
    if (!this.store) return []
    return this.routeModels?.(accountId) ?? this.store.modelsFor(accountId)
  }

  getComposerModel(modelId: string): { contextWindow: number } | undefined {
    const account = this.getAccount()
    if (!account || !this.store) return
    if (this.isAutomatic()) return this.store.composerModel(modelId)
    const model = this.store.modelsFor(account.id).find(row => row.enabled && row.id === modelId)
    return model ? { contextWindow: model.contextWindow } : undefined
  }

  getAccount(): Account | undefined {
    if (!this.enabled || this.adapterError) return undefined
    return this.store?.account()
  }

  isAutomatic(): boolean {
    return this.store?.automaticMode() === true
  }

  isCurrent(account: Account): boolean {
    return sameLogin(this.getAccount(), account)
  }

  isRequestCurrent(account: Account): boolean {
    return this.enabled && !this.adapterError && sameLogin(this.store?.requestAccount(account.id), account)
  }

  composerAccounts(modelId: string) {
    if (!this.enabled || this.adapterError || !this.store) return []
    const panel = this.store.panelState(true, modelId)
    const pool = this.store.requestPool(modelId)
    const ready = pool?.candidates.filter(({ id }) => {
      try { getAccountScheduler(id).assertAvailable(); return true }
      catch { return false }
    }) ?? []
    const candidates = this.fundedCandidates(ready)
    const next = panel.automatic ? (candidates.length ? (this.pool?.pick(candidates, false) ?? candidates[0])?.id : undefined) : panel.activeAccountId
    const labels = uniqueSourceLabels(panel.accounts, account => account.label, account => account.id)
    return panel.accounts.map((account, index) => ({
      ...account,
      label: labels[index],
      active: account.id === next,
      preferred: !panel.automatic && account.id === panel.activeAccountId,
    }))
  }

  private panelAccountRows(panel: ReturnType<DockStore['panelState']>) {
    const labels = uniqueSourceLabels(panel.accounts, account => account.label, account => account.id)
    return panel.accounts.map((row, index) => ({
      id: row.id,
      label: labels[index],
      active: row.id === panel.activeAccountId,
      quota: row.quota,
      checkin: this.checkinRunning.has(row.id)
        ? { ...(todayCheckin(row.checkin, row.checkinCheck) ?? {}), running: true }
        : todayCheckin(row.checkin, row.checkinCheck),
    }))
  }

  private panelAccountRow(accountId: string) {
    const store = this.requireStore()
    const panel = store.panelState(this.enabled && !this.adapterError)
    return this.panelAccountRows(panel).find(row => row.id === accountId)
  }

  private fundedCandidates(ready: Candidate[]): Candidate[] {
    const now = Date.now()
    const funded = ready.filter(({ quota }) => hasAvailablePoints(quota, now))
    return funded.length ? funded : ready
  }

  routeRequest(model: ModelConfig, owner?: string, needs?: { images?: boolean; tools?: boolean; reasoning?: string }, fitsContext?: (account: Account, model: ModelConfig) => boolean) {
    if (!this.enabled || this.adapterError) return
    const pool = this.store?.requestPool(model.id, owner)
    if (!pool) return
    // An existing conversation keeps its owner and that owner's own settings.
    // New conversations use each candidate's own profile; only the request's
    // actual needs (image, tools, reasoning level) narrow the pool.
    let matches = pool.candidates.filter(row => supportsRequest(row.model, model, needs))
    if (matches.length && !owner && fitsContext) {
      // The adapter calls getModels(id) synchronously to check each account's image tools.
      const previous = this.routeModels
      this.routeModels = pool.modelsFor
      try {
        matches = matches.filter(row => fitsContext(this.requireAccount(row.id, pool), row.model))
      } finally {
        this.routeModels = previous
      }
      if (!matches.length) throw new DoubaoError('没有已启用此模型且能容纳当前提示词的豆包账号。', 'CONTEXT_WINDOW_EXCEEDED', 413, undefined, true)
    }
    if (!matches.length) {
      if (owner) throw new DoubaoError('此会话的原账号或模型已不可用，请检查原账号的模型设置或新建会话。', 'HISTORY_TRANSFER_REQUIRED', 409, undefined, true)
      throw new DoubaoError('没有已启用此模型且满足当前配置的豆包账号。', 'UNKNOWN_MODEL', 422)
    }
    let selected = matches[0]!
    if (!owner) {
      let blocked: unknown
      const ready = matches.filter(({ id }) => {
        try { getAccountScheduler(id).assertAvailable() }
        catch (error) { blocked ??= error; return false }
        return true
      })
      if (!ready.length) throw blocked
      const candidates = this.fundedCandidates(ready)
      selected = this.pool?.pick(candidates) ?? candidates[0]!
    }
    return {
      account: this.requireAccount(selected.id, pool),
      model: selected.model,
    }
  }

  createClient(account: Account): DoubaoClient {
    return new DoubaoClient({
      session: account.session,
      accountId: account.id,
      userId: account.identity?.userId,
      browserRequest: (url, init, signal) => {
        const directory = this.store?.directory
        if (!directory || !this.isSavedCurrent(account)) throw new Error('豆包账号已移除或会话已更新，已停止网页重试。')
        return requestInBrowser(account.session, directory, url, init, signal)
      },
      onSessionChanged: async (cookie, startedAt) => {
        const store = this.store
        if (!store) return
        try {
          const saved = await store.mutate(state => {
            if (this.store !== store) return
            const row = state.accounts.find(candidate => sameLogin(candidate, account))
            if (!row) return
            const previous = cookiePairs(account.session.cookie)
            const merged = cookiePairs(row.session.cookie)
            // Merge new fields from a late response without reverting concurrent updates.
            const newer = row.cookieRequestedAt !== account.cookieRequestedAt && (row.cookieRequestedAt ?? 0) > startedAt
            for (const [name, value] of cookiePairs(cookie)) {
              if (previous.get(name) === value || (newer && merged.get(name) !== previous.get(name))) continue
              merged.set(name, value)
            }
            if (!newer) row.cookieRequestedAt = startedAt
            row.session.cookie = [...merged].map(([name, value]) => `${name}=${value}`).join('; ')
            return true
          })
          // Keep the adapter's cache key aligned with the cookies this client holds.
          if (saved) account.session.cookie = cookie
        } catch {
          if (store === this.store) this.setAccountError(account, 'setup', 'Doubao Work could not save a refreshed browser session. Sign in again.')
        }
      },
    })
  }

  recordRequestResult(account: Account, error?: unknown): void {
    if (error instanceof DoubaoError && (error.local || error.status === 422)) return
    const message = error === undefined ? '' : error instanceof Error ? safeMessage(error) : 'Doubao Work request failed.'
    this.setAccountError(account, 'request', message)
  }

  private setAccountError(account: Account, kind: 'setup' | 'request', message: string): void {
    const previous = this.accountErrors?.accountId === account.id ? this.accountErrors : undefined
    if ((previous?.[kind] ?? '') === message) return
    try {
      if (!this.isCurrent(account)) return
    } catch {
      // The panel reports storage errors independently of the operation result.
      this.changed()
      return
    }
    this.accountErrors = { ...previous, accountId: account.id, [kind]: message }
    this.changed()
  }

  async state(): Promise<Record<string, unknown>> {
    const store = this.store
    const distribution = this.pool?.distribution() ?? 'priority'
    if (!store) return { enabled: this.enabled, automatic: false, distribution, accounts: [], models: [], error: this.storageError || this.adapterError || 'Doubao Work source is not initialized.' }
    let panel
    try {
      panel = store.panelState(this.enabled && !this.adapterError)
    } catch (error) {
      return { enabled: this.enabled, automatic: false, distribution, accounts: [], models: [], error: safeMessage(error) }
    }
    const { accounts, activeAccountId, models, needsLogin } = panel
    const panelRows = this.panelAccountRows(panel)
    if (this.accountErrors?.accountId !== activeAccountId) this.accountErrors = undefined
    const modelError = accounts.flatMap(({ id, label }) => {
      const message = this.modelErrors.get(id)
      if (!message || !panel.automatic && id !== activeAccountId) return []
      return [panel.automatic ? `${label}：${message}` : message]
    }).join('；')
    return {
      enabled: this.enabled,
      checkinSupported: this.checkinBrowsers.some(existsSync),
      automatic: panel.automatic,
      distribution,
      accounts: panelRows,
      activeAccountId,
      modelRevision: panel.modelRevision,
      selection: {
        enabledModelIds: models.filter(model => model.enabled).map(model => model.id),
        overrides: Object.fromEntries(models.flatMap(model => {
          const override = modelOverride(model)
          return override ? [[model.id, override]] : []
        })),
      },
      login: this.login?.status(),
      models: distinguishDoubaoModes(models).map(model => ({
        id: model.id,
        name: model.name,
        alias: model.alias,
        enabled: model.enabled,
        contextWindow: model.contextWindow,
        nativeContextWindow: model.nativeContextWindow ?? model.contextWindow,
        maxContextWindow: model.maxContextWindow ?? model.contextWindow,
        contextLengthOptions: model.contextLengthOptions,
        maxTokens: model.maxTokens,
        nativeMaxOutputTokens: model.nativeMaxOutputTokens ?? model.maxTokens,
        ...(model.outputBudgetCeiling === undefined ? {} : { outputBudgetCeiling: model.outputBudgetCeiling }),
        images: model.images,
        nativeImages: model.nativeImages,
        reasoning: model.reasoning,
        tools: model.tools,
         ...(nativeThinkingLevelsForModel(model).length ? { nativeThinkingLevels: nativeThinkingLevelsForModel(model) } : {}),
         ...(thinkingLevelsForModel(model).length ? { thinkingLevels: thinkingLevelsForModel(model) } : {}),
         ...(defaultThinkingLevelForModel(model) === undefined ? {} : { defaultThinkingLevel: defaultThinkingLevelForModel(model) }),
      })),
      error: this.adapterError || modelError || this.accountErrors?.setup || this.accountErrors?.request || '',
      needsLogin,
    }
  }

  async startLogin() {
    if (this.adapterError) throw new Error(this.adapterError)
    if (!this.enabled || !this.login) throw new Error('Doubao Work source is disabled.')
    return await this.login.start()
  }

  pollLogin() {
    const status = this.login?.status() ?? { state: 'idle', message: '' }
    if (status.state === 'success') {
      this.changed()
      return { status: 'ok' as const }
    }
    if (status.state === 'error' || status.state === 'cancelled') {
      this.changed()
      return { status: status.state, message: status.message }
    }
    return { status: status.state === 'idle' ? 'cancelled' as const : 'pending' as const }
  }

  async cancelLogin() {
    if (!this.login) return { state: 'idle', message: '' }
    return this.login.cancel()
  }

  async selectAccount(id: string, modelId?: string): Promise<void> {
    const store = this.requireStore()
    const request = ++this.selectionRequest
    if (id && modelId && !store.modelsFor(id).some(model => model.id === modelId)) {
      await this.refreshModels(undefined, this.requireAccount(id))
    }
    await store.mutate(state => {
      if (request !== this.selectionRequest || store !== this.store) throw new Error('已选择其他账号。')
      if (id === '') {
        state.automatic = true
        state.activeAccountId ??= state.accounts[0]?.id ?? null
        return
      }
      if (!state.accounts.some(account => account.id === id)) throw new Error('Doubao Work account was not found.')
      if (modelId) {
        const model = state.modelProfiles?.[id]?.find(row => row.id === modelId)
        if (!model) throw new Error('该豆包账号的模型目录中没有当前模型。')
        model.enabled = true
      }
      delete state.automatic
      state.activeAccountId = id
    })
    this.accountErrors = undefined
    this.changed()
    this.modelsChanged()
    if (this.isAutomatic()) {
      const discovery = this.refreshModels(undefined, undefined, modelId).catch(() => {})
      if (!modelId) await discovery
    }
  }

  async deleteAccount(id: string): Promise<void> {
    const store = this.requireStore()
    const conversations = this.conversations ?? new FileConversationStore(join(store.directory, 'conversations'))
    await store.deleteAccount(id, conversations)
    this.modelRequests.delete(id)
    this.modelErrors.delete(id)
    retireAccountScheduler(id)
    if (!this.getAccount()) this.accountErrors = undefined
    this.changed()
    this.modelsChanged()
  }

  async saveEnabledModels(
    ids: string[], expectedAccountId: string, rawOverrides: unknown = {},
    knownModelIds?: ReadonlySet<string>, expectedRevision?: number,
  ): Promise<void> {
    const enabled = new Set(ids)
    if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) throw new Error('Doubao Work model overrides are invalid.')
    const overrides = rawOverrides as Record<string, unknown>
    const store = this.requireStore()
    await store.mutate(state => {
      if (this.store !== store || !this.enabled || this.adapterError || state.activeAccountId !== expectedAccountId) {
        throw new Error('Doubao Work account changed. Reload the model list and try again.')
      }
      if (expectedRevision !== undefined && expectedRevision !== state.modelRevision) {
        throw new Error('豆包工作模型设置已变化，请刷新后再保存。')
      }
      const catalog = state.modelProfiles?.[expectedAccountId] ?? []
      const editable = (model: ModelConfig) => !knownModelIds || knownModelIds.has(model.id)
      if (!catalog.some(model => editable(model) && enabled.has(model.id))) throw new Error('请刷新豆包工作模型目录并选择至少一个可用模型。')
      const editedThinking = new Set<string>()
      const models = catalog.map(model => {
        if (!editable(model)) return model
        const raw = overrides[model.id]
        const override = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
        const { alias, supportsImages, contextWindow, maxOutputTokens } = override
        // The menu may have shrunk since editing began. Keep the preference and
        // cap only the effective budget. The store validates both on commit.
        if (contextWindow !== undefined && typeof contextWindow !== 'number') throw new Error(`Invalid context window for ${model.name}.`)
        if (maxOutputTokens !== undefined && typeof maxOutputTokens !== 'number') throw new Error(`Invalid output limit for ${model.name}.`)
        if (alias !== undefined && (typeof alias !== 'string' || alias.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(alias))) throw new Error(`Invalid model alias for ${model.name}.`)
        if (supportsImages !== undefined && typeof supportsImages !== 'boolean') throw new Error(`Invalid image input setting for ${model.name}.`)
        const next = {
          ...model, ...modelBudgets(model, contextWindow, maxOutputTokens), alias: alias?.trim() || undefined,
          enabled: enabled.has(model.id), preferredImages: supportsImages, images: supportsImages ?? model.nativeImages ?? model.images,
        }
        applyThinkingPreferences(model, next, override)
        if (!isDeepStrictEqual(next.thinkingLevels, model.thinkingLevels) || next.defaultThinkingLevel !== model.defaultThinkingLevel) {
          editedThinking.add(model.id)
        }
        return next
      })
      state.modelProfiles = { ...state.modelProfiles, [expectedAccountId]: models }
      // An explicit thinking choice replaces any preference stashed while the
      // catalog was temporarily missing those levels.
      const stashed = state.unavailableModelProfiles?.[expectedAccountId]
      if (editedThinking.size && stashed) {
        const remaining = stashed.filter(model => !editedThinking.has(model.id))
        if (remaining.length) state.unavailableModelProfiles = { ...state.unavailableModelProfiles, [expectedAccountId]: remaining }
        else {
          const profiles = { ...state.unavailableModelProfiles }
          delete profiles[expectedAccountId]
          state.unavailableModelProfiles = profiles
        }
      }
    })
    this.changed()
    this.modelsChanged()
  }

  async refreshModels(signal?: AbortSignal, targetAccount?: Account, enableModelId?: string): Promise<number> {
    const account = targetAccount ?? this.getAccount()
    if (!this.enabled || !account) throw new Error('Select a Doubao Work account first.')
    const store = this.requireStore()
    const lifetime = signal ? AbortSignal.any([this.modelLifetime.signal, signal]) : this.modelLifetime.signal
    if (lifetime.aborted) return 0
    const request = { startedAt: performance.timeOrigin + performance.now(), enableModelId }
    const targets = !targetAccount && this.isAutomatic() ? store.allAccounts() : [account]
    for (const target of targets) this.modelRequests.set(target.id, request)
    let refreshed = 0
    let activeError: unknown
    for (const target of targets) {
      if (lifetime.aborted) break
      if (request !== this.modelRequests.get(target.id)) {
        refreshed += store.modelsFor(target.id).length
        continue
      }
      const accountSignal = AbortSignal.any([lifetime, AbortSignal.timeout(18_000)])
      try {
        refreshed += await this.refreshAccountModels(target, request, accountSignal)
      } catch (error) {
        if (request !== this.modelRequests.get(target.id)) continue
        const cause = accountSignal.reason ?? error
        const timedOut = cause instanceof Error && cause.name === 'TimeoutError'
        const failure = timedOut ? new Error('豆包模型刷新超时，请稍后重试。') : error
        if (target.id === account.id) activeError = failure
        if ((timedOut || !lifetime.aborted) && this.isSavedCurrent(target)) {
          this.modelErrors.set(target.id, safeMessage(failure))
          this.changed()
        }
      }
    }
    if (activeError) throw activeError
    return refreshed
  }

  private async refreshAccountModels(account: Account, request: ModelRefresh, signal: AbortSignal): Promise<number> {
    const store = this.requireStore()
    let pageError = ''
    const models = await this.createClient(account).listModels({ signal, onPageError: message => { pageError = message } })
    signal.throwIfAborted()
    const currentRequest = () => this.modelRequests.get(account.id) === request
    if (!currentRequest()) return store.modelsFor(account.id).length
    const applied = await store.applyRefresh(account, 'modelsRequestedAt', request.startedAt, state => {
      signal.throwIfAborted()
      if (!currentRequest() || !this.isSavedCurrent(account)) throw new Error('Selected Doubao Work account changed during model discovery.')
      const current = state.modelProfiles?.[account.id] ?? []
      const missing = state.unavailableModelProfiles?.[account.id] ?? []
      const { catalog, unavailable } = mergeDiscoveredModels(models, current, missing, {
        enableModelId: state.automatic ? request.enableModelId : undefined,
        partial: Boolean(pageError),
      })
      state.modelProfiles = { ...state.modelProfiles, [account.id]: catalog }
      if (unavailable.length) {
        state.unavailableModelProfiles = { ...state.unavailableModelProfiles, [account.id]: unavailable }
      } else delete state.unavailableModelProfiles?.[account.id]
    })
    if (!applied || !currentRequest()) return store.modelsFor(account.id).length
    if (pageError) this.modelErrors.set(account.id, safeMessage(pageError) + '仅更新简表，网页模型暂用缓存。')
    else this.modelErrors.delete(account.id)
    if (this.isCurrent(account)) this.accountErrors = undefined
    this.changed()
    this.modelsChanged()
    return models.length
  }

  async refreshQuota(accountId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const account = this.requireAccount(accountId)
    const store = this.requireStore()
    const startedAt = performance.timeOrigin + performance.now()
    const client = this.createClient(account)
    const date = zonedDay()
    const claim = store.checkinFor(accountId)
    const settled = claim?.date === date && (claim.status === 'success' || claim.status === 'already') && claim.reward !== undefined
    const [quota, daily] = await Promise.all([
      client.getQuota({ signal }),
      settled ? undefined : client.getDailyCheckin({ signal }).catch(() => undefined),
    ])
    const applied = await store.applyRefresh(account, 'quotaRequestedAt', startedAt, state => {
      if (this.store !== store || !this.isSavedCurrent(account)) throw new Error('豆包账号已移除或会话已更新，请重新刷新额度。')
      state.quota[accountId] = quota
      if (!daily || date !== zonedDay()) return
      const current = state.checkins[accountId]
      if (current?.date === date) {
        if (current.status === 'success' || current.status === 'already') {
          if (daily.checkedInToday) current.reward ??= daily.reward
          return
        }
        if (current.code === 'CHECKIN_UNCONFIRMED' || current.code === 'CHECKIN_REWARD_FAILED') return
        // A quota refresh brings no new check-in verdict; keep the failure
        // message until a fresh read actually shows a different outcome.
        if (current.status === 'error' && !daily.checkedInToday && !daily.rewardFailed) return
      }
      const checkedAt = new Date().toISOString()
      if (daily.rewardFailed || daily.checkedInToday) {
        state.checkins[accountId] = daily.rewardFailed
          ? { date, checkedAt, status: 'error', code: 'CHECKIN_REWARD_FAILED' }
          : { date, checkedAt, status: 'already', reward: daily.reward }
        delete state.checkinChecks[accountId]
      } else {
        state.checkinChecks[accountId] = { date, checkedAt, status: 'pending', reward: daily.reward }
      }
    })
    if (applied) this.changed()
    return this.panelAccountRow(accountId) ?? {}
  }

  async checkin(accountId: string, signal?: AbortSignal, reviewOnly = false): Promise<Record<string, unknown>> {
    const store = this.requireStore()
    const release = await tryLockEntry(store.file, accountId)
    if (!release) throw new Error('该账号正在签到，请稍后再试。')
    this.checkinRunning.add(accountId)
    this.changed()
    try {
      signal?.throwIfAborted()
      if (this.store !== store || !this.enabled) throw new Error('Doubao Work source is disabled.')
      await this.performCheckin(this.requireAccount(accountId), reviewOnly, signal)
    } finally {
      this.checkinRunning.delete(accountId)
      await release()
      this.changed()
    }
    return this.state()
  }

  private async performCheckin(account: Account, reviewOnly: boolean, signal?: AbortSignal): Promise<void> {
    const store = this.requireStore()
    let date = zonedDay()
    const previous = store.checkinFor(account.id)
    if (previous?.date === date && (previous.status === 'success' || previous.status === 'already')) return
    const reviewRequired = previous?.date === date && previous.status === 'error'
      && (previous.code === 'CHECKIN_UNCONFIRMED' || previous.code === 'CHECKIN_REWARD_FAILED')
    if (reviewOnly && !reviewRequired) return
    const request = { session: account.session, expectedUserId: account.identity?.userId, directory: store.directory, signal }
    const save = <T>(update: (state: DockState) => T) => store.mutate(state => {
      if (this.store !== store || !this.isSavedCurrent(account)) throw new Error('豆包账号已移除或会话已更新，签到结果未保存。')
      return update(state)
    })
    let result: CheckinResult
    let attempts = reviewRequired ? previous.attempts : undefined
    let submittedNow = false
    let reviewCleared = false
    const claim = () => checkinWithBrowser({
      ...request,
      onClaimSubmitted: async () => {
        attempts = await save(state => {
          // Confirmation and browser cleanup can finish after midnight.
          date = zonedDay()
          const count = (previous?.date === date ? previous.attempts ?? 0 : 0) + 1
          state.checkins[account.id] = {
            date, checkedAt: new Date().toISOString(), status: 'error', attempts: count,
            code: 'CHECKIN_UNCONFIRMED', message: '签到已提交，请复查签到状态。',
          }
          return count
        })
        submittedNow = true
      },
      onClaimAborted: () => {
        submittedNow = false
        attempts = undefined
      },
    })
    try {
      if (reviewRequired) {
        const observation = await getCheckinStatusWithBrowser(request)
        if (observation.status === 'already') {
          result = { ...observation, status: 'already' }
        } else if (observation.status === 'pending') {
          // The official read-only page confirms nothing was collected. Clearing
          // the old barrier lets a batch pass claim again right now; a single
          // review click returns a normal claimable row for the user to confirm.
          await save(state => {
            delete state.checkins[account.id]
            state.checkinChecks[account.id] = {
              date, checkedAt: new Date().toISOString(), status: 'pending',
              message: observation.message, reward: observation.reward,
            }
          })
          this.changed()
          if (reviewOnly) return
          reviewCleared = true
          result = await claim()
        } else {
          await save(state => {
            state.checkinChecks[account.id] = {
              date, checkedAt: new Date().toISOString(), status: observation.status,
              code: previous.code, message: observation.message, reward: observation.reward,
            }
          })
          this.changed()
          return
        }
      } else {
        result = await claim()
      }
    } catch (error) {
      const message = error instanceof AuthError ? safeMessage(error) : '豆包签到未完成，请在官方页面核对状态。'
      let code = error instanceof AuthError ? error.code : 'CHECKIN_FAILED'
      if (code !== 'CHECKIN_REWARD_FAILED') {
        if (reviewRequired && !reviewCleared) throw error
        if (submittedNow) code = 'CHECKIN_UNCONFIRMED'
      }
      await save(state => {
        state.checkins[account.id] = {
          date, checkedAt: new Date().toISOString(), status: 'error', code, message,
          reward: state.checkinChecks[account.id]?.date === date ? state.checkinChecks[account.id]?.reward : undefined,
          ...(submittedNow && attempts ? { attempts } : {}),
        }
        delete state.checkinChecks[account.id]
      })
      this.changed()
      return
    }
    const checkin = { ...result, date, checkedAt: new Date().toISOString() }
    await save(state => {
      state.checkins[account.id] = checkin
      delete state.checkinChecks[account.id]
    })
    this.changed()
    if (result.status === 'unavailable') return
    try {
      await this.refreshQuota(account.id, signal)
    } catch {
      await save(state => {
        state.checkins[account.id] = { ...checkin, message: '签到已确认，积分刷新失败。' }
      })
      this.changed()
    }
  }

  private requireStore(): DockStore {
    if (!this.store) throw new Error('Doubao Work source is not initialized.')
    return this.store
  }

  private requireAccount(id: string, source: Pick<DockStore, 'account'> = this.requireStore()): Account {
    const account = source.account(id)
    if (!account) throw new Error('Doubao Work account was not found.')
    return account
  }

  private isSavedCurrent(account: Account): boolean {
    return sameLogin(this.store?.account(account.id), account)
  }
}

function supportsRequest(candidate: ModelConfig, selected: ModelConfig, needs?: { images?: boolean; tools?: boolean; reasoning?: string }): boolean {
  return candidate.modelItemKey === selected.modelItemKey
    && candidate.requestMode === selected.requestMode
    && (!needs?.images || candidate.images)
    && (!needs?.tools || candidate.tools)
    && supportsThinkingLevel(candidate, needs?.reasoning)
}

function sameLogin(current: Account | undefined, account: Account): boolean {
  if (current?.id !== account.id || current.identity?.userId !== account.identity?.userId) return false
  const { cookie: savedCookie, ...savedSession } = current.session
  const { cookie, ...session } = account.session
  return isDeepStrictEqual(savedSession, session) && sessionIdCookie(savedCookie) === sessionIdCookie(cookie)
}

function modelBudgets(model: ModelConfig, preferredContextWindow?: number, preferredMaxTokens?: number) {
  const native = model.nativeContextWindow ?? model.contextWindow
  const contextWindow = Math.min(preferredContextWindow ?? native, model.maxContextWindow ?? native)
  const outputCeiling = model.outputBudgetCeiling ?? model.nativeMaxOutputTokens ?? model.maxTokens
  const maxTokens = Math.min(preferredMaxTokens ?? model.nativeMaxOutputTokens ?? model.maxTokens, outputCeiling)
  return { contextWindow, maxTokens, preferredContextWindow, preferredMaxTokens }
}

function applyThinkingPreferences(source: ModelConfig, target: ModelConfig, override: Record<string, unknown>): void {
  const hasLevels = Object.prototype.hasOwnProperty.call(override, 'thinkingLevels')
  const hasDefault = Object.prototype.hasOwnProperty.call(override, 'defaultThinkingLevel')
  const native = nativeThinkingLevelsForModel(source)
  if (hasLevels) {
    if (!Array.isArray(override.thinkingLevels) || override.thinkingLevels.length > HOST_THINKING_LEVELS.length) {
      throw new Error('Invalid thinking levels for ' + source.name + '.')
    }
    const rawLevels = override.thinkingLevels
    if (rawLevels.some(level => typeof level !== 'string' || !HOST_THINKING_LEVELS.includes(level as typeof HOST_THINKING_LEVELS[number]))) {
      throw new Error('Invalid thinking levels for ' + source.name + '.')
    }
    const levels = HOST_THINKING_LEVELS.filter(level => rawLevels.includes(level))
    if (levels.length && levels.some(level => !native.includes(level))) {
      throw new Error('Thinking levels are unavailable for ' + source.name + '.')
    }
    if (levels.length) target.thinkingLevels = levels
    else delete target.thinkingLevels
  } else {
    delete target.thinkingLevels
  }
  if (hasDefault) {
    if (typeof override.defaultThinkingLevel !== 'string') throw new Error('Invalid default thinking level for ' + source.name + '.')
    const available = target.thinkingLevels ?? native
    if (!available.includes(override.defaultThinkingLevel)) throw new Error('Default thinking level is unavailable for ' + source.name + '.')
    target.defaultThinkingLevel = override.defaultThinkingLevel
  } else {
    delete target.defaultThinkingLevel
  }
}

function modelOverride(model: ModelConfig) {
  const override: {
    alias?: string
    contextWindow?: number
    maxOutputTokens?: number
    supportsImages?: boolean
    thinkingLevels?: string[]
    defaultThinkingLevel?: string
  } = {}
  if (model.alias) override.alias = model.alias
  // Older profiles stored only the effective values alongside the native defaults.
  if (model.preferredContextWindow !== undefined) override.contextWindow = model.preferredContextWindow
  else if (model.contextWindow !== model.nativeContextWindow) override.contextWindow = model.contextWindow
  if (model.preferredMaxTokens !== undefined) override.maxOutputTokens = model.preferredMaxTokens
  else if (model.maxTokens !== (model.nativeMaxOutputTokens ?? model.maxTokens)) override.maxOutputTokens = model.maxTokens
  if (model.preferredImages !== undefined) override.supportsImages = model.preferredImages
  else if (model.nativeImages === undefined ? model.enabled : model.images !== model.nativeImages) override.supportsImages = model.images
  if (model.thinkingLevels?.length) {
    const levels = thinkingLevelsForModel(model)
    override.thinkingLevels = levels.length ? levels : [...model.thinkingLevels]
  }
  if (model.defaultThinkingLevel) {
    const levels = thinkingLevelsForModel(model)
    if (!levels.length || levels.includes(model.defaultThinkingLevel)) override.defaultThinkingLevel = model.defaultThinkingLevel
  }
  return Object.keys(override).length ? override : undefined
}

function mergeDiscoveredModels(rows: ModelConfig[], current: ModelConfig[], missing: ModelConfig[], options: { enableModelId?: string; partial: boolean }) {
  const active = new Map(current.map(model => [model.id, model]))
  const stashed = new Map(missing.map(model => [model.id, model]))
  const pending: ModelConfig[] = []
  // The brief list may have introduced an unconfigured chat row during a page outage.
  const imageChat = active.get(IMAGE_CHAT_ID) ?? stashed.get(IMAGE_CHAT_ID)
  const migrateImage = !options.partial && !rows.some(row => row.id === IMAGE_TASK_ID)
    && (!imageChat || active.get(IMAGE_TASK_ID)?.enabled && !imageChat.enabled && !modelOverride(imageChat))
  const discovered = rows.map<ModelConfig>(row => {
    const model = { ...storableModel(row), nativeImages: row.images }
    const key = migrateImage && model.id === IMAGE_CHAT_ID ? IMAGE_TASK_ID : model.id
    const saved = active.get(key)
    const shadow = stashed.get(key)
    active.delete(key)
    stashed.delete(key)
    const base = saved ?? shadow
    if (!base) {
      if (model.id === options.enableModelId) model.enabled = true
      return model
    }
    const preference = shadow ?? base
    const useSavedMenu = model.contextLengthSource === 'fallback' && base.contextLengthSource !== 'fallback'
      || model.contextLengthSource === 'brief' && base.contextLengthSource === 'page'
    let catalog = useSavedMenu ? withMenuContext(model, base) : model
    if (options.partial && saved && !model.reasoningLevels) catalog = withSavedThinking(catalog, saved)
    const preferences = modelOverride(base)
    const budgets = modelBudgets(catalog, preferences?.contextWindow, preferences?.maxOutputTokens)
    const restored = {
      ...catalog, ...budgets, alias: base.alias, enabled: base.enabled,
      preferredImages: preferences?.supportsImages, images: preferences?.supportsImages ?? catalog.images,
    }
    applySavedThinkingPreferences(restored, preference)
    if (restored.thinkingLevels?.length !== preference.thinkingLevels?.length
      || restored.defaultThinkingLevel !== preference.defaultThinkingLevel) {
      pending.push(withSavedThinking(restored, preference))
    }
    return restored
  })
  if (options.partial) {
    discovered.push(...active.values())
    active.clear()
  }
  // Current entries precede older omissions so newly missing preferences survive at capacity.
  const omitted = new Map(active)
  for (const [key, model] of stashed) {
    const live = omitted.get(key)
    omitted.set(key, live ? withSavedThinking(live, model) : model)
  }
  const unavailable = [...pending, ...omitted.values()]
    .filter(model => model.enabled || modelOverride(model))
    .slice(0, MAX_CATALOG_MODELS)
  return { catalog: discovered, unavailable }
}

/** Raw preference fields win over the effective profile that currently backs them. */
function withSavedThinking(base: ModelConfig, preference: ModelConfig): ModelConfig {
  const merged: ModelConfig = { ...base, reasoning: preference.reasoning, thinking: preference.thinking }
  if (preference.reasoningLevels?.length) merged.reasoningLevels = preference.reasoningLevels
  else delete merged.reasoningLevels
  if (preference.defaultReasoningEffort !== undefined) merged.defaultReasoningEffort = preference.defaultReasoningEffort
  else delete merged.defaultReasoningEffort
  if (preference.thinkingLevels?.length) merged.thinkingLevels = preference.thinkingLevels
  else delete merged.thinkingLevels
  if (preference.defaultThinkingLevel) merged.defaultThinkingLevel = preference.defaultThinkingLevel
  else delete merged.defaultThinkingLevel
  return merged
}

function applySavedThinkingPreferences(model: ModelConfig, saved: ModelConfig): void {
  const native = nativeThinkingLevelsForModel(model)
  const selected = saved.thinkingLevels?.length
    ? HOST_THINKING_LEVELS.filter(level => saved.thinkingLevels!.includes(level) && native.includes(level))
    : []
  if (selected.length) model.thinkingLevels = selected
  else delete model.thinkingLevels
  const available = model.thinkingLevels ?? native
  if (saved.defaultThinkingLevel && available.includes(saved.defaultThinkingLevel)) model.defaultThinkingLevel = saved.defaultThinkingLevel
  else delete model.defaultThinkingLevel
}

function todayCheckin(claim: CheckinStatus | undefined, observation: CheckinCheck | undefined): CheckinStatus | CheckinCheck | undefined {
  const today = zonedDay()
  const currentClaim = claim?.date === today ? claim : undefined
  const currentObservation = observation?.date === today ? observation : undefined
  if (!currentObservation || currentClaim && Date.parse(currentClaim.checkedAt) >= Date.parse(currentObservation.checkedAt)) return currentClaim
  return currentObservation
}

export const doubaoWork = new DoubaoWorkService()
