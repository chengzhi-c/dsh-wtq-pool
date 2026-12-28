import type { ModelConfig, DoubaoSessionSecret } from './types.js'
import {
  DEFAULT_OUTPUT_BUDGET, formatContextWindow, MAX_CONTEXT_WINDOW, MAX_OUTPUT_BUDGET, MIN_CONTEXT_WINDOW,
} from './model-context.js'
import { doubaoModelId, requiresSubscription } from './model-access.js'
import { HOST_THINKING_LEVELS, nativeThinkingLevelsForModel } from './thinking-levels.js'

export class InputError extends Error {
  readonly status = 400
  readonly code = 'INVALID_INPUT'
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('请求必须是 JSON 对象')
  return value as Record<string, unknown>
}

export function text(value: unknown, name: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f]/.test(value)) {
    throw new InputError(`${name}不能为空，且不能包含控制字符或超过 ${max} 个字符`)
  }
  return value.trim()
}

export function validateSession(value: unknown): DoubaoSessionSecret {
  const raw = object(value)
  const cookie = text(raw.cookie, 'Cookie', 32768)
  if (!/(?:^|;\s*)(?:sessionid|sessionid_ss)=/.test(cookie)) {
    throw new InputError('会话中未找到豆包登录 Cookie，请重新登录')
  }
  const userAgent = text(raw.userAgent, 'User-Agent', 1024)
  const result: DoubaoSessionSecret = {
    cookie,
    userAgent,
    capturedAt: text(raw.capturedAt || new Date().toISOString(), '会话时间'),
  }
  if (raw.referer !== undefined) {
    const referer = text(raw.referer, 'Referer', 2048)
    if (referer !== 'chrome://doubao-chat/' && !referer.startsWith('https://www.doubao.com/')) {
      throw new InputError('Referer 必须来自 www.doubao.com 或豆包客户端')
    }
    result.referer = referer
  }
  if (raw.secChUa !== undefined) result.secChUa = text(raw.secChUa, 'sec-ch-ua', 1024)
  if (raw.query !== undefined) {
    const query = object(raw.query)
    if (Object.keys(query).length > 80) throw new InputError('请求身份参数过多')
    result.query = {}
    for (const [key, value] of Object.entries(query)) {
      if (!/^[\w-]{1,80}$/.test(key)) throw new InputError('请求参数名称无效')
      result.query[key] = text(value, '请求身份参数', 2048)
    }
  }
  return result
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new InputError(`${name}必须为 ${min}–${max} 之间的整数`)
  }
  return value
}

export const MAX_CATALOG_MODELS = 200

export function validateModels(value: unknown): ModelConfig[] {
  // Existing installations can already have 200 catalog entries plus the
  // locally generated Seedream alias. Keep that exact shape readable/editable.
  if (!Array.isArray(value) || value.length > MAX_CATALOG_MODELS + 1 ||
    (value.length > MAX_CATALOG_MODELS && !value.some(row => row?.id === 'image-gen' && row.source === 'fallback'))) {
    throw new InputError(`模型列表最多包含 ${MAX_CATALOG_MODELS} 个模型和一个内置生图入口`)
  }
  const ids = new Set<string>()
  // Visit holes as undefined so a sparse draft cannot serialize to null rows.
  return Array.from(value, raw => {
    const item = object(raw)
    const storedId = text(item.id, '模型 ID', 256)
    const modelItemKey = text(item.modelItemKey, '工作模型 Key', 256)
    const requestMode = item.requestMode === 'chat' ? 'chat' : 'task'
    const legacyId = storedId === modelItemKey || storedId === modelItemKey + ':task'
    const id = item.source === 'remote' && legacyId ? doubaoModelId(modelItemKey, requestMode) : storedId
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(id) || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(modelItemKey)) {
      throw new InputError('模型 ID 和 Key 只能包含字母、数字及 . _ : / -')
    }
    if (ids.has(id)) throw new InputError('模型 ID 不能重复')
    ids.add(id)
    const contextWindow = integer(item.contextWindow, '上下文长度', MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW)
    const maxTokens = integer(item.maxTokens, '输出预算', 1, MAX_OUTPUT_BUDGET)
    for (const key of ['enabled', 'images', 'reasoning', 'tools']) {
      if (typeof item[key] !== 'boolean') throw new InputError(`${key} 必须为布尔值`)
    }
    if (!['auto', 'enabled', 'disabled'].includes(item.thinking as string)) throw new InputError('思考模式无效')
    if (item.mode !== 'work' || !['remote', 'fallback', 'manual'].includes(item.source as string)) {
      throw new InputError('工作模型来源无效')
    }
    if (id === 'image-gen' && item.images) {
      throw new InputError('Seedream 生图入口暂未接入图片输入，请关闭该选项')
    }

    const nativeContextWindow = integer(item.nativeContextWindow ?? contextWindow, '原生上下文长度',
      MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW)
    const nativeMaxOutputTokens = integer(item.nativeMaxOutputTokens ?? DEFAULT_OUTPUT_BUDGET, '原生最大输出',
      1, DEFAULT_OUTPUT_BUDGET)
    const contextLengthOptions = Array.isArray(item.contextLengthOptions)
      ? Array.from(item.contextLengthOptions, rawOption => {
        const option = object(rawOption)
        const key = text(option.key, '上下文档位Key', 40)
        if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new InputError('上下文档位Key无效')
        return {
          key,
          name: text(option.name, '上下文档位名称', 40),
          tokens: integer(option.tokens, '上下文档位长度', MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW),
        }
      })
      : [{ key: String(nativeContextWindow), name: formatContextWindow(nativeContextWindow), tokens: nativeContextWindow }]
    if (contextLengthOptions.length === 0 || contextLengthOptions.length > 12
      || new Set(contextLengthOptions.map(option => option.key)).size !== contextLengthOptions.length) {
      throw new InputError('上下文档位无效')
    }
    const maxContextWindow = Math.max(...contextLengthOptions.map(option => option.tokens))
    if (contextWindow > maxContextWindow || nativeContextWindow > maxContextWindow) {
      throw new InputError('上下文长度超过豆包当前账号可用上限')
    }
    const defaultContextLengthKey = item.defaultContextLengthKey === undefined
      ? contextLengthOptions.find(option => option.tokens === nativeContextWindow)?.key
      : text(item.defaultContextLengthKey, '默认上下文档位Key', 40)
    if (!contextLengthOptions.some(option => option.key === defaultContextLengthKey)) {
      throw new InputError('默认上下文档位无效')
    }

    const modelExtraParams: NonNullable<ModelConfig['modelExtraParams']> = {}
    if (item.modelExtraParams !== undefined) {
      const params = object(item.modelExtraParams)
      if (Object.keys(params).length > 32) throw new InputError('模型参数过多')
      for (const [key, value] of Object.entries(params)) {
        if (!/^[A-Za-z0-9_]{1,80}$/.test(key)) throw new InputError('模型参数名称无效')
        if (typeof value === 'string') {
          if (value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) throw new InputError('模型参数无效')
          modelExtraParams[key] = value
        } else if (typeof value === 'number' && Number.isFinite(value)) {
          modelExtraParams[key] = value
        } else if (typeof value === 'boolean') {
          modelExtraParams[key] = value
        } else {
          throw new InputError('模型参数无效')
        }
      }
    }
    const contextLengthSource = item.contextLengthSource === 'page' || item.contextLengthSource === 'fallback'
      ? item.contextLengthSource : 'brief'
    const result: ModelConfig = {
      id,
      name: text(item.name, '模型名称', 100),
      modelItemKey,
      mode: 'work',
      source: item.source as ModelConfig['source'],
      enabled: item.enabled as boolean,
      contextWindow,
      nativeContextWindow,
      maxContextWindow,
      contextLengthOptions,
      defaultContextLengthKey,
      contextLengthSource,
      nativeMaxOutputTokens,
      maxTokens,
      outputBudgetCeiling: MAX_OUTPUT_BUDGET,
      images: item.images as boolean,
      reasoning: item.reasoning as boolean,
      tools: item.tools as boolean,
      thinking: item.thinking as ModelConfig['thinking'],
      ...(Object.keys(modelExtraParams).length ? { modelExtraParams } : {}),
    }
    if (item.source === 'remote' || item.requestMode === 'chat' || item.requestMode === 'task') result.requestMode = requestMode
    if (item.source === 'remote') result.name = result.name.replace(/^工作任务·\s*/, '')
    if (typeof item.nativeImages === 'boolean') result.nativeImages = item.nativeImages
    if (typeof item.preferredImages === 'boolean') result.preferredImages = item.preferredImages
    if (item.preferredContextWindow !== undefined) {
      result.preferredContextWindow = integer(item.preferredContextWindow, '自定义上下文长度', MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW)
    }
    if (item.preferredMaxTokens !== undefined) {
      result.preferredMaxTokens = integer(item.preferredMaxTokens, '自定义输出预算', 1, MAX_OUTPUT_BUDGET)
      result.maxTokens = result.preferredMaxTokens
    }
    if (item.alias !== undefined && item.alias !== '') {
      const alias = text(item.alias, '模型别名', 120)
      result.alias = alias
    }
    if (item.subscriptionRequired !== undefined && typeof item.subscriptionRequired !== 'boolean') {
      throw new InputError('订阅要求必须为布尔值')
    }
    if (requiresSubscription({ ...result, subscriptionRequired: item.subscriptionRequired === true })) {
      result.subscriptionRequired = true
    }
    if (typeof item.badge === 'string' && item.badge.trim()) result.badge = text(item.badge, '模型角标', 100)

    if (Array.isArray(item.reasoningLevels)) {
      if (item.reasoningLevels.length > 20) throw new InputError('推理档位过多')
      result.reasoningLevels = Array.from(item.reasoningLevels, raw => {
        const level = object(raw)
        return {
          id: text(level.id, '推理档位ID', 20),
          name: text(level.name, '推理档位名称', 40),
          level: integer(level.level, '推理档位', 0, 100),
        }
      })
    }
    if (item.defaultReasoningEffort !== undefined) {
      const effort = text(item.defaultReasoningEffort, '默认推理强度', 20)
      if (!result.reasoningLevels?.some(level => level.id === effort)) {
        throw new InputError('默认推理强度必须使用该模型目录提供的档位')
      }
      result.defaultReasoningEffort = effort
    }
    if (item.thinkingLevels !== undefined) {
      if (!Array.isArray(item.thinkingLevels) || item.thinkingLevels.length > HOST_THINKING_LEVELS.length) {
        throw new InputError('思考档位无效')
      }
      const levels = Array.from(item.thinkingLevels, level => text(level, '思考档位', 20))
      if (new Set(levels).size !== levels.length
        || levels.some(level => !HOST_THINKING_LEVELS.includes(level as typeof HOST_THINKING_LEVELS[number]))) {
        throw new InputError('思考档位无效')
      }
      const native = nativeThinkingLevelsForModel(result)
      // A brief model refresh can omit the reasoning menu. Keep a previously
      // validated preference for the next full discovery, while the state
      // projection hides it until native capabilities are known again.
      if (native.length && levels.some(level => !native.includes(level))) {
        throw new InputError('思考档位必须使用该模型目录提供的档位')
      }
      if (levels.length) result.thinkingLevels = levels
    }
    if (item.defaultThinkingLevel !== undefined) {
      const level = text(item.defaultThinkingLevel, '默认思考档位', 20)
      const available = result.thinkingLevels ?? nativeThinkingLevelsForModel(result)
      if (available.length && !available.includes(level)) {
        throw new InputError('默认思考档位必须使用该模型提供的档位')
      }
      result.defaultThinkingLevel = level
    }
    return result
  })
}
