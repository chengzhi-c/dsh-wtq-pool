/**
 * Doubao work protocol, adapted from dsh-connect-doubao.
 * Copyright (c) 2026 Wahwayhale. MIT.
 * No credentials, private device IDs, or local desktop databases are embedded.
 */
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import type { ModelConfig, QuotaSummary } from '../types.js'
import type { WorkConversation } from '../conversations.js'
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_OUTPUT_BUDGET, formatContextWindow, MAX_CONTEXT_WINDOW, MAX_OUTPUT_BUDGET } from '../model-context.js'
import { doubaoModelId, requiresSubscription } from '../model-access.js'
import { reasoningLevelForModel } from '../thinking-levels.js'
import { IMAGE_TASK_ID } from './image-routing.js'
import type { UploadedWorkImage } from './image-input.js'

export const DOUBAO_ORIGIN = 'https://www.doubao.com'
export const DEFAULT_BOT_ID = '7338286299411103781'
export const PATHS = {
  chat: '/chat/completion', workPage: '/chat', identity: '/passport/account/info/v2/',
  models: '/alice/slot/action_bar_v3/brief_list',
  quota: '/alice/commerce/sale/subscription/quota/summary/',
  quotaDetail: '/alice/commerce/sale/subscription/quota_balance/detail/',
  campaign: '/alice/ug/campaign/v3/detail/', checkin: '/alice/ug/campaign/landing/checkin',
  ack: '/alice/office/tool_local/msg/ack', upload: '/alice/office/tool_local/upload_command_result',
  complete: '/alice/office/tool_local/msg/complete', breakStream: '/im/message/break_stream_msg',
  // Sub-agent (complex task) continuations are fetched after the main reply ends.
  asyncStream: '/chat/async/chunk_stream',
} as const
export const DAILY_CHECKIN_GROUP = 'pc_incentive_task_mvp_v3'
const GROUPED_NUMBER = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/
const MAX_DATE_MS = 8.64e15
const EXPIRING_SOON_MS = 3 * 24 * 60 * 60 * 1000

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
export const string = (value: unknown): string | undefined => typeof value === 'string' && value.length > 0 ? value : undefined
export function number(value: unknown): number | undefined {
  if (typeof value === 'string' && GROUPED_NUMBER.test(value)) value = Number(value.replaceAll(',', ''))
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export interface DailyCheckinTask { scene: string; checkedInToday: boolean; reward?: number; rewardFailed: boolean }
export interface CheckinResult { status: 'success' | 'already' | 'unavailable'; reward?: number; message?: string }
export interface CheckinObservation { status: 'pending' | 'already' | 'unavailable'; reward?: number; message?: string }

export function checkinAmount(value: unknown): number | undefined {
  const amount = number(typeof value === 'string' ? value.trim() : value)
  return Number.isSafeInteger(amount) ? amount : undefined
}

export function parseDailyCheckin(payload: unknown): DailyCheckinTask | undefined {
  const data = record(record(payload)?.data)
  if (data?.hit_v3 === false) return undefined
  if (!data || !Array.isArray(data.tasks) || data.tasks.some(task => !record(task))) throw new Error('签到活动响应缺少有效任务列表。')
  const group = string(data.campaign_group_code) ?? string(data.campaign_code)
  if (group !== DAILY_CHECKIN_GROUP) throw new Error('签到活动响应未确认当前活动。')
  const task = data.tasks.map(record).find(row => row?.campaign_code === 'daily_signin' || row?.task_kind === 'daily_signin')
  if (!task) return undefined
  const scene = string(task.campaign_group_code) ?? group
  const daily = record(task.daily_checkin)
  if (scene !== group || !daily || typeof daily.checked_in_today !== 'boolean') throw new Error('签到任务状态尚未确认。')
  const rewardInfo = record(daily.reward)
  let reward: number | undefined
  let rewardFailed = number(daily.reward_status) === 4 || number(rewardInfo?.reward_status) === 4
  for (const entry of Array.isArray(task.reward_summaries) ? task.reward_summaries : []) {
    const summary = record(entry)
    const amount = checkinAmount(summary?.reward_amount)
    if (amount !== undefined) reward = (reward ?? 0) + amount
    if (number(summary?.reward_status) === 4) rewardFailed = true
  }
  reward = checkinAmount(reward ?? rewardInfo?.reward_amount)
  return { scene, checkedInToday: daily.checked_in_today, ...(reward !== undefined ? { reward } : {}), rewardFailed }
}

/** Display fields must survive the same validation after a save and reload. */
function menuLabel(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return undefined
  const label = value.trim()
  return label && label.length <= max ? label : undefined
}

function modelBadge(tags: unknown): string | undefined {
  if (!Array.isArray(tags)) return undefined
  const seen = new Set<string>()
  let badge = ''
  for (const tag of tags) {
    const label = menuLabel(record(tag)?.text, 100)
    if (!label || seen.has(label)) continue
    const next = badge ? badge + ' · ' + label : label
    // Keep complete tags so a partial multiplier is never displayed.
    if (next.length > 100) continue
    seen.add(label)
    badge = next
  }
  return badge || undefined
}

function contextKey(value: unknown): string | undefined {
  if (Number.isSafeInteger(value)) return String(value)
  return string(value)
}

function contextTokens(value: unknown, menuLabel = false): number | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 && value <= MAX_CONTEXT_WINDOW ? value : undefined
  if (typeof value !== 'string') return undefined
  const match = /^\s*(\d+(?:\.\d+)?)([km]?)\s*(?:tokens?|上下文|窗口)?\s*$/i.exec(value.trim())
  if (!match) return undefined
  // Short numeric menu keys are option indices, not context lengths.
  if (menuLabel && !match[2] && Number(match[1]) < 1_000) return undefined
  const amount = Number(match[1]) * (match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2]?.toLowerCase() === 'k' ? 1_000 : 1)
  return Number.isSafeInteger(amount) && amount > 0 && amount <= MAX_CONTEXT_WINDOW ? amount : undefined
}

function modelExtraParams(value: unknown): ModelConfig['modelExtraParams'] {
  const source = record(value)
  if (!source) return undefined
  const result: NonNullable<ModelConfig['modelExtraParams']> = {}
  for (const [key, item] of Object.entries(source)) {
    if (!/^[A-Za-z0-9_]{1,80}$/.test(key)) continue
    if (typeof item === 'string' && item.length <= 256 && !/[\u0000-\u001f\u007f]/.test(item)) result[key] = item
    else if (typeof item === 'number' && Number.isFinite(item)) result[key] = item
    else if (typeof item === 'boolean') result[key] = item
    if (Object.keys(result).length >= 32) break
  }
  return Object.keys(result).length ? result : undefined
}

function knownContextOptions(name: string, modelItemKey: string): ModelConfig['contextLengthOptions'] | undefined {
  const identity = `${name} ${modelItemKey}`.toLowerCase()
  if (!/deepseek.*v4(?:[.-]1)?.*(?:flash|pro)|glm.*5[.-][34]|kimi.*k3|qwen.*4.*max|mimo.*v2[.-]6.*flash/i.test(identity)) return undefined
  return [256_000, 300_000, 1_000_000].map(tokens => ({
    key: tokens === 1_000_000 ? '1m' : tokens === 300_000 ? '300k' : '256k',
    name: formatContextWindow(tokens),
    tokens,
  }))
}

function contextLength(item: Record<string, unknown>, extra: ModelConfig['modelExtraParams'], fromPage: boolean) {
  const config = record(item.context_length_config)
  const rawOptions = Array.isArray(config?.option_list) ? config.option_list : []
  const seen = new Set<string>()
  const options = rawOptions.flatMap(raw => {
    const option = record(raw)
    const key = contextKey(option?.key)
    if (!key || !/^[A-Za-z0-9._-]{1,40}$/.test(key) || seen.has(key)) return []
    const label = menuLabel(option?.name, 40)
    const tokens = contextTokens(option?.context_length) ?? contextTokens(label, true) ?? contextTokens(key, true)
    if (!tokens) return []
    seen.add(key)
    return [{ key, name: formatContextWindow(tokens), tokens }]
  }).slice(0, 12)
  const declaredWindow = contextTokens(extra?.total_window_size)
  const knownOptions = options.length || declaredWindow ? undefined : knownContextOptions(string(item.name) ?? '', string(item.model_item_key) ?? '')
  const fallback = declaredWindow ?? (knownOptions ? 300_000 : DEFAULT_CONTEXT_WINDOW)
  const requestedDefault = contextKey(config?.default_key) ?? contextKey(config?.selected_key)
  const contextLengthOptions = options.length ? options : knownOptions ?? [{ key: String(fallback), name: formatContextWindow(fallback), tokens: fallback }]
  const defaultOption = contextLengthOptions.find(option => option.key === requestedDefault)
    ?? contextLengthOptions.find(option => option.tokens === fallback)
    ?? contextLengthOptions[0]!
  const nativeContextWindow = defaultOption.tokens
  return {
    contextWindow: nativeContextWindow, nativeContextWindow,
    maxContextWindow: Math.max(...contextLengthOptions.map(option => option.tokens)),
    contextLengthOptions,
    defaultContextLengthKey: defaultOption.key,
    contextLengthSource: !options.length && !declaredWindow ? 'fallback' as const
      : fromPage ? 'page' as const : 'brief' as const,
  }
}

/** IDs are deliberately strings. */
export function parseModels(payload: unknown, fromPage = false): ModelConfig[] {
  const data = record(record(payload)?.data)
  const entries = Array.isArray(data?.entry_list) ? data.entry_list : []
  const rows: ModelConfig[] = []
  const seen = new Set<string>()
  for (const rawEntry of entries) {
    const entry = record(rawEntry)
    const active = record(entry?.active_switch_conf)
    const menu = record(active?.menu_conf_v2)
    const modelList = record(menu?.model_list)
    const legacy = record(active?.menu_conf)
    const items = Array.isArray(modelList?.item_list) ? modelList.item_list : legacy?.item_list
    if (!Array.isArray(items)) continue
    for (const raw of items) {
      const item = record(raw)
      const modelItemKey = string(item?.model_item_key)
      const name = menuLabel(item?.name, 100)
      if (!item || !modelItemKey || !name || !/^[A-Za-z0-9][\w.-]{0,199}$/.test(modelItemKey)) continue
      if (modelItemKey === '4' || /即将下线|已下线/.test(name)) continue
      const requestMode = modelRequestMode(item, name)
      const id = doubaoModelId(modelItemKey, requestMode)
      if (seen.has(id)) continue
      seen.add(id)
      const reasoning = record(item.reasoning_effort_config)
      const options = reasoning?.option_list
      const levels = Array.isArray(options) ? options.flatMap((rawOption) => {
        const option = record(rawOption)
        const level = number(option?.level)
        const label = menuLabel(option?.name, 40)
        return level === undefined || !label || !Number.isSafeInteger(level) ? [] : [{ id: String(level), name: label, level }]
      }) : []
      const defaultLevel = number(reasoning?.default_level ?? reasoning?.default_reasoning_effort)
      const defaultReasoningEffort = levels.find(level => level.level === defaultLevel)?.id
      const badge = modelBadge(item.tag_list)
      const extra = modelExtraParams(item.model_extra_params)
      const context = contextLength(item, extra, fromPage)
      const display = record(item.display_config)
      const images = id !== IMAGE_TASK_ID && (item.is_vl === true || item.supports_images === true || item.multimodal === true
        || item.image_input === true || display?.multimodal === true)
      rows.push({
        id, modelItemKey, name: name.replace(/^工作任务·\s*/, ''),
        enabled: false, mode: 'work', source: 'remote', requestMode,
        ...context, maxTokens: DEFAULT_OUTPUT_BUDGET, nativeMaxOutputTokens: DEFAULT_OUTPUT_BUDGET, outputBudgetCeiling: MAX_OUTPUT_BUDGET,
        ...(extra ? { modelExtraParams: extra } : {}),
        // Only claim reasoning when the live menu provides its supported effort ladder.
        images, reasoning: levels.length > 0, tools: true, thinking: levels.length > 0 ? 'enabled' : 'disabled',
        ...(badge ? { badge } : {}),
        ...(requiresSubscription({ name }) ? { subscriptionRequired: true } : {}),
        ...(Array.isArray(options) ? { reasoningLevels: uniqueReasoningLevels(levels) } : {}),
        ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
      })
    }
  }
  return rows
}

function modelRequestMode(item: Record<string, unknown>, name: string): 'chat' | 'task' {
  const modes = Array.isArray(item.conversation_mode_list) ? item.conversation_mode_list.map(value => String(value).toLowerCase()) : []
  const taskByName = name.startsWith('工作任务')
  const supportsChat = modes.includes('chat') || modes.includes('1')
  const supportsTask = modes.includes('task') || modes.includes('work') || modes.includes('office') || modes.includes('agent') || modes.includes('3')
  if (supportsChat && supportsTask) return String(item.default_mode) === '3' || taskByName ? 'task' : 'chat'
  if (supportsChat) return 'chat'
  if (supportsTask) return 'task'
  if (String(item.default_mode) === '1') return 'chat'
  if (String(item.default_mode) === '3' || taskByName) return 'task'
  return 'chat'
}

/** An empty menu is authoritative. A missing menu cannot withdraw cached entries. */
export function parseSsrModels(html: string): ModelConfig[] | undefined {
  for (const key of ['"modeSelectData"', '"menuConfV2"']) {
    for (let offset = 0; ; ) {
      const found = html.indexOf(key, offset)
      if (found < 0) break
      offset = found + key.length
      let start = offset
      while (/\s/.test(html[start] ?? '')) start++
      if (html[start] !== ':') continue
      start++
      while (/\s/.test(html[start] ?? '')) start++
      if (html[start] !== '{') continue
      const end = jsonObjectEnd(html, start)
      if (end < 0) continue
      let payload: unknown
      try { payload = JSON.parse(html.slice(start, end)) } catch { continue }
      const root = record(payload)
      const config = record(key === '"modeSelectData"' ? root?.menuConfV2 : root)
      const modes = record(config?.mode_list)?.item_list
      if (!Array.isArray(modes)) continue
      let hasMenu = modes.length === 0
      const available = modes.flatMap(mode => {
        const row = record(mode)
        const modeName = typeof row?.default_conversation_mode === 'string' ? row.default_conversation_mode.toLowerCase() : ''
        const requestMode = modeName === 'chat' ? 'chat' : ['task', 'work', 'agent', 'office'].includes(modeName) ? 'task' : undefined
        const items = record(row?.model_list)?.item_list
        if (!requestMode || !Array.isArray(items)) return []
        if (!items.length || items.some(item => string(record(item)?.model_item_key))) hasMenu = true
        return items.filter(Boolean).map(item => ({ ...record(item), conversation_mode_list: [requestMode],
          default_mode: record(item)?.default_mode ?? (requestMode === 'task' ? '3' : '1'),
        }))
      })
      if (!hasMenu) continue
      return parseModels({ data: { entry_list: [{ active_switch_conf: { menu_conf_v2: { model_list: { item_list: available } } } }] } }, true)
    }
  }
}

/** The context menu and its budgets must always come from the same snapshot. */
export function withMenuContext(model: ModelConfig, menu: ModelConfig): ModelConfig {
  const contextWindow = menu.nativeContextWindow ?? menu.contextWindow
  return {
    ...model,
    contextWindow,
    nativeContextWindow: contextWindow,
    maxContextWindow: menu.maxContextWindow,
    contextLengthOptions: menu.contextLengthOptions,
    defaultContextLengthKey: menu.defaultContextLengthKey,
    contextLengthSource: menu.contextLengthSource,
    modelExtraParams: menu.modelExtraParams ?? model.modelExtraParams,
    outputBudgetCeiling: MAX_OUTPUT_BUDGET,
    maxTokens: model.nativeMaxOutputTokens ?? model.maxTokens,
  }
}

function jsonObjectEnd(source: string, start: number): number {
  let depth = 0, quoted = false, escaped = false
  for (let index = start; index < source.length; index++) {
    const character = source[index]
    if (escaped) { escaped = false; continue }
    if (quoted && character === '\\') { escaped = true; continue }
    if (character === '"') { quoted = !quoted; continue }
    if (quoted) continue
    if (character === '{') depth++
    else if (character === '}' && --depth === 0) return index + 1
  }
  return -1
}

function uniqueReasoningLevels(levels: ModelConfig['reasoningLevels']): NonNullable<ModelConfig['reasoningLevels']> {
  const seen = new Set<number>()
  return (levels ?? []).filter(level => {
    if (seen.has(level.level)) return false
    seen.add(level.level)
    return true
  })
}

/** Discovery returns the full ladder. At the storage boundary preserve menu
 * order, the saved preference and the last valid level used by buildWorkBody. */
export function storableModel(row: ModelConfig, preferredEffort = row.defaultReasoningEffort): ModelConfig {
  if (!row.reasoningLevels?.length) return row
  const levels = row.reasoningLevels.filter(item => item.level >= 0 && item.level <= 100 && Number.isSafeInteger(item.level)
    && menuLabel(item.name, 40) && menuLabel(item.id, 20))
  if (levels.length === row.reasoningLevels.length && levels.length <= 20) return row
  const result = { ...row }
  if (levels.length > 20) {
    const selected = levels.findIndex(item => item.id === preferredEffort)
    const extra = selected >= 19 && selected < levels.length - 1 ? levels.slice(selected, selected + 1) : []
    result.reasoningLevels = [...levels.slice(0, 19 - extra.length), ...extra, ...levels.slice(-1)]
  } else if (levels.length) result.reasoningLevels = levels
  else {
    delete result.reasoningLevels
    result.reasoning = false
    result.thinking = 'disabled'
  }
  if (!result.reasoningLevels?.some(level => level.id === result.defaultReasoningEffort)) delete result.defaultReasoningEffort
  return result
}

function pointAmount(value: unknown): number | undefined {
  const parsed = number(typeof value === 'string' ? value.trim() : value)
  return parsed !== undefined && parsed <= Number.MAX_SAFE_INTEGER ? parsed : undefined
}

const quotaCategories = ['积分', '会员', '创作额度包', '活动赠送', '基础额度', '加购额度'] as const
const quotaLimits: Record<number, string> = { 1: '5 小时额度', 2: '每周额度', 4: '每月额度' }
const quotaSections = {
  window_limit_section: '订阅', enterprise_window_limit_section: '企业',
  quota_package_section: quotaCategories[2], incentive_quota_section: quotaCategories[3],
}

function quotaRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(row => record(row)) : []
}

function addPoints(amount: number, delta: number): number {
  const sum = amount + delta
  if (Number.isSafeInteger(sum)) return sum
  const decimals = (value: number) => {
    const [whole, exponent = '0'] = String(value).split('e')
    return (whole?.split('.')[1]?.length ?? 0) - Number(exponent)
  }
  const places = Math.max(decimals(amount), decimals(delta))
  return places > 100 ? sum : Number(sum.toFixed(places))
}

export function hasAvailablePoints(quota: QuotaSummary | undefined, now: number): boolean {
  if (quota?.available === undefined) return true
  let available = quota.available
  for (const row of quota.windows) {
    if (row.limit || row.rolling || row.unit === '%' || !row.remaining || !row.resetAt) continue
    if (Date.parse(row.resetAt) <= now) available = addPoints(available, -row.remaining)
  }
  return available > 0
}

export function parseQuota(payload: unknown, detailPayload?: unknown): QuotaSummary {
  const data = record(record(payload)?.data)
  if (!data) throw new Error('额度响应缺少数据。')
  const detail = record(record(detailPayload)?.data) ?? data
  const windows: QuotaSummary['windows'] = []
  const now = Date.now()
  let computed: number | undefined
  let expiringSoon = 0

  function add(item: Record<string, unknown>, name: string, category: string, limit = false) {
    const labels = [category, name, item.unit, item.amount_unit, item.right_text]
    if (labels.some(text => typeof text === 'string' && /券|次数|次卡|^次$|^张$|[0-9] *(次|张)/.test(text))) return
    const total = pointAmount(item.total_amount)
    const used = pointAmount(item.used_amount)
    const remaining = pointAmount(item.remaining_amount) ?? (total !== undefined && used !== undefined ? Math.max(0, addPoints(total, -used)) : undefined)
    const percent = pointAmount(item.used_percent)
    const end = pointAmount(item.end_time) ?? 0
    const endMs = end < 1e12 ? end * 1000 : end
    if (endMs && endMs <= now) {
      if (!limit) computed ??= 0
      return true
    }
    if (remaining === undefined && percent === undefined) return
    const rolling = limit || Number(item.time_type) === 1
    const row: QuotaSummary['windows'][number] = { name, category }
    if (remaining !== undefined) {
      row.remaining = remaining
      row.unit = '积分'
      if (total !== undefined) row.total = total
      if (used !== undefined) row.used = used
    } else if (percent !== undefined) {
      row.unit = '%'
      row.total = 100
      row.used = Math.min(100, percent)
      row.remaining = addPoints(100, -row.used)
    }
    if (limit) row.limit = true
    if (rolling) row.rolling = true
    if (endMs && endMs <= MAX_DATE_MS) row.resetAt = new Date(endMs).toISOString()
    windows.push(row)
    if (limit || remaining === undefined) return
    computed = addPoints(computed ?? 0, remaining)
    if (!rolling && endMs && endMs - now <= EXPIRING_SOON_MS) expiringSoon = addPoints(expiringSoon, remaining)
    return true
  }

  const summaries = quotaRows(detail.summaries)
  const detailed = new Set<number>()
  for (const group of quotaRows(detail.groups)) {
    const id = Number(group.category)
    const summary = summaries.find(row => Number(row.category) === id)
    const category = menuLabel(group.title, 200) ?? menuLabel(summary?.title, 200) ?? quotaCategories[id] ?? '积分'
    for (const item of quotaRows(group.items)) {
      if (add(item, menuLabel(item.display_name, 200) ?? category, category)) detailed.add(id)
    }
  }
  for (const summary of summaries) {
    const id = Number(summary.category)
    if (detailed.has(id)) continue
    const category = menuLabel(summary.title, 200) ?? quotaCategories[id] ?? '积分'
    add(summary, category, category)
  }

  // Summary windows constrain the same balance. Only type 3 represents a credit package.
  const hasDetail = windows.length > 0 || computed !== undefined
  for (const [key, fallback] of Object.entries(quotaSections)) {
    for (const group of quotaRows(record(data[key])?.window_limit_groups)) {
      const category = menuLabel(group.feature_group_name, 200) ?? fallback
      for (const item of quotaRows(group.window_limits)) {
        const type = Number(item.window_type)
        const label = quotaLimits[type]
        if (label) add(item, label, category, true)
        if (type === 3 && !hasDetail) add(item, menuLabel(item.display_name, 200) ?? category, category)
      }
    }
  }
  if (computed === undefined && !windows.some(row => !row.limit)) {
    for (const item of quotaRows(data.quota_blance_usage)) {
      const name = menuLabel(item.title, 200) ?? '积分'
      add(item, name, name)
    }
  }
  const available = pointAmount(detail.total_remaining_amount) ?? pointAmount(data.quota_remaining_amount) ?? pointAmount(computed)
  const subscription = record(record(data.current_subscription)?.display)
  const planName = menuLabel(subscription?.short_name, 200) ?? menuLabel(subscription?.product_name, 200)
  return {
    ...(planName ? { planName } : {}),
    ...(available !== undefined ? { available } : {}),
    ...(expiringSoon > 0 ? { expiringSoon } : {}),
    windows, updatedAt: new Date(now).toISOString(),
  }
}

export type WorkRequestMode = 'chat' | 'task'
export interface WorkBodyOptions {
  model: ModelConfig
  images?: readonly UploadedWorkImage[]
  requestMode?: WorkRequestMode
  reasoningEffort?: string
  maxTokens?: number
  conversation?: WorkConversation
  clearContext?: boolean
  runtimeRoot: string
  deviceId: string
  aid: string
  clientEnvId: string
  skill?: 'imageGen'
}

export function workOutputBudget(model: ModelConfig, maxTokens?: number): number {
  return Math.min(model.maxTokens, maxTokens ?? model.maxTokens)
}

export function workRequestPrompt(prompt: string, outputBudget: number): string {
  const outputBudgetPrompt = Number.isSafeInteger(outputBudget) && outputBudget > 0
    ? `\n\n本次回答的长度预算不超过 ${outputBudget} tokens。` : ''
  return prompt + outputBudgetPrompt
}

/** Mirror the actual work-mode request shape, with this plugin's own private runtime. */
export function buildWorkBody(prompt: string, options: WorkBodyOptions): Record<string, unknown> {
  const model = options.model
  const conversation = options.conversation
  const thinking = model.reasoning && model.thinking !== 'disabled'
  const effort = thinking ? reasoningLevelForModel(model, options.reasoningEffort)?.level : undefined
  const effortText = effort === undefined ? {} : { reasoning_effort: String(effort) }
  const requestPrompt = workRequestPrompt(prompt, workOutputBudget(model, options.maxTokens))
  const localMessageId = randomUUID()
  const conversationInit = { need_ack_conversation: true }
  const taskParam = options.requestMode === 'chat' ? undefined : {
    thread_local_message_id: [localMessageId],
    client_option: {
      shared_folder_path: [options.runtimeRoot], enable_sandbox: true,
      os: process.platform === 'win32' ? 'Windows' : process.platform, client_env_id: options.clientEnvId,
      sandbox_id: `route-${randomUUID()}`, workspace: options.runtimeRoot,
      agent_workspace: { agent_workspace: options.runtimeRoot, local_skill_paths: [] },
      // Remote planning is allowed; all real user-workspace operations still require Harness tools.
      sandbox_auth_type: 2,
    },
    runtime_type: 2, need_modify_conversation: false,
    agent_task_param: { runtime_type: 2, device_name: hostname(), workspace: options.runtimeRoot, local_device_id: options.deviceId, local_app_id: options.aid, sandbox_auth_type: 2 },
    agent_task_param_change: { runtime_changed: false, device_changed: false, sandbox_auth_type_changed: false },
    task_input_json: JSON.stringify({ text: requestPrompt, files: [], skills: [] }),
  }
  const agentMode = taskParam ? 1 : 2
  const modeId = taskParam ? '3' : '1'
  const modelItemKey = model.modelItemKey
  const orderedContexts = [...(model.contextLengthOptions ?? [])].sort((left, right) => left.tokens - right.tokens)
  const selectedContext = orderedContexts.find(option => option.tokens >= model.contextWindow) ?? orderedContexts.at(-1)
  const memoryProfileKey = selectedContext && selectedContext.key !== model.defaultContextLengthKey ? selectedContext.key : undefined
  const modelParams = { ...(model.modelExtraParams ?? { input_token_limit: model.defaultContextLengthKey ?? '256k' }) }
  if (effort === undefined) delete modelParams.reasoning_effort
  else if (modelItemKey === 'seed-lite-7b') modelParams.reasoning_effort = ({ 3: 'low', 4: 'mid', 5: 'high' } as Record<number, string>)[effort] ?? String(effort)
  return {
    messages: [{ local_message_id: localMessageId, message_status: 0, content_block: [...(options.images?.length ? [{
      block_type: 10052, block_id: randomUUID(), parent_id: '', meta_info: [], append_fields: [],
      content: { pc_event_block: '', attachment_block: { attachments: options.images.map(image => ({
        type: 1, identifier: randomUUID(), image: { name: image.name, uri: image.key,
          image_ori: { url: '', width: image.width ?? 0, height: image.height ?? 0, format: image.name.split('.').at(-1) ?? '', url_formats: {} } },
        parse_state: 0, review_state: 1, upload_status: 1, progress: 100, src: '',
      })) } },
    }] : []), {
      block_type: 10000, block_id: randomUUID(), parent_id: '', meta_info: [], append_fields: [],
      content: { text_block: { text: requestPrompt, icon_url: '', icon_url_dark: '', summary: '' }, pc_event_block: '' },
    }] }],
    option: {
      send_message_scene: '', create_time_ms: Date.now(), collect_id: '', is_audio: false,
      answer_with_suggest: false, agent_mode: agentMode, tts_switch: false, need_deep_think: thinking ? 10001 : 0,
      click_clear_context: options.clearContext === true, from_suggest: false, is_regen: false, is_replace: false,
      is_from_click_option: false, is_from_click_softlink: false, disable_sse_cache: false,
      select_text_action: '', is_select_text: false, resend_for_regen: false, scene_type: 0,
      unique_key: randomUUID(), start_seq: 0, need_create_conversation: !conversation,
      ...(!conversation ? {
        conversation_init_option: conversationInit, ...(taskParam ? { conversation_mode: 2 } : {}),
        conversation_init_ext: { model_item_key: modelItemKey, ...effortText, mode_id: modeId },
      } : {}),
      regen_query_id: [], edit_query_id: [], regen_instruction: '', no_replace_for_regen: false,
      message_from: 0, shared_app_name: '', shared_app_id: '',
      sse_recv_event_options: { support_chunk_delta: true }, support_lazy_fetch_stream: taskParam !== undefined,
      is_ai_playground: false, is_old_user: true,
      ...(taskParam ? { general_task_param: taskParam } : {}),
      recovery_option: { is_recovery: false, req_create_time_sec: Math.floor(Date.now() / 1000), append_sse_event_scene: 0 },
      message_storage_type: 0, related_deleted_message_ids: {}, connector_info_list: [],
      model_config: {
        model_item_key: modelItemKey, ...(effort === undefined ? {} : { reasoning_effort: effort }),
        model_extra_params: modelParams,
        ...(memoryProfileKey ? { memory_profile_key: memoryProfileKey } : {}),
      },
      aggregate_params: {
        mention_skill_list: '[]', mention_plugin_list: '[]', mention_ext: '[{}]', conversation_mode: taskParam && !conversation ? '2' : '',
        mode_id: modeId, model_item_key: modelItemKey, agent_mode: String(agentMode), ...effortText, provider_id: '',
      },
    },
    client_meta: {
      ...(!conversation ? { local_conversation_id: `local_${randomUUID()}` } : {}),
      conversation_id: conversation?.conversationId ?? '', bot_id: DEFAULT_BOT_ID,
      last_section_id: conversation?.sectionId ?? '', last_message_index: conversation?.messageIndex ?? null,
      local_permissions: [],
    },
    user_context: [],
    ext: {
      agent_mode: String(agentMode), use_deep_think: thinking ? '10001' : '0', sub_conv_firstmet_type: '1',
      ...(taskParam ? { general_task_param: JSON.stringify(taskParam) } : {}), collection_id: '', is_finish: '1',
      ...(!conversation ? { conversation_init_option: JSON.stringify(conversationInit) } : {}),
      ...(options.skill === 'imageGen' ? { input_skill: JSON.stringify({ skill_id: '3', skill_type: 3, variables: {} }) } : {}),
      commerce_credit_config_enable: '0',
    },
  }
}

export interface DoubaoFrame { id?: string; event?: string; data: string }
function parseFrame(block: string): DoubaoFrame | undefined {
  const frame: DoubaoFrame = { data: '' }
  const data: string[] = []
  for (const line of block.split(/\r\n|[\r\n]/)) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') frame.event = value
    else if (field === 'id') frame.id = value
    else if (field === 'data') data.push(value)
  }
  frame.data = data.join('\n')
  if (!frame.event && frame.data === '[DONE]') return { event: 'SSE_REPLY_END', data: '{"end_type":3}' }
  return frame.event || frame.data ? frame : undefined
}

export class FrameSizeError extends Error {}

/** Scan only new input and one pending line break; join each completed frame once. */
export class DoubaoFrameParser {
  private parts: string[] = []
  private size = 0
  private tail = ''
  private skipLF = false
  constructor(private readonly maxCharacters: number) {}

  push(chunk: string, final = false): DoubaoFrame[] {
    if (!chunk && !final) return []
    if (this.skipLF && chunk.startsWith('\n')) chunk = chunk.slice(1)
    const frames: DoubaoFrame[] = []
    const prefix = this.tail
    const scan = prefix + chunk
    const separators = /(?:\r\n|\r(?!\n)|\n){2}/g
    let start = 0
    let separator: RegExpExecArray | null
    while ((separator = separators.exec(scan))) {
      const end = separator.index - prefix.length
      this.assertSize(this.size + end - start)
      const prior = this.parts.join('')
      const block = end < 0 ? prior.slice(0, end) : prior + chunk.slice(start, end)
      const frame = parseFrame(block)
      if (frame) frames.push(frame)
      this.parts = []; this.size = 0
      start = end + separator[0].length
    }
    const remaining = chunk.slice(start)
    // Dispatch a blank line ending in CR now, even if its LF arrives in the next chunk.
    this.skipLF = !final && !remaining && chunk.endsWith('\r')
    const tail = (start ? remaining : scan).slice(-2).match(/\r\n$|[\r\n]$/)?.[0] ?? ''
    this.assertSize(this.size + remaining.length - tail.length)
    if (remaining) { this.parts.push(remaining); this.size += remaining.length }
    this.tail = tail
    if (final) {
      // Match the transport's historical EOF flush, including a final CR/LF
      // that becomes part of the delimiter rather than the data field.
      if (this.size) frames.push(...this.push('\n\n'))
      this.parts = []; this.size = 0; this.tail = ''
    }
    return frames
  }

  private assertSize(size: number): void {
    if (size > this.maxCharacters) throw new FrameSizeError('SSE frame exceeds the character limit.')
  }
}

export function workErrorCode(event: string | undefined, payload: unknown): number | undefined {
  const data = payload as { error_code?: unknown; code?: unknown; error_details?: { has_error?: boolean; error_code?: unknown } } | undefined
  const code = Number(data?.error_code) || Number(data?.error_details?.error_code)
  if (code) return code
  if (event === 'STREAM_ERROR' || data?.error_details?.has_error === true) return Number(data?.code) || -1
}

interface ThinkingRoot { id: string; closed: boolean }

/** A full message can repeat text that was already streamed one block at a time. */
class MessageText {
  readonly blocks = new Map<string, { text: string; end: number }>()
  readonly channels = new Map<string, ThinkingRoot | 'text'>()
  active?: 'text' | { root?: ThinkingRoot; id?: string }
  readonly thoughts = new Map<string, string>()
  readonly summaries = new Map<string, string>()
  activeId = ''
  text = ''

  append(value: string, id = this.activeId): void {
    this.activeId = id
    if (!value) return
    this.text += value
    const prior = this.blocks.get(id)?.text ?? ''
    this.blocks.set(id, { text: prior + value, end: this.text.length })
  }
}

export class ReplyText {
  private readonly messages: Map<string, MessageText>
  current: MessageText
  private messageId?: string
  private resumeId?: string
  private beforeFull?: string

  constructor(previous?: ReplyText) {
    this.messages = previous?.messages ?? new Map()
    this.resumeId = previous?.messageId ?? previous?.resumeId
    this.current = previous && !previous.messageId ? previous.current : new MessageText()
  }

  startAnswer(): void {
    const active = this.current.active
    if (active !== 'text' && active?.root) active.root.closed = true
    this.current.active = 'text'
  }

  select(messageId: unknown, full = false): void {
    // A continuation can revise the last answer before repeating its message ID.
    if (full && !messageId) messageId = this.resumeId
    if (typeof messageId === 'string' && messageId && this.messageId !== messageId) {
      const saved = this.messages.get(messageId)
      if (this.messageId) this.current = saved ?? new MessageText()
      else if (saved) {
        // The first deltas on a continuation can precede the message ID.
        for (const [id, block] of this.current.blocks) saved.append(block.text, id || saved.activeId)
        for (const field of ['thoughts', 'summaries'] as const) {
          for (const [id, text] of this.current[field]) saved[field].set(id, (saved[field].get(id) ?? '') + text)
        }
        for (const [id, channel] of this.current.channels) saved.channels.set(id, channel)
        saved.active = this.current.active ?? saved.active
        if (this.current.activeId) saved.activeId = this.current.activeId
        this.current = saved
      }
      this.resumeId = undefined
      this.messageId = messageId
      this.messages.set(messageId, this.current)
    }
    // A full message can split or rename blocks. Compare the whole answer once.
    if (full) {
      this.beforeFull = this.current.text
      this.current.blocks.clear()
      this.current.activeId = ''
      this.current.text = ''
    }
  }

  finishFrame(text: string): string {
    const prefix = this.beforeFull
    this.beforeFull = undefined
    return prefix ? this.suffix(text, prefix) : text
  }

  resume(): void {
    if (this.resumeId) this.select(this.resumeId)
  }

  retract(id: unknown): void {
    this.resume()
    const target = typeof id === 'string' && id ? id : this.current.activeId
    if (this.current.blocks.has(target)) {
      throw new Error('豆包撤回了已显示的内容，请重新生成。')
    }
  }

  private suffix(text: string, prefix: string, atEnd = true): string {
    if (!text.startsWith(prefix) || (!atEnd && text !== prefix)) {
      throw new Error('豆包修改了已显示的内容，请重新生成。')
    }
    return text.slice(prefix.length)
  }

  thinkingRoot(id: string): ThinkingRoot | undefined {
    const channel = this.current.channels.get(id) ?? (this.resumeId ? this.messages.get(this.resumeId)?.channels.get(id) : undefined)
    return channel === 'text' ? undefined : channel
  }

  reasoning(text: string, id: string | undefined, operation: unknown, field: 'thoughts' | 'summaries' = 'thoughts'): string {
    const key = id || ''
    const history = this.current[field]
    let prior = history.get(key) ?? ''
    const replace = this.beforeFull !== undefined || Number(operation) === 2
    // A full message can supply the first ID for previously anonymous reasoning.
    const anonymous = history.get('')
    if (this.beforeFull !== undefined && id && !prior && anonymous && text.startsWith(anonymous)) {
      prior = anonymous
      history.delete('')
    }
    history.set(key, replace ? text : prior + text)
    return replace && text.startsWith(prior) ? text.slice(prior.length) : text
  }

  delta(text: string | undefined, id?: string, operation?: unknown): string {
    const message = this.current
    if (id) message.activeId = id
    if (text === undefined) return ''
    // Ordinary deltas may repeat. A block replacement can only grow at the end.
    const block = this.beforeFull === undefined && Number(operation) === 2
      ? message.blocks.get(message.activeId) : undefined
    const delta = block ? this.suffix(text, block.text, block.end === message.text.length) : text
    message.append(delta)
    return delta
  }
}

/** A patch can carry the same blocks in two formats during a protocol change. */
export function workContent(event: string | undefined, payload: unknown, reply?: ReplyText): {
  blocks: unknown; question?: string; confirmation?: boolean
} {
  const select = (value: unknown, fallback?: unknown) => {
    const row = value as { content_blocks_v2?: unknown; content_block?: unknown } | undefined
    const newer = row?.content_blocks_v2
    return Array.isArray(newer) && newer.length ? newer : row?.content_block ?? fallback
  }
  const data = payload as {
    content?: unknown; patch_op?: unknown; message_id?: unknown; meta?: { message_id?: unknown }
    message?: { message_id?: unknown; user_type?: unknown; content?: unknown }
  } | undefined
  let blocks: unknown
  if (event === 'FULL_MSG_NOTIFY') {
    const message = data?.message
    if (message?.user_type !== 2 && message?.user_type !== '2') return { blocks: undefined }
    reply?.select(message.message_id, true)
    blocks = select(message)
    if (blocks === undefined || (Array.isArray(blocks) && !blocks.length)) {
      let content = message.content
      if (typeof content === 'string' && content.trimStart().startsWith('[')) {
        try {
          const parsed = JSON.parse(content)
          if (Array.isArray(parsed) && parsed.length && parsed.every(item => typeof item?.block_type === 'number')) content = parsed
        } catch { /* Plain answers may start with a bracket. */ }
      }
      blocks = typeof content === 'string' && content
        ? { block_type: 10000, content: { text_block: { text: content } } }
        : select(content, Array.isArray(content) ? content : undefined)
    }
  } else if (event === 'STREAM_MSG_NOTIFY') {
    reply?.select(data?.meta?.message_id)
    blocks = select(data?.content)
  } else if (Array.isArray(data?.patch_op)) {
    reply?.select(data.message_id)
    blocks = data.patch_op.flatMap(operation => {
      if (operation?.patch_object != null && Number(operation.patch_object) !== 1) return []
      const patch = operation?.patch_value ?? operation
      const values = select(patch, patch)
      const type = Number(operation?.patch_type)
      if (type === 1 || type === 2 || type === 3) {
        for (const block of Array.isArray(values) ? values : [values]) {
          if (block && typeof block === 'object') block.patch_type ??= type
        }
      }
      return values
    })
  } else {
    reply?.select(data?.message_id)
    blocks = select(payload, payload)
  }

  // Tool results can contain examples of cards. Only top-level cards pause a turn.
  const questions: string[] = []
  let waiting = false
  const label = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  for (const block of Array.isArray(blocks) ? blocks : [blocks]) {
    const quick = block?.content?.quick_reply_block
    if (block?.block_type === 10041 || block?.block_type === 10066 ||
      (Number(quick?.status) === 1 && [2, 7, 8, 9, 10, 12].includes(Number(quick.scene)))) {
      return { blocks, confirmation: true }
    }
    const ask = block?.content?.interaction_ask_block
    if (!ask || (ask.status !== 1 && ask.status !== '1') || Number(ask.quick_reply_scene) === 11) continue
    waiting = true
    if (!Array.isArray(ask.questions)) continue
    for (const question of ask.questions) {
      const title = label(question?.title)
      if (!title) continue
      const options = Array.isArray(question.options)
        ? question.options.map((option: { label?: unknown }) => label(option?.label)).filter(Boolean).slice(0, 4)
        : []
      questions.push(options.length ? title + '\n\n' + options.join(' / ') : title)
    }
  }
  if (!waiting) return { blocks }
  return { blocks, question: questions.join('\n\n') || '豆包需要补充信息，请在豆包客户端查看具体问题。' }
}

const IMAGE_VARIANTS = ['image_ori_raw', 'image_ori', 'image_preview', 'image_thumb'] as const
export interface DoubaoImage {
  url: string
  key?: string
  taskId?: string
  width?: number
  height?: number
  /** Retained so later frames can upgrade a preview without downgrading an original. */
  variant?: typeof IMAGE_VARIANTS[number]
}

function creationImage(value: unknown): DoubaoImage | undefined {
  const creation = record(value), image = record(creation?.image)
  if (!image) return undefined
  for (const variant of IMAGE_VARIANTS) {
    const candidate = record(image[variant]), url = string(candidate?.url)?.trim()
    if (!url) continue
    // A rounded numeric task ID can alias several distinct images.
    const id = creation?.id
    const taskId = typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 ? String(id) : string(id)?.trim()
    const key = string(image.key)?.trim()
    const width = candidate?.width, height = candidate?.height
    return { url, variant,
      ...(taskId ? { taskId } : {}), ...(key ? { key } : {}),
      ...(typeof width === 'number' && Number.isSafeInteger(width) && width > 0 ? { width } : {}),
      ...(typeof height === 'number' && Number.isSafeInteger(height) && height > 0 ? { height } : {}),
    }
  }
  return undefined
}

/** Merge by every stable alias, including identities learned in later frames. */
export function mergeImage(out: DoubaoImage[], image: DoubaoImage): void {
  const matches = out.flatMap((previous, index) => (image.taskId !== undefined && previous.taskId === image.taskId)
    || (image.key !== undefined && previous.key === image.key) || previous.url === image.url ? [index] : [])
  const first = matches[0]
  if (first === undefined) { out.push(image); return }
  const rank = (value: DoubaoImage): number => value.variant === undefined ? IMAGE_VARIANTS.length : IMAGE_VARIANTS.indexOf(value.variant)
  let merged = out[first]!
  // A later frame may connect two earlier records that only knew different aliases.
  for (const next of [...matches.slice(1).map(index => out[index]!), image]) {
    const [best, other] = rank(next) <= rank(merged) ? [next, merged] : [merged, next]
    // A thumbnail's dimensions do not describe the full-size result.
    merged = best.url === other.url ? { ...other, ...best } : { ...best }
    if (!merged.taskId && other.taskId) merged.taskId = other.taskId
    if (!merged.key && other.key) merged.key = other.key
  }
  out[first] = merged
  for (const index of matches.slice(1).reverse()) out.splice(index, 1)
}

/** Track creation results across streaming frames, preferring usable original images. */
export function collectImages(node: unknown, out: DoubaoImage[] = [], depth = 0): DoubaoImage[] {
  if (depth > 40 || node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const value of node) collectImages(value, out, depth + 1); return out }
  const item = record(node)!
  if (item.block_type === 2074) {
    const creations = record(record(item.content)?.creation_block)?.creations
    if (Array.isArray(creations)) for (const raw of creations) {
      const image = creationImage(raw)
      if (!image) continue
      mergeImage(out, image)
    }
  }
  if (item.block_type === 10084) {
    const media = record(record(item.content)?.rich_media_layout_block)?.media
    if (Array.isArray(media)) for (const raw of media) {
      const entry = record(raw)
      // Final answer creations also arrive in rich media layouts. The hidden
      // gen_image_block tool summary is not a delivered image result.
      if (entry?.type !== 6) continue
      const image = creationImage(entry.creation)
      if (image) mergeImage(out, image)
    }
  }
  for (const child of Object.values(item)) if (child !== null && typeof child === 'object') collectImages(child, out, depth + 1)
  return out
}

export interface BlockState {
  reply: ReplyText
  titles: Set<string>
  titlesByBlock: Map<string, string>
  suppressedSummary: Map<string, string>
}
export function blockState(): BlockState { return { reply: new ReplyText(), titles: new Set(), titlesByBlock: new Map(), suppressedSummary: new Map() } }

const PLACEHOLDER = /^(?:正在思考(?:中)?|思考中|已(?:完成)?(?:深度)?思考(?:\s*[（(].*[)）])?|深度思考(?:中)?|思考完成|正在(?:生成图片|生图)|已完成(?:图片生成|生图)|thinking|thought)(?:[.。…]+)?$/i
export function collectText(node: unknown, state: BlockState, depth = 0): { text: string; reasoning: string } {
  if (depth > 40) return { text: '', reasoning: '' }
  if (Array.isArray(node)) return node.map(value => collectText(value, state, depth + 1)).reduce((out, value) => ({ text: out.text + value.text, reasoning: out.reasoning + value.reasoning }), { text: '', reasoning: '' })
  const item = record(node)
  if (!item) return { text: '', reasoning: '' }
  if (item.is_deleted === true || Number(item.patch_type) === 3) {
    state.reply.retract(item.block_id ?? item.id)
    return { text: '', reasoning: '' }
  }
  let text = ''
  let reasoning = ''
  if (Number(item.patch_type) === 2) state.reply.resume()
  const message = state.reply.current
  const active = message.active === 'text' ? undefined : message.active
  if (typeof item.block_type === 'number') {
    const id = string(item.block_id)
    const parent = string(item.parent_id)
    const isRoot = item.block_type === 10040
    const link = isRoot || item.parent_id == null ? id : parent
    let root = link ? state.reply.thinkingRoot(link) : undefined
    if (isRoot && id) {
      if (root?.id !== id) root = { id, closed: false }
      if (item.is_finish === true) root.closed = true
    } else if (root && root.id === id && !parent) {
      // Only children inherit an omitted parent. An answer can reuse the root ID.
      root = undefined
    }
    const thinking = isRoot || root !== undefined
    if (root && id) message.channels.set(id, root)
    const content = record(item.content)
    const textBlock = record(content?.text_block)
    const thinkingBlock = record(content?.thinking_block)
    const value = typeof textBlock?.text === 'string' ? textBlock.text : undefined
    const summary = typeof textBlock?.summary === 'string' ? textBlock.summary : undefined
    if (!thinking && textBlock) {
      text = state.reply.delta(value, id, item.patch_type)
    } else if (value) {
      reasoning = state.reply.reasoning(value, id, item.patch_type)
    } else if (thinking && summary && !PLACEHOLDER.test(summary.trim())) {
      const title = id ? state.titlesByBlock.get(id) ?? (parent ? state.titlesByBlock.get(parent) : undefined)
        ?? (root ? state.titlesByBlock.get(root.id) : undefined) : undefined
      const normalized = summary.trim()
      const suppressed = id ? state.suppressedSummary.get(id) : undefined
      const emitted = id && message.summaries.has(id)
      // The first and last summaries can echo the same block's display title.
      if (id && title === normalized && (!emitted || item.is_finish === true)) {
        state.suppressedSummary.set(id, normalized)
      } else if (emitted || suppressed !== normalized) {
        reasoning = state.reply.reasoning(summary, id, item.patch_type, 'summaries')
      }
      state.titles.add(normalized)
    }
    if (thinking && thinkingBlock && thinkingBlock.empty_disable_click !== true) {
      const title = [thinkingBlock.finish_title, thinkingBlock.unfold_streaming_title, thinkingBlock.streaming_title]
        .find(candidate => typeof candidate === 'string' && candidate.trim() && !PLACEHOLDER.test(candidate.trim()))
      if (typeof title === 'string') {
        const normalized = title.trim()
        if (id) state.titlesByBlock.set(id, normalized)
        if (!state.titles.has(normalized)) { state.titles.add(normalized); reasoning += `${reasoning ? '\n\n' : ''}${title}\n\n` }
      }
    }
    if (!thinking && textBlock) {
      if (id) message.channels.set(id, 'text')
      state.reply.startAnswer()
    } else if (isRoot && item.is_finish === true && active && root === active.root) {
      // A final answer may start directly with an anonymous delta. Late
      // patches with an explicit reasoning ID still belong to that block.
      message.active = undefined
    } else if (thinking && !root?.closed && item.is_finish !== true && (value || !isRoot || message.active !== 'text' || item.is_finish === false)) {
      // Keep the old ID for late patches, but only the new root can direct
      // subsequent anonymous deltas even if the old finish marker is missing.
      if (active?.root && root !== active.root) active.root.closed = true
      message.active = { root, id }
    }
    // The text block above was already consumed; visit only nested block collections.
    for (const [key, child] of Object.entries(item)) {
      if (key === 'content') {
        for (const [contentKey, contentChild] of Object.entries(content ?? {})) {
          if (['text_block', 'thinking_block', 'interaction_ask_block', 'quick_reply_block'].includes(contentKey)) continue
          const part = collectText(contentChild, state, depth + 1); text += part.text; reasoning += part.reasoning
        }
      } else if (typeof child === 'object' && child !== null) { const part = collectText(child, state, depth + 1); text += part.text; reasoning += part.reasoning }
    }
  } else if (typeof item.text === 'string' && !('content_block' in item) && !('message' in item) && (typeof item.id === 'string' || depth === 0)) {
    const id = string(item.id)
    if (id ? state.reply.thinkingRoot(id) : active) {
      reasoning = state.reply.reasoning(item.text, id ?? active?.id, item.patch_type)
    } else {
      if (id) state.reply.startAnswer()
      text = state.reply.delta(item.text, id, item.patch_type)
    }
  } else {
    for (const child of Object.values(item)) if (typeof child === 'object' && child !== null) { const part = collectText(child, state, depth + 1); text += part.text; reasoning += part.reasoning }
  }
  return { text, reasoning }
}
