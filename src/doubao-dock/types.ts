import type { WorkTimeouts } from './doubao/work-timeouts.js'

/** Authentication belongs to the user's Doubao Work account, never Ark API keys. */
export interface DoubaoSessionSecret {
  cookie: string
  userAgent: string
  referer?: string
  secChUa?: string
  query?: Record<string, string>
  capturedAt: string
}
export interface SessionIdentity { userId?: string; nickname?: string; avatarUrl?: string }
export interface Account {
  id: string
  label: string
  session: DoubaoSessionSecret
  identity?: SessionIdentity
  source: 'browser' | 'manual' | 'local'
  createdAt: string
  modelsRequestedAt?: number
  quotaRequestedAt?: number
  cookieRequestedAt?: number
}
export interface ModelConfig {
  id: string
  name: string
  modelItemKey: string
  mode: 'work'
  source: 'remote' | 'fallback' | 'manual'
  requestMode?: 'chat' | 'task'
  badge?: string
  alias?: string
  /** Product requirement, not a claim that the active account has a subscription. */
  subscriptionRequired?: boolean
  reasoningLevels?: Array<{id: string; name: string; level: number}>
  defaultReasoningEffort?: string
  /** Host-facing thinking levels selected for this account and model. */
  thinkingLevels?: string[]
  defaultThinkingLevel?: string
  enabled: boolean
  /** Explicit choices can outlive a menu change or coincide with a new default. */
  preferredContextWindow?: number
  preferredMaxTokens?: number
  /** Context currently available to Harness. */
  contextWindow: number
  /** Context advertised by the current account's online model menu. */
  nativeContextWindow?: number
  /** Highest context tier advertised by the current account's online model menu. */
  maxContextWindow?: number
  contextLengthOptions?: Array<{ key: string; name: string; tokens: number }>
  defaultContextLengthKey?: string
  contextLengthSource?: 'brief' | 'page' | 'fallback'
  modelExtraParams?: Record<string, string | number | boolean>
  /** Output length requested in the prompt. */
  maxTokens: number
  nativeMaxOutputTokens?: number
  /** Upper bound for the editable prompt budget. */
  outputBudgetCeiling?: number
  /** Native image input, configured per model when the upstream menu omits modality metadata. */
  images: boolean
  nativeImages?: boolean
  preferredImages?: boolean
  reasoning: boolean
  tools: boolean
  thinking: 'auto' | 'enabled' | 'disabled'
}
export interface QuotaWindow { name: string; category?: string; limit?: boolean; remaining?: number; used?: number; total?: number; unit?: string; resetAt?: string; rolling?: boolean }
export interface QuotaSummary { planName?: string; available?: number; expiringSoon?: number; windows: QuotaWindow[]; updatedAt: string }
export interface Health {
  state: 'available' | 'credentials' | 'rate_limited' | 'network' | 'error' | 'unknown'
  checkedAt: string
  latencyMs?: number
  message?: string
}
export interface CheckinStatus {
  /** Calendar day in Asia/Shanghai, independently of the host's timezone. */
  date: string
  checkedAt: string
  status: 'success' | 'already' | 'unavailable' | 'error'
  message?: string
  reward?: number
  /** Persisted retry metadata; never includes upstream response bodies. */
  attempts?: number
  code?: string
}
/** Read-only daily observation, independent of claim attempts and retry barriers. */
export interface CheckinCheck extends Omit<CheckinStatus, 'status' | 'attempts'> {
  status: 'pending' | 'already' | 'unavailable' | 'error'
}
export interface DockState {
  version: 2
  accounts: Account[]
  /** The catalog and model editor keep this account even when new chats use the pool. */
  activeAccountId: string | null
  automatic?: boolean
  models: ModelConfig[]
  /** Optional account-specific model settings, keyed only by stable local account ID. */
  modelProfiles?: Record<string, ModelConfig[]>
  /** Configured models missing from the account's latest menu. */
  unavailableModelProfiles?: Record<string, ModelConfig[]>
  /** Compare-and-set version of catalog and user model preferences. */
  modelRevision: number
  workTimeouts: WorkTimeouts
  health: Record<string, Health>
  quota: Record<string, QuotaSummary>
  autoCheckin: boolean
  checkins: Record<string, CheckinStatus>
  checkinChecks: Record<string, CheckinCheck>
}
export interface PublicAccount extends Pick<Account, 'id' | 'label'> {
  quota?: QuotaSummary
  checkin?: CheckinStatus
  checkinCheck?: CheckinCheck
}
