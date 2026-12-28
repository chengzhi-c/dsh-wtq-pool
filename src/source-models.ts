import type { ModelOverride, ModelSelection } from './catalog'

export const HOST_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const MAX_MODEL_ID_LENGTH = 256
export const MAX_STORED_MODEL_IDS = 512
export const MAX_TOKEN_BUDGET = 0xffffffff
export const CONSERVATIVE_CONTEXT_WINDOW = 128000
export const DEFAULT_MAX_TOKENS = 32000

export interface SourceCatalogModel {
  id?: unknown
  name?: unknown
}

export interface SourceNativeModel {
  contextWindow?: number
  maxContextWindow?: number
  maxTokens?: number
  outputTiers?: { contextWindow: number; maxTokens: number }[]
  supportsImages: boolean
  thinkingLevels: readonly string[]
  defaultThinkingLevel?: string
  multiplier?: number
  requiredPlans?: readonly string[]
}

export interface SourceModelView {
  id: string
  name: string
  alias?: string
  nativeName: string
  contextWindow: number
  maxOutputTokens: number
  nativeContextWindow?: number
  maxContextWindow?: number
  nativeMaxOutputTokens: number
  outputTiers?: SourceNativeModel['outputTiers']
  supportsImages: boolean
  nativeSupportsImages: boolean
  nativeThinkingLevels?: string[]
  thinkingLevels?: string[]
  defaultThinkingLevel?: string
  multiplier?: number
  requiredPlans?: readonly string[]
  advanced: boolean
}

export type SourceSelection = Pick<ModelSelection, 'enabledModelIds' | 'overrides'>

export interface SourcePublishedModels {
  roster: SourceModelView[]
  selection: SourceSelection
}

const TRAE_INTERNAL_MODEL_ID_RE =
  /^(custom_model|search_agent|summary|fast_apply|title_generation|input_optimization|laziness_detection)(_|$)|_(subagent|agent)(_|$)|-(for-)?auto$/

export class SourceSelectionError extends Error {
  constructor(message: string, readonly code: 'INVALID' | 'STALE_SELECTION') {
    super(message)
    this.name = 'SourceSelectionError'
  }
}

const STALE_SELECTION_MESSAGE = '模型设置已在另一窗口变化，请刷新后重试。'

const OVERRIDE_FIELDS = [
  'alias', 'contextWindow', 'maxOutputTokens', 'supportsImages', 'thinkingLevels', 'defaultThinkingLevel',
] as const satisfies readonly (keyof ModelOverride)[]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isModelId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= MAX_MODEL_ID_LENGTH
}

function isOverrideField(value: unknown): value is keyof ModelOverride {
  return OVERRIDE_FIELDS.some(field => field === value)
}

function isTokenBudget(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_TOKEN_BUDGET
}

function readOverride(raw: Record<string, unknown>): ModelOverride {
  const out: ModelOverride = {}
  if (typeof raw.alias === 'string') out.alias = raw.alias
  if (isTokenBudget(raw.contextWindow)) out.contextWindow = raw.contextWindow
  if (isTokenBudget(raw.maxOutputTokens)) out.maxOutputTokens = raw.maxOutputTokens
  if (typeof raw.supportsImages === 'boolean') out.supportsImages = raw.supportsImages
  if (Array.isArray(raw.thinkingLevels) && raw.thinkingLevels.every(level => typeof level === 'string')) {
    out.thinkingLevels = [...raw.thinkingLevels]
  }
  if (typeof raw.defaultThinkingLevel === 'string') out.defaultThinkingLevel = raw.defaultThinkingLevel
  return out
}

export function normalizeSelection(value: unknown): SourceSelection {
  if (!isRecord(value)) return {}
  const out: SourceSelection = {}
  const enabled = value.enabledModelIds
  if (Array.isArray(enabled)) {
    const ids = enabled.filter(id => typeof id === 'string')
    if (!enabled.length || ids.length) out.enabledModelIds = ids
  }
  // Model ids such as "__proto__" must be ordinary keys, including in legacy settings.
  const overrides: Record<string, ModelOverride> = Object.create(null)
  if (isRecord(value.overrides)) {
    for (const [id, entry] of Object.entries(value.overrides)) {
      if (!id || !isRecord(entry)) continue
      // Preserve fields from other versions when an unrelated model is edited.
      const extra = Object.entries(entry).filter(([field]) => !isOverrideField(field))
      overrides[id] = { ...Object.fromEntries(extra), ...readOverride(entry) }
    }
  }
  if (Array.isArray(value.imageModelIds)) {
    for (const id of value.imageModelIds) {
      if (typeof id === 'string' && id) (overrides[id] ??= {}).supportsImages = true
    }
  }
  if (isRecord(value.contextBudgets)) {
    for (const [id, budget] of Object.entries(value.contextBudgets)) {
      if (id && isTokenBudget(budget)) (overrides[id] ??= {}).contextWindow = budget
    }
  }
  if (Object.keys(overrides).length) out.overrides = overrides
  return out
}

function parseOverride(value: unknown): ModelOverride | undefined {
  if (!isRecord(value)) return
  const out = readOverride(value)
  if (OVERRIDE_FIELDS.some(field => value[field] !== undefined && out[field] === undefined)) return
  if (out.alias !== undefined) {
    out.alias = out.alias.trim()
    if (out.alias.length > 120) return
  }
  const levels: readonly string[] = HOST_THINKING_LEVELS
  if (out.thinkingLevels) {
    if (!out.thinkingLevels.every(level => levels.includes(level))) return
    if (out.thinkingLevels.length) out.thinkingLevels = [...new Set(out.thinkingLevels)]
    else delete out.thinkingLevels
  }
  if (out.defaultThinkingLevel !== undefined && !levels.includes(out.defaultThinkingLevel)) return
  return out
}

function parseOverrideBaseline(value: unknown) {
  if (!isRecord(value)) return
  const current = readOverride(value)
  const baseline: Record<string, unknown> = {}
  for (const field of OVERRIDE_FIELDS) {
    if (!Object.hasOwn(value, field)) continue
    if (value[field] !== null && current[field] === undefined) return
    baseline[field] = current[field] ?? null
  }
  return baseline
}

// A missing edit map selects the older panel's full-page save. Reject a malformed
// map before the write queue so it cannot accidentally select that behavior.
function parseModelMap<T>(value: unknown, message: string, parse: (entry: unknown) => T | undefined) {
  if (value === undefined) return
  if (!isRecord(value)) throw new SourceSelectionError(message, 'INVALID')
  const entries: Record<string, T> = Object.create(null)
  for (const [id, raw] of Object.entries(value)) {
    const entry = parse(raw)
    if (!isModelId(id) || entry === undefined) throw new SourceSelectionError(message, 'INVALID')
    entries[id] = entry
  }
  return entries
}

export function parseKnownModelIds(value: unknown): Set<string> | undefined {
  return Array.isArray(value) ? new Set(value.filter(isModelId)) : undefined
}

export function parseSelectionEdit(payload: Record<string, unknown>) {
  const invalid = 'invalid selection payload'
  const body = payload.selection
  if (!isRecord(body)) throw new SourceSelectionError(invalid, 'INVALID')
  const selection: SourceSelection = {}
  const enabled = body.enabledModelIds
  if (enabled !== undefined) {
    if (!Array.isArray(enabled) || !enabled.every(isModelId)) throw new SourceSelectionError(invalid, 'INVALID')
    selection.enabledModelIds = [...new Set(enabled)]
  }
  const overrides = parseModelMap(body.overrides, invalid, parseOverride)
  if (overrides) {
    for (const [id, entry] of Object.entries(overrides)) {
      if (!Object.keys(entry).length) delete overrides[id]
    }
    selection.overrides = overrides
  }
  const parseEnabled = (value: unknown) => typeof value === 'boolean' ? value : undefined
  const parseFields = (value: unknown) => Array.isArray(value) && value.every(isOverrideField) ? [...value] : undefined
  return {
    selection,
    known: parseKnownModelIds(payload.knownModelIds),
    enabledEdits: parseModelMap(payload.enabledEdits, 'enabledEdits is invalid', parseEnabled),
    overrideEdits: parseModelMap(payload.overrideEdits, 'overrideEdits is invalid', parseFields),
    overrideBaselines: parseModelMap(payload.overrideBaselines, 'overrideBaselines is invalid', parseOverrideBaseline),
    enabledBaselines: parseModelMap(payload.enabledBaselines, 'enabledBaselines is invalid', parseEnabled),
  }
}

type ModelRoster = readonly { id: string }[]

// A fallback or a temporarily incomplete live roster cannot retire a saved id.
// Keep field overrides visible for fallback rows and conflict snapshots.
export function workBuddySelection(stored: SourceSelection, roster: ModelRoster | undefined) {
  if (!roster) {
    // The fallback cannot judge enabled ids, but persisted field overrides still
    // describe the rows shown from that same fallback and must remain visible to
    // the panel's conflict snapshot.
    return { selection: stored.overrides ? { overrides: stored.overrides } : {}, stale: false }
  }
  const enabled = stored.enabledModelIds
  if (!enabled?.length) return { selection: stored, stale: false }
  const known = new Set(roster.map(model => model.id))
  const stale = !enabled.some(id => known.has(id))
  if (!stale) return { selection: stored, stale: false }
  return { selection: stored.overrides ? { overrides: stored.overrides } : {}, stale: true }
}

export function modelSelectionBaseline(key: string, stored: SourceSelection, roster: ModelRoster | undefined) {
  if (!roster?.length) return stored
  return key === 'cn' || key === 'global'
    ? workBuddySelection(stored, roster).selection
    : publishedSelectionFor(stored, roster.map(model => model.id))
}

export function positiveInteger(value: unknown, fallback: number): number {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.min(MAX_TOKEN_BUDGET, Math.round(number))
}

export function publishedSelectionFor(stored: SourceSelection, catalogIds: readonly string[]): SourceSelection {
  const enabledModelIds = stored.enabledModelIds
  if (!enabledModelIds?.length) return stored
  const known = new Set(catalogIds)
  const kept = [...new Set(enabledModelIds.filter(id => known.has(id)))]
  if (kept.length === 0) {
    const { enabledModelIds: _removed, ...rest } = stored
    return rest
  }
  return { ...stored, enabledModelIds: kept }
}

function sourceModelView(
  id: string,
  nativeName: string,
  native: SourceNativeModel,
  override: ModelOverride = {},
): SourceModelView {
  const editedLevels = Array.isArray(override.thinkingLevels)
    ? native.thinkingLevels.filter(level => override.thinkingLevels!.includes(level))
    : []
  const levels = editedLevels.length > 0 ? editedLevels : native.thinkingLevels
  const defaultThinkingLevel = [override.defaultThinkingLevel, native.defaultThinkingLevel]
    .find(level => level !== undefined && levels.includes(level))
    ?? (override.defaultThinkingLevel || editedLevels.length > 0 ? levels[0] : undefined)
  const alias = typeof override.alias === 'string' && override.alias.trim() !== ''
    ? override.alias.trim()
    : undefined
  const nativeContextWindow = positiveInteger(native.contextWindow, CONSERVATIVE_CONTEXT_WINDOW)
  const nativeCeiling = Math.max(nativeContextWindow, positiveInteger(native.maxContextWindow, 0))
  const declaredWindow = Math.min(
    positiveInteger(
      Number.isFinite(override.contextWindow) ? override.contextWindow : native.contextWindow,
      CONSERVATIVE_CONTEXT_WINDOW,
    ),
    nativeCeiling,
  )
  const nativeMaxOutputTokens = positiveInteger(native.maxTokens, DEFAULT_MAX_TOKENS)
  const outputCeiling = native.outputTiers?.find(tier => declaredWindow <= tier.contextWindow)?.maxTokens
    ?? nativeMaxOutputTokens
  return {
    id,
    name: alias ?? nativeName,
    ...(alias === undefined ? {} : { alias }),
    nativeName,
    contextWindow: declaredWindow,
    maxOutputTokens: Math.min(
      positiveInteger(
        Number.isFinite(override.maxOutputTokens) ? override.maxOutputTokens : outputCeiling,
        DEFAULT_MAX_TOKENS,
      ),
      outputCeiling,
    ),
    nativeContextWindow: native.contextWindow,
    ...(nativeCeiling > nativeContextWindow ? { maxContextWindow: nativeCeiling } : {}),
    nativeMaxOutputTokens,
    ...(native.outputTiers ? { outputTiers: native.outputTiers } : {}),
    supportsImages: typeof override.supportsImages === 'boolean'
      ? override.supportsImages
      : native.supportsImages,
    nativeSupportsImages: native.supportsImages,
    ...(Array.isArray(native.thinkingLevels) && native.thinkingLevels.length > 0
      ? { nativeThinkingLevels: [...native.thinkingLevels] }
      : {}),
    ...(editedLevels.length > 0 ? { thinkingLevels: editedLevels } : {}),
    defaultThinkingLevel,
    ...(native.multiplier === undefined ? {} : { multiplier: native.multiplier }),
    ...(native.requiredPlans === undefined ? {} : { requiredPlans: native.requiredPlans }),
    advanced: Object.keys(override).length > 0,
  }
}

export function sourceRosterFor<T extends SourceCatalogModel>(
  key: string,
  models: readonly T[],
  nativeOf: (model: T) => SourceNativeModel,
  stored: SourceSelection = {},
): SourceModelView[] {
  const source = key.split(':')[0] ?? ''
  const roster: SourceModelView[] = []
  const seen = new Set<string>()
  for (const model of models) {
    const id = String(model.id || '').trim()
    if (!isModelId(id) || seen.has(id)) continue
    if (source === 'trae' && TRAE_INTERNAL_MODEL_ID_RE.test(id)) continue
    const nativeName = typeof model.name === 'string' && model.name !== '' ? model.name : id
    if (!/[\p{L}\p{N}]/u.test(nativeName)) continue
    seen.add(id)
    roster.push(sourceModelView(id, nativeName, nativeOf(model), stored.overrides?.[id]))
  }
  return roster
}

export function sourcePublishedModels<T extends SourceCatalogModel>(
  key: string,
  models: readonly T[],
  nativeOf: (model: T) => SourceNativeModel,
  stored: SourceSelection,
): SourcePublishedModels {
  const roster = sourceRosterFor(key, models, nativeOf, stored)
  return { roster, selection: publishedSelectionFor(stored, roster.map(view => view.id)) }
}

function checkedSelection(
  merged: SourceSelection,
  liveIds: ReadonlySet<string> | undefined,
): SourceSelection {
  const enabled = merged.enabledModelIds
  if ((enabled?.length ?? 0) > MAX_STORED_MODEL_IDS || Object.keys(merged.overrides ?? {}).length > MAX_STORED_MODEL_IDS) {
    throw new SourceSelectionError(
      `每个网关的启用列表和自定义设置各最多保存 ${MAX_STORED_MODEL_IDS} 个模型。`,
      'INVALID',
    )
  }
  if (enabled?.length === 0 || (liveIds?.size && enabled && !enabled.some(id => liveIds.has(id)))) {
    throw new SourceSelectionError('模型设置已变化，请刷新后至少启用一个模型。', 'STALE_SELECTION')
  }
  return merged
}

export function mergeSelectionForPartialRoster(
  selection: SourceSelection,
  prior: SourceSelection,
  known: ReadonlySet<string> | undefined,
  overrideEdits: Readonly<Record<string, readonly string[]>> | undefined,
  enabledEdits: Readonly<Record<string, boolean>> | undefined,
  liveRoster: ModelRoster | undefined,
  overrideBaselines?: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  enabledBaselines?: Readonly<Record<string, boolean>>,
  // Compare edits with the panel's effective view while retaining retired entries in `prior`.
  baselinePrior: SourceSelection = prior,
): SourceSelection {
  const enabledEditCount = enabledEdits === undefined ? undefined : Object.keys(enabledEdits).length
  const mergeEnabled = enabledEditCount === undefined || enabledEditCount > 0
  if (enabledEditCount === 0 && selection.enabledModelIds?.length === 0) {
    throw new SourceSelectionError('模型设置已变化，请刷新后至少启用一个模型。', 'STALE_SELECTION')
  }
  const liveIds = liveRoster?.length ? new Set(liveRoster.map(model => model.id)) : undefined
  if (overrideBaselines !== undefined) {
    for (const [id, baseline] of Object.entries(overrideBaselines)) {
      const edits = overrideEdits?.[id] ?? Object.keys(baseline)
      const current = baselinePrior.overrides?.[id]
      for (const field of edits) {
        if (!Object.hasOwn(baseline, field)) continue
        const expected = baseline[field]
        const actual = current?.[field as keyof ModelOverride]
        const expectedList = Array.isArray(expected) ? expected : undefined
        const actualList = Array.isArray(actual) ? actual : undefined
        const equal = expectedList !== undefined || actualList !== undefined
          ? expectedList !== undefined && actualList !== undefined
            && expectedList.length === actualList.length
            && expectedList.every((value, index) => value === actualList[index])
          : (field === 'alias'
            ? (typeof expected === 'string' ? expected : '') === (typeof actual === 'string' ? actual : '')
            : expected === (actual ?? null))
        if (!equal) {
          throw new SourceSelectionError(STALE_SELECTION_MESSAGE, 'STALE_SELECTION')
        }
      }
    }
  }
  if (enabledBaselines !== undefined) {
    const currentEnabled = baselinePrior.enabledModelIds === undefined
      ? undefined
      : new Set(baselinePrior.enabledModelIds)
    for (const [id, expected] of Object.entries(enabledBaselines)) {
      const actual = currentEnabled === undefined ? true : currentEnabled.has(id)
      if (actual !== expected) {
        throw new SourceSelectionError(STALE_SELECTION_MESSAGE, 'STALE_SELECTION')
      }
    }
  }
  if (known === undefined) return checkedSelection(selection, liveIds)
  const roster = enabledEditCount !== undefined && enabledEditCount > 0 && liveIds ? liveIds : known
  const priorEnabled = prior.enabledModelIds
  const priorIds = new Set(priorEnabled)
  const allOn = priorEnabled === undefined || (priorIds.size > 0 && ![...roster].some(id => priorIds.has(id)))
  const priorOverrides = prior.overrides ?? {}
  const overrides: Record<string, ModelOverride> = Object.create(null) as Record<string, ModelOverride>
  for (const [id, entry] of Object.entries(priorOverrides)) {
    if (known.has(id) && overrideEdits === undefined) continue
    const kept = { ...entry }
    const edited = overrideEdits?.[id]
    if (Array.isArray(edited)) {
      for (const field of edited) delete kept[field as keyof ModelOverride]
    }
    if (Object.keys(kept).length > 0) overrides[id] = kept
  }
  const merged: SourceSelection = { ...selection }
  if (!mergeEnabled) {
    if (priorEnabled === undefined) delete merged.enabledModelIds
    else merged.enabledModelIds = [...priorEnabled]
  }
  if (mergeEnabled && (selection.enabledModelIds !== undefined || enabledEdits !== undefined)) {
    const enabled = new Set<string>()
    if (enabledEdits !== undefined) {
      for (const id of roster) {
        const on = known.has(id) && Object.hasOwn(enabledEdits, id)
          ? enabledEdits[id]
          : allOn || priorIds.has(id)
        if (on) enabled.add(id)
      }
    } else {
      for (const id of selection.enabledModelIds ?? []) enabled.add(id)
    }
    for (const id of priorIds) if (!roster.has(id)) enabled.add(id)
    if (priorEnabled === undefined && roster.size > 0 && [...roster].every(id => enabled.has(id))) {
      delete merged.enabledModelIds
    } else {
      merged.enabledModelIds = [...enabled]
    }
  }
  if (selection.overrides !== undefined) {
    for (const [id, entry] of Object.entries(selection.overrides)) {
      overrides[id] = { ...overrides[id], ...entry }
    }
  }
  if (Object.keys(overrides).length > 0) merged.overrides = overrides
  else delete merged.overrides
  return checkedSelection(merged, mergeEnabled ? liveIds : undefined)
}
