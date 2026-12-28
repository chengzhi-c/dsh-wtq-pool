import { mkdirSync, writeFileSync, chmodSync, openSync, closeSync, fsyncSync, unlinkSync } from 'node:fs'
import { withFileLock } from '../file-lock.js'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import type { ConversationStore } from './conversations.js'
import type {
  DockState, Account, PublicAccount, DoubaoSessionSecret, SessionIdentity, Health,
  QuotaSummary, CheckinStatus, CheckinCheck, ModelConfig,
} from './types.js'
import { HOST_THINKING_LEVELS, reasoningLevelForModel, thinkingLevelsForModel } from './thinking-levels.js'
import { text, validateSession, validateModels, object, InputError } from './validation.js'
import { DEFAULT_WORK_TIMEOUTS, isWorkTimeouts } from './doubao/work-timeouts.js'
import { sealSecret, unsealSecret } from './sealed-store.js'
import { AtomicReplaceCommittedError, atomicReplaceUtf8File, atomicReplaceUtf8FileAsync, readBoundedUtf8File } from './file-io.js'

const STATE_MAX_LOGICAL_BYTES = 4_000_000
const STATE_MAX_ENCODED_BYTES = 6_000_000
const MODEL_PROFILE_KEYS = ['modelProfiles', 'unavailableModelProfiles'] as const
// Older v2 builds own these fields. Keep them out of editable state and preserve their exact JSON values.
const LEGACY_FIELDS = ['autoSwitch', 'accountPoolIds', 'requestBarriers', 'requestIntents', 'activities']

interface RecoveryAccount extends Omit<Account, 'session'> { backupFile?: string }
interface RecoverySnapshotAccount extends Omit<Account, 'session'> { session?: { sealed: string } }
interface RecoverySnapshot {
  activeAccountId: string | null
  accounts: RecoverySnapshotAccount[]
  refs?: RecoveryAccount[]
}
interface RecoveryBackup {
  file: string
  source: string
  accountId: string
  written: boolean
}

type StateFileReplacer = (path: string, text: string) => void | Promise<void>

function readModelProfiles(value: unknown, ids: Set<string>, recovery: RecoveryAccount[]): DockState['modelProfiles'] {
  const entries = Object.entries(object(value))
  if (!entries.length) return undefined
  const owners = new Set([...ids, ...recovery.map(account => account.id)])
  if (entries.some(([id]) => !owners.has(id))) throw new InputError('账号模型配置无效')
  return Object.fromEntries(entries.map(([id, models]) => [id, validateModels(models)]))
}

function empty(): DockState {
  return {
    version: 2,
    accounts: [],
    activeAccountId: null,
    models: [],
    modelRevision: 0,
    workTimeouts: { ...DEFAULT_WORK_TIMEOUTS },
    health: {},
    quota: {},
    autoCheckin: false,
    checkins: {},
    checkinChecks: {},
  }
}

function copyModels(profiles: DockState['modelProfiles'], id: string): ModelConfig[] {
  return structuredClone(profiles?.[id] ?? [])
}

function automaticModel(profiles: ModelConfig[]): ModelConfig {
  const first = profiles.find(model => model.enabled)
  if (!first) return profiles[0]!
  let widest = first
  let images = false
  let tools = false
  const levels = new Map<string, NonNullable<ModelConfig['reasoningLevels']>[number]>()
  for (const model of profiles) {
    if (!model.enabled || model.modelItemKey !== first.modelItemKey || model.requestMode !== first.requestMode) continue
    if (model.contextWindow > widest.contextWindow) widest = model
    images ||= model.images
    tools ||= model.tools
    if (!model.reasoning || model.thinking === 'disabled') continue
    for (const effort of thinkingLevelsForModel(model)) {
      const level = reasoningLevelForModel(model, effort)
      if (level) levels.set(effort, level)
    }
  }
  const thinkingLevels = HOST_THINKING_LEVELS.filter(effort => levels.has(effort))
  return {
    ...first,
    images,
    tools,
    // The tier keys and native limits belong to the account providing this window.
    contextWindow: widest.contextWindow,
    nativeContextWindow: widest.nativeContextWindow,
    maxContextWindow: widest.maxContextWindow,
    preferredContextWindow: widest.preferredContextWindow,
    contextLengthOptions: widest.contextLengthOptions,
    defaultContextLengthKey: widest.defaultContextLengthKey,
    contextLengthSource: widest.contextLengthSource,
    reasoning: levels.size > 0,
    thinking: levels.size ? 'enabled' : 'disabled',
    thinkingLevels,
    reasoningLevels: thinkingLevels.map(effort => levels.get(effort)!),
    defaultThinkingLevel: undefined,
    defaultReasoningEffort: undefined,
  }
}

function readStateSource(file: string): string | undefined {
  try {
    return readBoundedUtf8File(file, STATE_MAX_ENCODED_BYTES)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export class DockStore {
  private data = empty()
  private legacy: Record<string, unknown> = {}
  private source?: string
  private pendingMigration = false
  private recoveryAccounts: RecoveryAccount[] = []
  private recoverySnapshot?: RecoverySnapshot
  private sealedSessions = new Map<string, { session: DoubaoSessionSecret; sealed: string }>()
  readonly file: string

  constructor(readonly directory: string) {
    this.file = join(directory, 'state.json')
    this.reload()
  }

  private reload(): void {
    try {
      // Equal-length in-place rewrites can share both the file ID and timestamp.
      const source = readStateSource(this.file)
      if (source === this.source) return
      const raw = source === undefined ? object(empty()) : object(JSON.parse(source))
      if (raw.version !== 2 || !Array.isArray(raw.accounts)) throw new Error()
      const recovery = readRecoveryAccounts(raw.credentialRecovery)
      const ids = new Set<string>()
      const accounts: Account[] = []
      const snapshotAccounts: RecoverySnapshotAccount[] = []
      const sessions = new Map<string, { session: DoubaoSessionSecret; sealed: string }>()
      let preserveRecoverySource = false
      let migrated = false
      for (const row of raw.accounts) {
        const entry = object(row)
        const metadata = readAccountMetadata(entry)
        if (ids.has(metadata.id)) throw new Error()
        ids.add(metadata.id)
        const { sealed } = object(entry.session)
        if (typeof sealed !== 'string') {
          accounts.push({ ...metadata, session: validateSession(entry.session) })
          snapshotAccounts.push(metadata)
          migrated = true
          continue
        }
        try {
          const previous = this.sealedSessions.get(metadata.id)
          const session = previous?.sealed === sealed
            ? previous.session
            : validateSession(JSON.parse(unsealSecret(this.directory, sealed)))
          accounts.push({ ...metadata, session })
          if (process.platform === 'win32' && sealed.startsWith('dpapi:')) sessions.set(metadata.id, { session, sealed })
        } catch {
          // Only an account that needs recovery keeps its sealed login in the
          // snapshot; a healthy decrypted account has nothing to recover.
          recovery.push(metadata)
          snapshotAccounts.push({ ...metadata, session: { sealed } })
          preserveRecoverySource = true
        }
      }
      const activeAccountId = raw.activeAccountId === undefined
        ? accounts[0]?.id
        : accounts.find(account => account.id === raw.activeAccountId)?.id
      const data: DockState = {
        ...empty(),
        accounts,
        models: validateModels(raw.models),
        activeAccountId: activeAccountId ?? null,
      }
      if (raw.automatic === true) {
        data.automatic = true
        data.activeAccountId ??= accounts[0]?.id ?? null
      }
      for (const key of MODEL_PROFILE_KEYS) {
        if (raw[key] === undefined) continue
        const profiles = readModelProfiles(raw[key], ids, recovery)
        if (profiles) data[key] = profiles
      }
      if (raw.modelRevision !== undefined) {
        if (!Number.isSafeInteger(raw.modelRevision) || Number(raw.modelRevision) < 0) throw new Error()
        data.modelRevision = Number(raw.modelRevision)
      }
      if (isWorkTimeouts(raw.workTimeouts)) data.workTimeouts = raw.workTimeouts
      data.autoCheckin = raw.autoCheckin === true
      for (const { id } of accounts) {
        const health = readHealth(optionalObject(raw.health)?.[id])
        if (health) data.health[id] = health
        const quota = readQuota(optionalObject(raw.quota)?.[id])
        if (quota) data.quota[id] = quota
        const checkin = readCheckin(optionalObject(raw.checkins)?.[id])
        const check = readCheckinCheck(optionalObject(raw.checkinChecks)?.[id])
        // Older versions also marked activity read failures as unconfirmed. Only submissions recorded attempts.
        if (checkin?.status === 'error' && checkin.code === 'CHECKIN_UNCONFIRMED' && !checkin.attempts) {
          if (check?.date === checkin.date && check.code === checkin.code) delete check.code
          checkin.code = 'CHECKIN_FAILED'
          delete checkin.message
        }
        if (checkin) data.checkins[id] = checkin
        if (check) data.checkinChecks[id] = check
      }
      const legacy = Object.fromEntries(Object.entries(raw).filter(([key]) => LEGACY_FIELDS.includes(key)))
      if (logicalStateBytes(data, legacy, recovery) > STATE_MAX_LOGICAL_BYTES) throw new Error()
      this.legacy = legacy
      this.data = data
      this.recoveryAccounts = recovery
      this.recoverySnapshot = preserveRecoverySource ? {
        activeAccountId: activeAccountId ?? null,
        accounts: snapshotAccounts,
        ...(raw.credentialRecovery === undefined ? {} : { refs: recovery.filter(account => account.backupFile) }),
      } : undefined
      this.pendingMigration = migrated || preserveRecoverySource
      this.sealedSessions = sessions
      this.source = source
    } catch {
      throw new Error('豆包工作配置无法读取，请备份并检查 state.json 后重试。')
    }
  }

  async migrate(): Promise<void> {
    this.reload()
    if (!this.pendingMigration) return
    await this.write(() => {
      if (this.pendingMigration) return this.commitDraft(() => {}, [], !this.recoveryAccounts.length, atomicReplaceUtf8FileAsync)
    })
  }

  private prepareRecoverySources(recovery: readonly RecoveryAccount[]): RecoveryBackup[] {
    const snapshot = this.recoverySnapshot
    if (snapshot === undefined) return []
    return recovery.filter(account => !account.backupFile).map(account => ({
      file: `state.credential-recovery-${randomUUID()}.json`,
      accountId: account.id,
      // A recovery file only carries the sealed login of the account that needs
      // it; the other rows stay metadata, so deleting a healthy account never
      // leaves its encrypted sign-in behind in someone else's backup.
      source: JSON.stringify({
        version: 2,
        activeAccountId: snapshot.activeAccountId,
        accounts: snapshot.accounts.filter(row => row.session === undefined || row.id === account.id),
        ...(snapshot.refs === undefined ? {} : { credentialRecovery: { version: 1, accounts: snapshot.refs } }),
      }, null, 2) + '\n',
      written: false,
    }))
  }

  private writeRecoverySource(backup: RecoveryBackup): void {
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      chmodSync(this.directory, 0o700)
      const path = join(this.directory, backup.file), fd = openSync(path, 'wx', 0o600)
      backup.written = true
      try {
        writeFileSync(fd, backup.source, 'utf8')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      chmodSync(path, 0o600)
      if (process.platform !== 'win32') {
        const directoryFd = openSync(this.directory, 'r')
        try {
          fsyncSync(directoryFd)
        } finally {
          closeSync(directoryFd)
        }
      }
    } catch (error) {
      this.rollbackRecoverySource(backup)
      throw error
    }
  }

  private rollbackRecoverySource(backup: RecoveryBackup): void {
    if (!backup.written) return
    try {
      unlinkSync(join(this.directory, backup.file))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    backup.written = false
  }

  private discardRecoveryBackups(recovery: readonly RecoveryAccount[]): void {
    const files = new Set(recovery.map(account => account.backupFile).filter((file): file is string => Boolean(file)))
    for (const file of files) {
      try {
        unlinkSync(join(this.directory, file))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }

  private serialize(draft: DockState, recovery: RecoveryAccount[], createKey: boolean): string {
    const accounts = draft.accounts.map(account => {
      const cached = this.sealedSessions.get(account.id)
      const sealed = cached && isDeepStrictEqual(cached.session, account.session)
        ? cached.sealed : sealSecret(this.directory, JSON.stringify(account.session), { createKey })
      if (process.platform === 'win32') this.sealedSessions.set(account.id, { session: account.session, sealed })
      return { ...account, session: { sealed } }
    })
    return stateJson({ ...draft, accounts }, this.legacy, recovery)
  }

  checkinFor(accountId: string): CheckinStatus | undefined {
    this.reload()
    return structuredClone(this.data.checkins[accountId])
  }

  modelsFor(profileId: string): DockState['models'] {
    this.reload()
    return copyModels(this.data.modelProfiles, profileId)
  }

  modelCatalog() {
    this.reload()
    const { activeAccountId, automatic = false, accounts, modelProfiles } = this.data
    if (!activeAccountId) return { automatic, models: [] }
    if (!automatic) return { automatic, models: copyModels(modelProfiles, activeAccountId) }

    // The editing account sets display order. Requests use the chosen account's own defaults.
    const order = accounts.map(account => account.id)
    const anchor = order.indexOf(activeAccountId)
    if (anchor > 0) order.unshift(...order.splice(anchor, 1))
    const groups = new Map<string, ModelConfig[]>()
    for (const id of order) {
      for (const model of modelProfiles?.[id] ?? []) {
        const group = groups.get(model.id)
        if (group) group.push(model)
        else groups.set(model.id, [model])
      }
    }
    return { automatic, models: structuredClone(Array.from(groups.values(), automaticModel)) }
  }

  composerModel(modelId: string): { contextWindow: number } | undefined {
    this.reload()
    const windows = this.data.accounts.flatMap(account => {
      const model = this.data.modelProfiles?.[account.id]?.find(row => row.enabled && row.id === modelId)
      return model ? [model.contextWindow] : []
    })
    if (!windows.length) return
    return { contextWindow: Math.min(...windows) }
  }

  private write<T>(work: () => T | Promise<T>): Promise<T> {
    return withFileLock(this.file + '.lock', () => {
      this.reload()
      return work()
    })
  }

  mutate<T>(update: (draft: DockState) => T): Promise<T> {
    return this.write(() => this.commitDraft(update, [], !this.recoveryAccounts.length))
  }

  applyRefresh(account: Account, field: 'modelsRequestedAt' | 'quotaRequestedAt', startedAt: number, update: (draft: DockState) => void) {
    return this.write(() => {
      const index = this.data.accounts.findIndex(row => row.id === account.id)
      const current = this.data.accounts[index]
      if (!current) throw new Error('Doubao Work account was not found.')
      // Compare only concurrent results. The saved snapshot can predate a system clock change.
      const latest = current[field]
      if (latest !== account[field] && latest !== undefined && latest >= startedAt) return false
      this.commitDraft(state => {
        state.accounts[index]![field] = startedAt
        update(state)
      }, [], !this.recoveryAccounts.length)
      return true
    })
  }

  deleteAccount(id: string, conversations: ConversationStore): Promise<void> {
    return this.write(() => {
      if (!this.data.accounts.some(account => account.id === id)) throw new Error('Doubao Work account was not found.')
      // Hold both files through deletion. If removing cursors fails the account stays available for retry.
      return conversations.forgetAccount(id, () => this.commitDraft(state => {
        state.accounts = state.accounts.filter(account => account.id !== id)
        if (state.activeAccountId === id) state.activeAccountId = state.automatic ? state.accounts[0]?.id ?? null : null
        delete state.modelProfiles?.[id]
        delete state.unavailableModelProfiles?.[id]
        delete state.health[id]
        delete state.quota[id]
        delete state.checkins[id]
        delete state.checkinChecks[id]
      }, [], !this.recoveryAccounts.length))
    })
  }

  private commitDraft<T>(update: (draft: DockState) => T, recoveredAccountIds: readonly string[], createKey: boolean): T
  private commitDraft<T>(update: (draft: DockState) => T, recoveredAccountIds: readonly string[], createKey: boolean, replace: typeof atomicReplaceUtf8FileAsync): Promise<T>
  private commitDraft<T>(update: (draft: DockState) => T, recoveredAccountIds: readonly string[], createKey: boolean, replace: StateFileReplacer = atomicReplaceUtf8File): T | Promise<T> {
    const draft = structuredClone(this.data)
    const result = update(draft)
    if (typeof (result as { then?: unknown } | undefined)?.then === 'function') {
      // The caller gets a synchronous error. Observe later rejections as well.
      void Promise.resolve(result).catch(() => {})
      throw new InputError('配置更新必须同步完成')
    }
    // Callers may retain the draft, a return value or an object assigned into it.
    // Publish an isolated snapshot so later changes cannot bypass persistence.
    const committed = structuredClone(draft)
    if (committed.version !== 2) throw new InputError('配置版本无效')
    if (!isWorkTimeouts(committed.workTimeouts)) throw new InputError('生成超时设置无效')
    if (!Array.isArray(committed.accounts)) throw new InputError('账号列表无效')
    const ids = new Set<string>()
    committed.accounts = Array.from(committed.accounts, account => {
      const metadata = readAccountMetadata(object(account))
      if (ids.has(metadata.id)) throw new InputError('账号 ID 不能重复')
      ids.add(metadata.id)
      return { ...metadata, session: validateSession(account.session) }
    })

    const edited = !isDeepStrictEqual(committed.models, this.data.models)
    if (edited) committed.models = validateModels(committed.models)
    const previousRecovery = this.recoveryAccounts
    const recovery = previousRecovery.filter(account => !recoveredAccountIds.includes(account.id))
    for (const key of MODEL_PROFILE_KEYS) {
      if (committed[key] === undefined) continue
      const profiles = readModelProfiles(committed[key], ids, recovery)
      if (profiles) committed[key] = profiles
      else delete committed[key]
    }
    const modelProfilesChanged = MODEL_PROFILE_KEYS.some(key => !isDeepStrictEqual(committed[key], this.data[key]))
    // Switching accounts also invalidates a panel's view of the catalog.
    const activeViewChanged = committed.activeAccountId !== this.data.activeAccountId
      || Boolean(committed.automatic) !== Boolean(this.data.automatic)
    if ((edited && !isDeepStrictEqual(committed.models, this.data.models)) || modelProfilesChanged || activeViewChanged) {
      if (this.data.modelRevision >= Number.MAX_SAFE_INTEGER) {
        throw new InputError('模型配置版本已达到上限，请备份配置并联系维护者')
      }
      committed.modelRevision = this.data.modelRevision + 1
    } else {
      committed.modelRevision = this.data.modelRevision
    }

    const recoveryBackups = this.prepareRecoverySources(recovery)
    const assigned = new Map(recoveryBackups.map(backup => [backup.accountId, backup.file]))
    const committedRecovery = recovery.map(account => assigned.has(account.id)
      ? { ...account, backupFile: assigned.get(account.id) }
      : account)
    // Check both limits with the final backup references before writing any files.
    if (logicalStateBytes(committed, this.legacy, committedRecovery) > STATE_MAX_LOGICAL_BYTES) {
      throw new InputError('本机账号配置超过 4 MB 上限，请减少账号或请求身份参数后重试')
    }
    const serialized = this.serialize(committed, committedRecovery, createKey)
    if (Buffer.byteLength(serialized, 'utf8') > STATE_MAX_ENCODED_BYTES) {
      throw new InputError('本机密封账号配置超过存储上限，请减少账号后重试')
    }
    const rollbackBackups = () => {
      for (const backup of recoveryBackups) this.rollbackRecoverySource(backup)
    }
    try {
      for (const backup of recoveryBackups) this.writeRecoverySource(backup)
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      chmodSync(this.directory, 0o700)
    } catch (error) {
      rollbackBackups()
      throw error
    }
    const finish = () => {
      this.recoverySnapshot = undefined
      this.data = committed
      this.recoveryAccounts = committedRecovery
      this.discardRecoveryBackups(previousRecovery.filter(account =>
        !committedRecovery.some(current => current.backupFile === account.backupFile)))
      this.pendingMigration = false
      for (const id of this.sealedSessions.keys()) {
        if (!ids.has(id)) this.sealedSessions.delete(id)
      }
      this.source = serialized
      return result
    }
    const fail = (error: unknown): never => {
      if (error instanceof AtomicReplaceCommittedError) this.reload()
      else rollbackBackups()
      throw error
    }
    try {
      const replaced = replace(this.file, serialized)
      if (replaced && typeof (replaced as PromiseLike<void>).then === 'function') {
        return Promise.resolve(replaced).then(finish, fail)
      }
      return finish()
    } catch (error) {
      return fail(error)
    }
  }

  panelState(active: boolean, modelId?: string) {
    this.reload()
    const { accounts, quota, checkins, checkinChecks } = this.data
    const activeAccountId = active ? this.data.activeAccountId : null
    return structuredClone({
      accounts: accounts.map(({ id, label }): PublicAccount & { needsModel?: boolean } => ({
        id, label, quota: quota[id], checkin: checkins[id], checkinCheck: checkinChecks[id],
        ...(modelId ? { needsModel: !this.data.modelProfiles?.[id]?.some(model => model.enabled && model.id === modelId) } : {}),
      })),
      activeAccountId,
      automatic: this.data.automatic === true,
      modelRevision: this.data.modelRevision,
      models: activeAccountId ? this.data.modelProfiles?.[activeAccountId] ?? [] : [],
      needsLogin: this.recoveryAccounts.length > 0,
    })
  }

  automaticMode(): boolean {
    this.reload()
    return this.data.automatic === true
  }

  account(id?: string): Account | undefined {
    this.reload()
    return structuredClone(this.data.accounts.find(account => account.id === (id ?? this.data.activeAccountId)))
  }

  allAccounts(): Account[] {
    this.reload()
    return structuredClone(this.data.accounts)
  }

  requestPool(modelId: string, owner?: string) {
    this.reload()
    const { accounts, automatic, modelProfiles, quota } = this.data
    if (!automatic) return
    const members = new Map<string, Account>()
    const candidates = []
    for (const account of accounts) {
      const { id } = account
      if (owner && owner !== id) continue
      const model = modelProfiles?.[id]?.find(item => item.enabled && item.id === modelId)
      if (!model) continue
      members.set(id, account)
      candidates.push({ id, model, quota: quota[id] })
    }
    return {
      candidates: structuredClone(candidates),
      account: (id: string) => structuredClone(members.get(id)),
      modelsFor: (id: string) => copyModels(modelProfiles, id),
    }
  }

  requestAccount(id: string): Account | undefined {
    this.reload()
    if (!this.data.automatic && id !== this.data.activeAccountId) return
    return structuredClone(this.data.accounts.find(account => account.id === id))
  }

  saveSession(
    session: DoubaoSessionSecret, identity: SessionIdentity, label: string | undefined,
    source: Account['source'], signal?: AbortSignal,
  ) {
    const secret = validateSession(session)
    const safeIdentity = readIdentity(identity)
    return this.write(() => {
      signal?.throwIfAborted()
      const userId = safeIdentity?.userId
      const existing = userId ? this.data.accounts.find(account => account.identity?.userId === userId) : undefined
      const recovered = userId ? this.recoveryAccounts.find(account => account.identity?.userId === userId) : undefined
      const previous = existing ?? recovered
      const id = previous?.id ?? randomUUID()
      const accountLabel = text(label || previous?.label || safeIdentity?.nickname?.slice(0, 80) || '豆包工作账号', '账号名称', 80)
      return this.commitDraft(draft => {
        const account: Account = {
          id, label: accountLabel, session: secret, identity: safeIdentity, source,
          createdAt: previous?.createdAt ?? new Date().toISOString(),
        }
        if (existing) draft.accounts[draft.accounts.findIndex(row => row.id === id)] = account
        else {
          draft.accounts.push(account)
          draft.activeAccountId ??= id
        }
        delete draft.health[id]
        delete draft.quota[id]
        delete draft.checkinChecks[id]
        clearUnsubmittedCredentialFailure(draft, id)
        return { id, updated: Boolean(previous) }
      }, recovered ? [recovered.id] : [], true)
    })
  }
}

function clearUnsubmittedCredentialFailure(state: DockState, id: string): void {
  const checkin = state.checkins[id]
  // Renewed credentials clear pre-submit authentication failures. Claim outcomes
  // and retry budgets belong to the stable user, independently of cookie changes.
  if (checkin?.status === 'error'
    && ['SESSION_EXPIRED', 'IDENTITY_INCOMPLETE', 'IDENTITY_UNCONFIRMED'].includes(checkin.code ?? '')) {
    delete state.checkins[id]
  }
}

function stateJson(state: Record<string, unknown>, legacy: Record<string, unknown>, recovery: RecoveryAccount[]): string {
  return JSON.stringify({
    ...state,
    ...legacy,
    ...(recovery.length ? { credentialRecovery: { version: 1, accounts: recovery } } : {}),
  }, null, 2) + '\n'
}

function logicalStateBytes(state: DockState, legacy: Record<string, unknown>, recovery: RecoveryAccount[]): number {
  // Leave the full legacy budget available. The three bounded timeout numbers
  // are validated separately and still count toward the encoded file limit.
  const { workTimeouts: _timeouts, ...rest } = state
  return Buffer.byteLength(stateJson(rest, legacy, recovery), 'utf8')
}

function readAccountMetadata(a: Record<string, unknown>): Omit<Account, 'session'> {
  if (typeof a.source !== 'string' || !['browser', 'manual', 'local'].includes(a.source)) {
    throw new InputError('账号来源无效')
  }
  return {
    id: text(a.id, '账号ID'),
    label: text(a.label, '账号名称', 80),
    source: a.source as Account['source'],
    createdAt: text(a.createdAt, '创建时间'),
    identity: readIdentity(a.identity),
    modelsRequestedAt: nonnegativeNumber(a.modelsRequestedAt),
    quotaRequestedAt: nonnegativeNumber(a.quotaRequestedAt),
    cookieRequestedAt: nonnegativeNumber(a.cookieRequestedAt),
  }
}

function readRecoveryAccounts(value: unknown): RecoveryAccount[] {
  if (value === undefined) return []
  const raw = object(value)
  if (raw.version !== 1 || !Array.isArray(raw.accounts)) throw Error()
  return raw.accounts.map(row => {
    const account = object(row), backupFile = text(account.backupFile, '凭据恢复备份文件', 100)
    if (!/^state\.credential-recovery-[a-f0-9-]+\.json$/.test(backupFile)) throw Error()
    return { ...readAccountMetadata(account), backupFile }
  })
}

function optionalText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return undefined
  const result = value.trim()
  return result && result.length <= max ? result : undefined
}

function optionalEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && allowed.includes(value as T) ? value as T : undefined
}

function nonnegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function optionalObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function readHealth(value: unknown): Health | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  if (typeof row.state !== 'string'
    || !['available', 'credentials', 'rate_limited', 'network', 'error', 'unknown'].includes(row.state)
    || typeof row.checkedAt !== 'string' || !Number.isFinite(Date.parse(row.checkedAt))) return undefined
  return {
    state: row.state as Health['state'],
    checkedAt: new Date(row.checkedAt).toISOString(),
    ...(typeof row.latencyMs === 'number' && Number.isFinite(row.latencyMs) && row.latencyMs >= 0 ? { latencyMs: row.latencyMs } : {}),
    ...(typeof row.message === 'string' && row.message.length <= 500 ? { message: row.message } : {}),
  }
}

function readQuota(value: unknown): QuotaSummary | undefined {
  const row = optionalObject(value)
  if (!row || !Array.isArray(row.windows) || typeof row.updatedAt !== 'string'
    || !Number.isFinite(Date.parse(row.updatedAt))) return undefined
  const result: QuotaSummary = { windows: [], updatedAt: new Date(row.updatedAt).toISOString() }
  const planName = optionalText(row.planName, 200)
  if (planName !== undefined) result.planName = planName
  for (const key of ['available', 'expiringSoon'] as const) {
    const amount = nonnegativeNumber(row[key])
    if (amount !== undefined) result[key] = amount
  }
  for (const rawWindow of row.windows.slice(0, 200)) {
    const window = optionalObject(rawWindow), name = optionalText(window?.name, 200)
    if (!window || name === undefined) continue
    const parsed: QuotaSummary['windows'][number] = { name }
    const category = optionalText(window.category, 200)
    if (category !== undefined) parsed.category = category
    if (window.limit === true) parsed.limit = true
    for (const key of ['remaining', 'used', 'total'] as const) {
      const amount = nonnegativeNumber(window[key])
      if (amount !== undefined) parsed[key] = amount
    }
    const unit = optionalText(window.unit, 40)
    if (unit !== undefined) parsed.unit = unit
    if (window.rolling === true) parsed.rolling = true
    if (typeof window.resetAt === 'string' && Number.isFinite(Date.parse(window.resetAt))) {
      parsed.resetAt = new Date(window.resetAt).toISOString()
    }
    result.windows.push(parsed)
  }
  return result
}

function readCheckin(value: unknown): CheckinStatus | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  if (typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
    || !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0, 10) !== row.date) return undefined
  if (typeof row.checkedAt !== 'string' || !Number.isFinite(Date.parse(row.checkedAt))
    || typeof row.status !== 'string' || !['success', 'already', 'unavailable', 'error'].includes(row.status)) return undefined
  return {
    date: row.date,
    checkedAt: new Date(row.checkedAt).toISOString(),
    status: row.status as CheckinStatus['status'],
    ...(typeof row.message === 'string' && row.message.length <= 500 ? { message: row.message } : {}),
    ...(typeof row.reward === 'number' && Number.isFinite(row.reward) && row.reward >= 0 ? { reward: row.reward } : {}),
    ...(Number.isSafeInteger(row.attempts) && Number(row.attempts) >= 1 ? { attempts: Number(row.attempts) } : {}),
    ...(typeof row.code === 'string' && /^[A-Z_0-9]{1,80}$/.test(row.code) ? { code: row.code } : {}),
  }
}

function readCheckinCheck(value: unknown): CheckinCheck | undefined {
  const row = optionalObject(value)
  if (!row || typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
    || !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0, 10) !== row.date) return undefined
  if (typeof row.checkedAt !== 'string' || !Number.isFinite(Date.parse(row.checkedAt))) return undefined
  const status = optionalEnum(row.status, ['pending', 'already', 'unavailable', 'error'] as const)
  if (!status) return undefined
  const message = optionalText(row.message, 500), code = optionalText(row.code, 80)
  return {
    date: row.date,
    checkedAt: new Date(row.checkedAt).toISOString(),
    status,
    reward: nonnegativeNumber(row.reward),
    ...(message ? { message } : {}),
    ...(code && /^[A-Z_0-9]{1,80}$/.test(code) ? { code } : {}),
  }
}

export function readIdentity(value: unknown, previous?: SessionIdentity): SessionIdentity | undefined {
  if (value === undefined) return undefined
  const raw = object(value), result: SessionIdentity = {}
  if (typeof raw.userId === 'string') result.userId = text(raw.userId, '用户ID', 200)
  // A malformed optional display field must not make the whole store unreadable.
  const prior = result.userId && result.userId === previous?.userId ? previous : undefined
  const nickname = optionalText(raw.nickname, 100) ?? prior?.nickname
  const avatarUrl = optionalText(raw.avatarUrl, 2048)
  if (nickname) result.nickname = nickname
  if (avatarUrl?.startsWith('https://')) result.avatarUrl = avatarUrl
  else if (prior?.avatarUrl) result.avatarUrl = prior.avatarUrl
  return result
}
