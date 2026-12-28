import type { ModelConfig } from './types.js'

/** The names understood by the DSH model picker for Doubao's native levels. */
export const HOST_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/** Doubao's numeric reasoning IDs expressed with the host's stable names. */
export const DOUBAO_THINKING_LEVELS: Readonly<Record<string, string>> = {
  '3': 'low',
  '4': 'medium',
  '5': 'high',
  '6': 'xhigh',
  '7': 'max',
}

const DEFAULT_REASONING_LEVELS = [
  { id: '3', name: '低', level: 3 },
  { id: '4', name: '中', level: 4 },
  { id: '5', name: '高', level: 5 },
]

/** The live native ladder, with the legacy default used by reasoning models. */
export function reasoningLevelsForModel(model: ModelConfig): NonNullable<ModelConfig['reasoningLevels']> {
  return model.reasoningLevels?.length ? model.reasoningLevels : model.reasoning ? DEFAULT_REASONING_LEVELS : []
}

function selectedReasoningLevels(model: ModelConfig) {
  const levels = reasoningLevelsForModel(model)
  if (!model.thinkingLevels?.length) return levels
  return levels.filter(level => {
    const hostLevel = DOUBAO_THINKING_LEVELS[level.id]
    return hostLevel !== undefined && model.thinkingLevels!.includes(hostLevel)
  })
}

/** Native levels that have a stable name the host can publish and save. */
export function nativeThinkingLevelsForModel(model: ModelConfig): string[] {
  const levels = new Set(reasoningLevelsForModel(model).map(level => DOUBAO_THINKING_LEVELS[level.id]).filter(Boolean))
  return HOST_THINKING_LEVELS.filter(level => levels.has(level))
}

/** Effective host levels after applying a saved per-model selection. */
export function thinkingLevelsForModel(model: ModelConfig): string[] {
  const native = nativeThinkingLevelsForModel(model)
  if (!model.thinkingLevels?.length) return native
  const selected = HOST_THINKING_LEVELS.filter(level => model.thinkingLevels!.includes(level) && native.includes(level))
  return selected.length ? selected : native
}

/**
 * Effective host default for the model, always chosen from its effective ladder.
 * A removed default falls back to the first remaining level, the same choice
 * the model editor shows, so saving without picking one sends what was shown.
 */
export function defaultThinkingLevelForModel(model: ModelConfig): string | undefined {
  const levels = thinkingLevelsForModel(model)
  if (!levels.length) return undefined
  if (model.defaultThinkingLevel && levels.includes(model.defaultThinkingLevel)) return model.defaultThinkingLevel
  const nativeDefault = DOUBAO_THINKING_LEVELS[model.defaultReasoningEffort ?? '']
  return nativeDefault && levels.includes(nativeDefault) ? nativeDefault : levels[0]
}

/** Resolve a host name or native ID to the native level entry sent upstream. */
export function reasoningLevelForModel(model: ModelConfig, effort?: string) {
  const all = reasoningLevelsForModel(model)
  const selected = selectedReasoningLevels(model)
  const available = selected.length ? selected : all
  const byValue = (value: string | undefined) => value === undefined ? undefined
    : available.find(level => level.id === value || DOUBAO_THINKING_LEVELS[level.id] === value)
  return byValue(effort)
    ?? byValue(model.defaultThinkingLevel)
    ?? byValue(model.defaultReasoningEffort)
    ?? available[0]
}

/** Whether a request's named effort is available on this account's model profile. */
export function supportsThinkingLevel(model: ModelConfig, effort: string | undefined): boolean {
  if (!effort) return true
  if (!model.reasoning || model.thinking === 'disabled') return false
  return selectedReasoningLevels(model).some(level => level.id === effort || DOUBAO_THINKING_LEVELS[level.id] === effort)
}
