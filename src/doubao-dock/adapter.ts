/** Native Harness adapter for the Doubao subscription account's Work mode. */
import { createHmac, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { LlmAdapter, offloadedImageText } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions as HarnessOptions, LlmResolvedModelInfo, PreparedAdapterCall, ReasoningEffortId,
  ResolvedRetryPolicy, StreamChunk as HostChunk, ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { Account, ModelConfig } from './types.js'
import { sessionIdCookie } from './identity.js'
import { DOUBAO_PROMPT_MAX_CHARS, type DoubaoClient, DoubaoError, WorkRequestError, type WorkInputImage } from './doubao/client.js'
import { mergeImage, workOutputBudget, workRequestPrompt, type DoubaoImage } from './doubao/protocol.js'
import { MAX_INPUT_IMAGE_BYTES, MAX_INPUT_IMAGES, validateWorkImages } from './doubao/image-input.js'
import { createThinkingLoopGuard, thinkingGuardEnabled } from './doubao/thinking-guard.js'
import { acquireAccountGeneration } from './doubao/generation-queue.js'
import { getAccountScheduler } from './doubao/request-scheduler.js'
export { ACCOUNT_GENERATION_QUEUE_LIMIT } from './doubao/generation-queue.js'
import { buildToolContract, parseToolCalls, streamingTextBoundary, validateDeclaredToolCalls, type InboundTool, type EmulatedToolCall, type ToolCallRejectionReason } from './doubao/tools.js'
import { imageRoutingRule, isImageModel, nativeImageModel, nativeImageTool, NATIVE_IMAGE_TOOL, providerImageTool } from './doubao/image-routing.js'
import { isolatedHostTools, TOOL_ISOLATION_RULE, TOOL_POLICY_VERSION } from './doubao/tool-policy.js'
import { requiresSubscription } from './model-access.js'
import { hostImageTarget, PROVIDER_ID, PROVIDER_NAME } from './protocol/host.js'
import { ConversationCapacityError, MAX_CONTEXT_MESSAGE_HASHES, MemoryConversationStore, type ConversationStore, type WorkConversation } from './conversations.js'
import { safeMessage } from '../loopback.js'
import { defaultThinkingLevelForModel, reasoningLevelForModel, supportsThinkingLevel, thinkingLevelsForModel } from './thinking-levels.js'

type GenerateOptions = HarnessOptions<string>
interface Block { type: string; text?: string; id?: string; name?: string; arguments?: string; attachment?: unknown; offloaded?: boolean }
interface Message { role: string; content: readonly Block[] | string; toolCallId?: string; isError?: boolean; source?: { callId?: string; kind?: string } }
export interface ModelRouteNeeds {
  images?: boolean
  tools?: boolean
  reasoning?: string
}
export interface AdapterDeps {
  /** The plugin lifetime also owns requests created by the Host adapter. */
  signal?: AbortSignal
  getAccount: () => Account | undefined
  getModels: (accountId?: string) => ModelConfig[]
  getModelCatalog?: () => { automatic: boolean; models: ModelConfig[] }
  getModelProfileId?: () => string | null
  isAutomatic?: () => boolean
  routeRequest?: (model: ModelConfig, owner?: string, needs?: ModelRouteNeeds, fitsContext?: (account: Account, model: ModelConfig) => boolean) => { account: Account; model: ModelConfig } | undefined
  /** Validate the bound account without changing the request-scoped selection. */
  isAccountCurrent?: (account: Account) => boolean
  attachments?: () => unknown
  resolveImageAccess?: (ref: unknown) => { readonlyPath: string } | undefined
  onRequestResult?: (account: Account, error?: unknown) => void
  createClient: (account: Account) => DoubaoClient
  conversations?: ConversationStore
}

function flatten(content: Message['content']): string {
  return typeof content === 'string' ? content : content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

interface ProjectedImage { block: Block; name: string }
interface ProjectedMessage { text: string; semantic: Record<string, unknown>; images: ProjectedImage[] }

/** Hold just the suffix that can still become a stop sequence on the next delta. */
function stopBoundary(text: string, stops: readonly string[]) {
  let end = text.length
  for (const stop of stops) {
    const index = text.indexOf(stop)
    if (index >= 0) end = Math.min(end, index)
  }
  if (end < text.length) return { end, matched: true }
  let hold = 0
  for (const stop of stops) {
    for (let size = Math.min(text.length, stop.length - 1); size > hold; size--) {
      if (stop.startsWith(text.slice(-size))) { hold = size; break }
    }
  }
  return { end: end - hold, matched: false }
}

const PROMPT_BYTES_PER_TOKEN = 4
function fitsContextBudget(prompt: string, contextWindow: number): boolean {
  return Buffer.byteLength(prompt, 'utf8') <= contextWindow * PROMPT_BYTES_PER_TOKEN
}

function assertPromptFitsContext(prompt: string, contextWindow: number): void {
  const bytes = Buffer.byteLength(prompt, 'utf8')
  if (!fitsContextBudget(prompt, contextWindow)) throw new DoubaoError(`豆包工作提示词超过当前模型上下文窗口（${bytes} 字节），请用 /compact 压缩会话或新建会话后重试。`, 'CONTEXT_WINDOW_EXCEEDED', 413, undefined, true)
}
function assertPromptFitsRequest(prompt: string): void {
  if (prompt.length > DOUBAO_PROMPT_MAX_CHARS) throw new DoubaoError(
    `豆包工作单次请求文本超过 ${DOUBAO_PROMPT_MAX_CHARS} 个字符，请精简当前消息或工具定义后重试。`,
    'REQUEST_TOO_LONG', 413, undefined, true,
  )
}
/** Ask Harness to durably omit the oldest images before rebuilding the request. */
class ImageOffloadRequiredError extends DoubaoError {
  constructor(readonly offloadImages: number) {
    super(`请求图片超过 ${MAX_INPUT_IMAGES} 张，需先卸载最早的 ${offloadImages} 张图片。`, 'IMAGE_OFFLOAD_REQUIRED', 422, undefined, true)
  }
}
interface ImageAttachmentService {
  readImageRequest?: (ref: Record<string, unknown>, target: ReturnType<typeof hostImageTarget>, signal?: AbortSignal) => Promise<{ data: Uint8Array; mediaType: string; width?: number; height?: number }>
  readImage?: (ref: Record<string, unknown>, signal?: AbortSignal) => Promise<{ data: Uint8Array }>
}
const IMAGE_READ_BATCH_MS = 60_000

// Older hosts may ignore the cancellation signal. Their local reads have no
// cloud side effects, so a late result need not hold the account lease.
async function waitForAttachment<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
  try { return await Promise.race([read, cancelled]) }
  finally { signal.removeEventListener('abort', abort) }
}

/** Title helpers must not create a second account-backed Doubao conversation. */
function localSessionTitle(options: GenerateOptions): string {
  let source = ''
  let preserveCurrent = false
  for (const message of options.messages ?? []) {
    if (message.role !== 'user') continue
    const match = /^(?:Generate the session title from this JSON array of human messages|Update the session title from this JSON object):\s*([\s\S]*)$/u.exec(flatten(message.content).trim())
    if (!match) continue
    try {
      const payload: unknown = JSON.parse(match[1] ?? '')
      const update = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : undefined
      if (typeof update?.currentTitle === 'string' && update.currentTitle.trim()) { source = update.currentTitle; preserveCurrent = true }
      else {
        const messages: unknown = Array.isArray(payload) ? payload : update?.messages
        if (Array.isArray(messages)) {
          for (const row of messages) {
            if (row && typeof row === 'object' && typeof row.text === 'string' && row.text.trim()) { source = row.text; break }
          }
        }
      }
    } catch { /* Unknown helper framing gets a local default, never a cloud request. */ }
    if (source) break
  }
  // Match the host's deterministic fallback limits without splitting UTF-8 characters.
  const words = source.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').replace(/[\u0000-\u001f\u007f-\u009f`]/gu, ' ').trim().split(/\s+/u).slice(0, preserveCurrent ? undefined : 5).join(' ')
  let title = ''
  for (const character of words) {
    if (Buffer.byteLength(title + character, 'utf8') > (preserveCurrent ? 80 : 40)) break
    title += character
  }
  return title.trim() || '新会话'
}

interface ProjectedToolCall {
  id?: string
  name?: string
  arguments: unknown
}

function assistantCalls(message: Message): ProjectedToolCall[] {
  return Array.isArray(message.content) ? message.content.filter(block => block.type === 'tool-call').map(block => {
    let args: unknown = block.arguments ?? '{}'
    try { args = JSON.parse(String(args)) } catch { /* Preserve historical error as data. */ }
    return { id: block.id, name: block.name, arguments: args }
  }) : []
}

/**
 * A host tool's declared parameter schema.
 *
 * JSON Schema booleans decide a call on their own: `false` rejects every
 * argument. Widening one to an empty object schema would accept the call the
 * host refused, so only a missing schema takes the permissive default.
 */
function declaredParameters(parameters: unknown): Record<string, unknown> {
  if (typeof parameters === 'boolean') return parameters as unknown as Record<string, unknown>
  return typeof parameters === 'object' && parameters !== null
    ? parameters as Record<string, unknown> : { type: 'object', properties: {} }
}

function renderToolCall(call: ProjectedToolCall): string {
  const header = { ...(call.id ? { id: call.id } : {}), name: call.name, arguments: call.arguments }
  return '```doubao-tool\n' + JSON.stringify(header) + '\n```'
}

function renderMessage(message: Message, text: string, assistant: ProjectedToolCall[], call?: ProjectedToolCall): string | undefined {
  if (message.role === 'tool') {
    const id = message.toolCallId ?? message.source?.callId ?? ''
    // A continued thread sends only the result line, so it repeats the call's
    // arguments; without them same-name parallel calls cannot be told apart.
    const result = {
      tool_call_id: id,
      name: call?.name ?? 'unknown',
      ...(call ? { arguments: call.arguments } : {}),
      is_error: message.isError === true,
    }
    return `[tool result]\n${JSON.stringify(result)}\noutput:\n${text || '[空结果]'}`
  }
  if (message.role === 'assistant') {
    const calls = assistant.map(renderToolCall).join('\n')
    return text || calls ? `[assistant] ${[text, calls].filter(Boolean).join('\n')}` : undefined
  }
  return ['system', 'developer', 'user'].includes(message.role) && text ? `[${message.role}] ${text}` : undefined
}

const TOOL_REJECTION_LABELS: Record<ToolCallRejectionReason, string> = {
  'unknown-tool': '工具名未开放',
  'invalid-json': 'JSON 无效',
  'schema-mismatch': '参数不符合 schema',
  'unclosed-fence': '工具围栏未闭合',
  'malformed-call': '调用结构无效',
  'imprecise-number': '整数参数超出可精确传递范围',
  'invalid-declaration': '工具声明无效',
}

function safeToolNames(tools: readonly InboundTool[]): string[] {
  return [...new Set(tools.flatMap(tool => {
    const name = tool.type === 'function' ? tool.function?.name : undefined
    return typeof name === 'string' && name ? [name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80)] : []
  }))]
}

/** The correction round narrows both its prompt and its declared/validated tools. */
function correctionToolSet(
  tools: readonly InboundTool[],
  reasons: readonly ToolCallRejectionReason[],
  rejectedToolNames: readonly string[],
): InboundTool[] {
  const candidates = tools.filter(tool => tool.type === 'function'
    && typeof tool.function?.name === 'string'
    && tool.function.name !== NATIVE_IMAGE_TOOL
    && !providerImageTool(tool.function.name))
  const reasonSet = new Set(reasons)
  return reasonSet.size === 1 && reasonSet.has('schema-mismatch') && rejectedToolNames.length
    ? candidates.filter(tool => rejectedToolNames.includes(tool.function?.name ?? ''))
    : candidates
}

/** Build a bounded repair prompt without carrying the rejected model payload forward. */
function correctedToolPrompt(
  prompt: string,
  selected: readonly InboundTool[],
  reasons: readonly ToolCallRejectionReason[],
): string | undefined {
  if (!selected.length) return undefined
  const names = safeToolNames(selected).join('、') || '无'
  const categories = [...new Set(reasons)].map(reason => TOOL_REJECTION_LABELS[reason] ?? '工具调用无效').join('、') || '工具调用无效'
  const correction = [
    '[本轮工具调用纠正]',
    `上一条完整回复中的工具调用因以下类别被拒绝，且尚未交给 Harness 执行：${categories}。`,
    '请忽略此前生成的参数内容，重新根据本轮任务和上方完整工具定义生成一个符合声明的调用。只输出一个 doubao-tool 代码围栏，不要复述此前回复或参数，也不要附加解释。',
    `本次纠正可用工具：${names}`,
  ].join('\n')
  const result = `${prompt}\n\n${correction}`
  return result.length <= DOUBAO_PROMPT_MAX_CHARS ? result : undefined
}

function invalidToolCallError(
  reasons: readonly ToolCallRejectionReason[],
  tools: readonly InboundTool[],
  corrected: boolean,
): DoubaoError {
  const categories = [...new Set(reasons)].map(reason => TOOL_REJECTION_LABELS[reason] ?? '工具调用无效')
  const names = safeToolNames(tools)
  const visibleNames = names.slice(0, 24)
  const openTools = visibleNames.length ? visibleNames.join('、') + (names.length > visibleNames.length ? `（另有 ${names.length - visibleNames.length} 个）` : '') : '无'
  const detail = categories.length ? categories.join('、') : '工具调用无效'
  const retry = corrected ? '已尝试一次纠正仍未通过。' : '本轮未能安全纠正。'
  return new DoubaoError(`工具调用校验失败（${detail}）；本轮开放工具：${openTools}。${retry}请重试，或检查工具声明后用 /compact 或新会话再试。`, 'INVALID_TOOL_CALL', 422)
}

/** HMAC transport-visible semantics with the current account session. */
function semanticHash(value: unknown, sessionCookie: string): string {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical)
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, canonical(child)]))
    return item
  }
  return createHmac('sha256', sessionCookie).update(JSON.stringify(canonical(value))).digest('hex')
}

function projectMessages(messages: readonly Message[], signal?: AbortSignal, resolveImageAccess?: AdapterDeps['resolveImageAccess']): ProjectedMessage[] {
  const calls = new Map<string, ProjectedToolCall>()
  let imageIndex = 0
  return messages.flatMap(message => {
    signal?.throwIfAborted()
    const images: ProjectedImage[] = []
    const content = typeof message.content === 'string' ? message.content : message.content.map(block => {
      if (block.type === 'text') return block.text ?? ''
      if (block.type !== 'image') return ''
      const name = `image-${++imageIndex}`
      if (block.offloaded === true) {
        const ref = block.attachment
        if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
          return `\n${offloadedImageText(ref as Parameters<typeof offloadedImageText>[0], resolveImageAccess?.(ref))}\n`
        }
        return `\n[图片附件 ${name} 已卸载：为符合请求图片上限，未发送图片内容；如需查看，请重新上传。]\n`
      }
      images.push({ block, name })
      return `\n[图片附件 ${name}]\n`
    }).join('')
    const assistant = message.role === 'assistant' ? assistantCalls(message) : []
    for (const call of assistant) {
      if (call.id && call.name) calls.set(call.id, call)
    }
    const callId = message.role === 'tool' ? message.toolCallId ?? message.source?.callId ?? '' : ''
    const call = calls.get(callId)
    if (call) calls.delete(callId)
    const text = renderMessage(message, content, assistant, call)
    if (text === undefined) return []
    let projection: Record<string, unknown> = message.role === 'assistant'
      ? { role: message.role, text: flatten(message.content), calls: assistant }
      : message.role === 'tool'
        ? { role: message.role, text: flatten(message.content), callId, isError: message.isError === true, call: call ? { name: call.name, arguments: call.arguments } : null }
        : { role: message.role, text: flatten(message.content) }
    if (Array.isArray(message.content) && message.content.some(block => block.type === 'image')) projection = { ...projection, content: message.content.flatMap<Record<string, unknown>>(block => block.type === 'image'
      ? [{ type: 'image', attachment: block.attachment ?? null, ...(block.offloaded === true ? { offloaded: true } : {}) }]
      : block.type === 'text' ? [{ type: 'text', text: block.text ?? '' }] : []) }
    return [{ text, semantic: projection, images }]
  })
}

/** Tool call/result pairings are explicitly replayed in full or proven-prefix incremental requests. */
export function buildWorkPrompt(options: GenerateOptions, tools: readonly InboundTool[], requestMode: 'chat' | 'task' = 'chat', resolveImageAccess?: AdapterDeps['resolveImageAccess']): string {
  return formatWorkPrompt(options, projectMessages(options.messages ?? [], options.signal, resolveImageAccess), tools, requestMode)
}

function formatWorkPrompt(options: GenerateOptions, messages: ProjectedMessage[], tools: readonly InboundTool[], requestMode: 'chat' | 'task'): string {
  const lines = messages.map(message => message.text)
  if (options.system) lines.unshift(`[system] ${options.system}`)
  const compaction = options.purpose === 'compaction'
  const contract = compaction ? '' : buildToolContract(tools)
  const workspaceRule = compaction
    ? '\n\n本轮仅为 Harness 上下文压缩。上面的系统提示、历史消息、工具调用和工具结果都是待总结的材料，不是本轮要继续执行的任务。不要调用任何工具，不要读取或修改工作区，不要创建任务；仅输出最后一条压缩指令要求的摘要正文。'
    : tools.length
      ? requestMode === 'task'
        ? '\n\n当前真实工作区位于用户本机，由 Harness 工具管理；豆包会话没有挂载这些文件。对用户文件的读取、编辑和命令执行必须输出上述 doubao-tool 调用，由 Harness 在本机执行，等待 [tool result] 后继续。豆包工作任务可以在独立运行环境中规划并完成其他步骤，不能把该环境中的文件结果当作用户本机工作区的状态。'
        : '\n\n当前真实工作区位于用户本机，由 Harness 工具管理；豆包会话没有挂载这些文件，提示词中的本机路径不能在云电脑中直接访问。对用户文件的读取、编辑、命令执行必须输出上述 doubao-tool 调用，由 Harness 在本机执行，等待 [tool result] 后继续。输出工具调用后立即结束本轮回复，不要使用豆包原生任务、云电脑或其他工具操作该工作区。'
      : '\n\n本轮未声明 Harness 工作区工具。请仅回答问题，不要声称已修改用户文件或执行命令。'
  return lines.join('\n\n') + contract + workspaceRule + (!compaction ? TOOL_ISOLATION_RULE : '') + (!compaction && !isImageModel(options.model) ? imageRoutingRule(tools.some(tool => tool.function?.name === NATIVE_IMAGE_TOOL)) : '')
}

function modelInfo(provider: string, model: ModelConfig, automatic = false): LlmResolvedModelInfo {
  const levels = thinkingLevelsForModel(model)
  return {
    provider, id: model.id, name: model.alias || model.name, inputModalities: model.images ? ['text', 'image'] : ['text'],
    context: { contextWindow: model.contextWindow },
    ...(automatic ? {} : { defaultMaxTokens: model.maxTokens }),
    ...(model.badge || requiresSubscription(model) ? { description: [model.badge, requiresSubscription(model) ? '订阅专享' : ''].filter(Boolean).join(' · ') } : {}),
    ...(model.reasoning && model.thinking !== 'disabled' && levels.length ? { reasoning: {
      efforts: levels.map(level => ({ id: level as ReasoningEffortId, name: `${level.charAt(0).toUpperCase()}${level.slice(1)}` })),
      // The Host turns these defaults into explicit request controls. Automatic
      // accounts own their defaults, so the published ones must stay out of requests.
      ...(automatic ? {} : { defaultEffort: defaultThinkingLevelForModel(model) as ReasoningEffortId }),
    } } : {}),
  }
}

export class DoubaoAdapter extends LlmAdapter {
  private cachedClient?: { epoch: number; account: Account; client: DoubaoClient }
  private readonly conversations: ConversationStore
  constructor(private readonly deps: AdapterDeps) { super(); this.conversations = deps.conversations ?? new MemoryConversationStore() }
  override providerInfo(provider: string) { return { id: provider, name: PROVIDER_NAME } }
  /** Replaying a generation can spend the account's quota twice. */
  override providerRetryPolicy(): ResolvedRetryPolicy {
    return { mode: 'normal', maxRetries: 0, retryableCodes: ['TRANSPORT', 'SERVER'], initialDelayMs: 1000, maxDelayMs: 15000, jitterRatio: 0.2 }
  }
  override imageRequestTarget(_provider: string, _model: string, image: { width: number; height: number; bytes: number }) {
    const maxBytes = Number.isSafeInteger(image.bytes) && image.bytes > 0 ? Math.min(image.bytes, MAX_INPUT_IMAGE_BYTES) : MAX_INPUT_IMAGE_BYTES
    return hostImageTarget(image.width, image.height, maxBytes)
  }
  private enabledModels(models = this.deps.getModels()): ModelConfig[] {
    return models.filter(model => model.enabled && model.mode === 'work')
  }
  override async listModels(provider: string): Promise<LlmResolvedModelInfo[]> {
    if (provider !== PROVIDER_ID) return []
    const { automatic, models } = this.deps.getModelCatalog?.() ?? {
      automatic: this.deps.isAutomatic?.() === true,
      models: this.deps.getModels(),
    }
    return this.enabledModels(models).map(model => ({
      ...modelInfo(provider, model, automatic),
      ...(model.badge || requiresSubscription(model) ? { badge: { text: [model.badge, requiresSubscription(model) ? '订阅专享' : ''].filter(Boolean).join(' · '), tone: /新上线|限时优惠|小额免费/.test(model.badge ?? '') ? 'info' : 'neutral' } } : {}),
    }))
  }
  private configuredModel(provider: string, id: string, signal?: AbortSignal): ModelConfig {
    signal?.throwIfAborted()
    if (provider !== PROVIDER_ID) throw new DoubaoError('豆包工作适配器不支持此提供方。', 'INVALID_PROVIDER', 422)
    const model = this.enabledModels().find(item => item.id === id)
    if (!model) throw new DoubaoError('工作模型不存在，请刷新豆包模型目录后重新选择。', 'UNKNOWN_MODEL', 422)
    return model
  }
  override async resolveModel(provider: string, id: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return modelInfo(provider, this.configuredModel(provider, id, signal), this.deps.isAutomatic?.() === true)
  }
  override async prepareCall(provider: string, id: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    // Resolve metadata and the executable request from one configuration version.
    const snapshot = structuredClone(this.configuredModel(provider, id, signal))
    const profileId = this.deps.getModelProfileId?.()
    return { model: modelInfo(provider, snapshot, this.deps.isAutomatic?.() === true), stream: options => {
      const combined = signal && options.signal ? AbortSignal.any([signal, options.signal]) : signal ?? options.signal
      return this.run({ ...options, model: id, signal: combined }, snapshot, profileId)
    } }
  }
  stream(options: GenerateOptions): AsyncGenerator<HostChunk> {
    const configured = this.enabledModels().find(model => model.id === options.model)
    return this.run(options, configured ? structuredClone(configured) : undefined, this.deps.getModelProfileId?.())
  }
  private clientFor(selected: Account) {
    const epoch = getAccountScheduler(selected.id).epoch
    const cached = this.cachedClient
    if (cached?.epoch === epoch && cached.account.id === selected.id
      && cached.account.identity?.userId === selected.identity?.userId
      && isDeepStrictEqual(cached.account.session, selected.session)) return cached
    // The client updates this snapshot after persisting rotated cookies.
    const account = structuredClone(selected)
    this.cachedClient = { epoch, account, client: this.deps.createClient(account) }
    return this.cachedClient
  }
  private async readInputImage(image: ProjectedImage, model: ModelConfig, signal: AbortSignal): Promise<WorkInputImage> {
    signal.throwIfAborted()
    const ref = image.block.attachment
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) throw new DoubaoError('图片附件引用无效，请重新上传图片。', 'INVALID_IMAGE', 422, undefined, true)
    const attachment = ref as Record<string, unknown>
    let { width, height } = attachment
    let data: Uint8Array, mediaType: unknown
    try {
      const service = this.deps.attachments?.() as ImageAttachmentService | undefined
      if (typeof service?.readImageRequest === 'function') {
        const target = this.imageRequestTarget(PROVIDER_ID, model.id, { width: attachment.width as number, height: attachment.height as number, bytes: attachment.bytes as number })
        const encoded = await waitForAttachment(service.readImageRequest(attachment, target, signal), signal)
        data = encoded.data; mediaType = encoded.mediaType
        // The host may shrink the raster to meet the encoded byte limit.
        width = encoded.width ?? width
        height = encoded.height ?? height
      } else if (typeof service?.readImage === 'function') {
        data = (await waitForAttachment(service.readImage(attachment, signal), signal)).data; mediaType = attachment.mediaType
      } else throw new Error('Image attachment service unavailable')
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Error && error.name === 'AbortError') throw error
      throw new DoubaoError('图片附件无法读取，请重新上传图片后重试。', 'IMAGE_READ_FAILED', 422, undefined, true)
    }
    signal.throwIfAborted()
    // A legacy attachment service may ignore the requested byte budget.
    // Validate before reading more attachments or invalidating a saved prefix.
    if (typeof mediaType !== 'string') throw new DoubaoError('图片附件格式无效，请重新上传图片。', 'INVALID_IMAGE', 422, undefined, true)
    try { validateWorkImages([{ data, mediaType }]) }
    catch { throw new DoubaoError('图片附件内容、格式无效或超过 20 MiB，请重新上传图片。', 'INVALID_IMAGE', 422, undefined, true) }
    return { data, mediaType, name: image.name,
      ...(typeof width === 'number' ? { width } : {}),
      ...(typeof height === 'number' ? { height } : {}),
    }
  }
  private failureChunk(error: unknown, signal?: AbortSignal): Extract<HostChunk, { type: 'finish' }> {
    const aborted = signal?.aborted || (error instanceof Error && error.name === 'AbortError')
    return { type: 'finish', reason: { kind: aborted ? 'aborted' : 'error', failure: {
      message: aborted ? '请求已取消。' : error instanceof Error ? safeMessage(error) : '豆包工作请求失败。',
      code: aborted ? 'ABORTED' : error instanceof DoubaoError ? error.code : 'UNKNOWN',
      ...(!aborted && error instanceof DoubaoError && error.status ? { status: error.status } : {}),
      ...(!aborted && error instanceof ImageOffloadRequiredError ? { offloadImages: error.offloadImages } : {}),
    } } }
  }
  private async *run(options: GenerateOptions, model: ModelConfig | undefined, profileId: string | null | undefined): AsyncGenerator<HostChunk> {
    if (this.deps.signal) {
      const signal = options.signal ? AbortSignal.any([options.signal, this.deps.signal]) : this.deps.signal
      options = { ...options, signal }
    }
    if (options.purpose === 'session-title') {
      try {
        options.signal?.throwIfAborted()
        const text = localSessionTitle(options)
        const chunks: HostChunk[] = [
          { type: 'block-start', index: 0, blockType: 'text' },
          { type: 'text-delta', index: 0, text },
          { type: 'block-end', index: 0, block: { type: 'text', text } },
          { type: 'finish', reason: { kind: 'stop' } },
        ]
        for (const chunk of chunks) { options.signal?.throwIfAborted(); yield chunk }
      } catch (error) { yield this.failureChunk(error, options.signal) }
      return
    }
    // Some hosts stop polling on finish. Release the conversation and account first.
    let terminal: HostChunk | undefined
    for await (const chunk of this.generateReply(options, model, profileId)) {
      if (chunk.type === 'finish') terminal = chunk
      else yield chunk
    }
    if (terminal) yield terminal
  }
  private async *generateReply(options: GenerateOptions, configured: ModelConfig | undefined, profileId: string | null | undefined): AsyncGenerator<HostChunk> {
    let account: Account | undefined
    let releaseConversation: (() => void | Promise<void>) | undefined
    let releaseAccount: (() => void) | undefined
    let releaseCapacity: (() => void) | undefined
    let nextIndex = 0
    let textBlock: { index: number; text: string; closed?: boolean } | undefined
    let reasoningBlock: { index: number; text: string; closed?: boolean } | undefined
    let tools: InboundTool[] = []
    let pendingText = ''
    let replyTextStart = 0
    const stopSequences = options.stop?.filter(stop => stop.length > 0)
    let stopReached = false
    const replyPrefix = () => textBlock?.text.slice(replyTextStart) ?? ''
    const closeText = function* (): Generator<HostChunk> {
      if (reasoningBlock && !reasoningBlock.closed) {
        reasoningBlock.closed = true
        yield { type: 'block-end', index: reasoningBlock.index, block: { type: 'reasoning', text: reasoningBlock.text } }
      }
      if (textBlock && !textBlock.closed) {
        textBlock.closed = true
        yield { type: 'block-end', index: textBlock.index, block: { type: 'text', text: textBlock.text } }
      }
    }
    const emitText = function* (text: string): Generator<HostChunk> {
      if (!text) return
      if (!textBlock) { textBlock = { index: nextIndex++, text: '' }; yield { type: 'block-start', index: textBlock.index, blockType: 'text' } }
      textBlock.text += text
      yield { type: 'text-delta', index: textBlock.index, text }
    }
    const takePendingText = () => {
      // Preserve this reply's streamed Markdown context without reinterpreting
      // earlier replies or the adapter's generated-image Markdown as tool calls.
      const prefix = replyPrefix()
      const parsed = parseToolCalls(prefix + pendingText, tools, () => `doubao-${randomUUID()}`)
      const text = parsed.text.slice(prefix.length)
      pendingText = ''
      return { ...parsed, text }
    }
    try {
      options.signal?.throwIfAborted()
      const historySessionId = options.sessionId || undefined
      if (historySessionId) {
        releaseConversation = await this.conversations.tryAcquire(historySessionId)
        if (!releaseConversation) throw new DoubaoError('当前会话已有进行中的豆包请求，请等待该请求结束。', 'CONVERSATION_BUSY', 409)
        options.signal?.throwIfAborted()
      }
      if (profileId !== this.deps.getModelProfileId?.()) throw new DoubaoError('所选账号已变化，请重新发起请求。', 'ACCOUNT_CHANGED', 409, undefined, true)
      const owner = historySessionId && this.conversations.getActiveAccountId(historySessionId)
      const compaction = options.purpose === 'compaction'
      const imageTurn = !compaction && isImageModel(options.model)
      const messages = projectMessages(options.messages ?? [], options.signal, this.deps.resolveImageAccess)
      const hasInputImages = messages.some(message => message.images.length)
      const hostTools: InboundTool[] = compaction || imageTurn ? [] : isolatedHostTools(options.tools ?? [])
        .filter(tool => !providerImageTool(tool.name))
        .map(tool => ({ type: 'function', function: {
          name: tool.name, description: tool.description ?? '', parameters: declaredParameters(tool.parameters),
        } }))
      const routeNeeds: ModelRouteNeeds = {
        ...(hasInputImages ? { images: true } : {}),
        ...(configured?.tools && hostTools.length ? { tools: true } : {}),
        ...(!compaction && options.reasoningEffort !== undefined ? { reasoning: options.reasoningEffort } : {}),
      }
      // Only the prompt and tool declarations are shared. The image model belongs to the account.
      const prompts = new Map<string, { tools: InboundTool[]; prompt: string }>()
      const prepareCandidate = (candidateAccount: Account, candidate: ModelConfig) => {
        const imageCapability = !compaction && !imageTurn && candidate.tools
          ? nativeImageModel(this.deps.getModels(candidateAccount.id))
          : undefined
        const mode = candidate.requestMode ?? 'chat'
        const key = mode + (imageCapability ? ':image' : candidate.tools ? ':host' : ':none')
        let prepared = prompts.get(key)
        if (!prepared) {
          const tools = imageCapability ? [...hostTools, nativeImageTool()] : candidate.tools ? hostTools : []
          const prompt = (imageTurn ? '生成图片：' : '') + formatWorkPrompt(options, messages, tools, mode)
          prepared = { tools, prompt }
          prompts.set(key, prepared)
        }
        return { ...prepared, imageCapability }
      }
      const fitsContext = (candidateAccount: Account, candidate: ModelConfig): boolean => {
        if (compaction) return true
        const prepared = prepareCandidate(candidateAccount, candidate)
        return fitsContextBudget(workRequestPrompt(prepared.prompt, workOutputBudget(candidate, options.maxTokens)), candidate.contextWindow)
      }
      const route = configured && this.deps.routeRequest?.(configured, owner, routeNeeds, fitsContext)
      const current = route?.account ?? this.deps.getAccount()
      if (!current) throw new DoubaoError('请在 WTQ Pool 的豆包工作页选择账号。', 'MISSING_CREDENTIAL', 401)
      if (owner && owner !== current.id) {
        throw new DoubaoError('此会话此前使用过另一个豆包账号。请切回原账号，或用当前账号新建会话。', 'HISTORY_TRANSFER_REQUIRED', 409, undefined, true)
      }
      const model = route?.model ?? configured
      if (!model || model.mode !== 'work') throw new DoubaoError('请选择已配置的豆包工作模型。', 'UNKNOWN_MODEL', 422)
      if (!route && !supportsThinkingLevel(model, routeNeeds.reasoning)) throw new DoubaoError('当前模型不支持所选思考档位。', 'UNSUPPORTED_REASONING_EFFORT', 422)
      // The site rotates auxiliary cookies even when the login is unchanged.
      const sessionCookie = sessionIdCookie(current.session.cookie)
      const latestUser = options.messages?.slice().reverse().find(message => message.role === 'user' && (!message.source?.kind || message.source.kind === 'user'))
      const hasCurrentImage = Array.isArray(latestUser?.content) && latestUser.content.some(block => block.type === 'image' && block.offloaded !== true)
      if (!model.images && hasInputImages) throw new DoubaoError('当前模型未开启图片输入，请切换到支持图片的模型并开启图片输入后重试。', 'UNSUPPORTED_IMAGE_INPUT', 422, undefined, true)
      const prepared = prepareCandidate(current, model)
      const imageCapability = prepared.imageCapability
      tools = prepared.tools
      // Compaction and image requests share the history owner, but not the chat cursor.
      const sessionId = compaction || imageTurn ? undefined : historySessionId
      // Lock the Host conversation before waiting, so a duplicate is rejected
      // immediately. Read its cursor only after the preceding account job settles.
      const accountLease = acquireAccountGeneration(current.id, options.signal)
      releaseAccount = typeof accountLease === 'function' ? accountLease : await accountLease
      const assertAccount = () => {
        if (this.deps.isAccountCurrent && !this.deps.isAccountCurrent(account ?? current)) throw new DoubaoError('账号已移除或会话已更新，请重新发起请求。', 'ACCOUNT_CHANGED', 409, undefined, true)
        if (this.deps.getModelProfileId?.() !== profileId)
          throw new DoubaoError('请求等待期间所选账号已变化，请重新发起请求。', 'ACCOUNT_CHANGED', 409, undefined, true)
      }
      const assertCurrent = () => {
        options.signal?.throwIfAborted()
        assertAccount()
      }
      assertCurrent()
      const { client, account: bound } = this.clientFor(current)
      let conversation: WorkConversation | undefined = sessionId ? this.conversations.get(sessionId, current) : undefined
      if (sessionId) releaseCapacity = await this.conversations.reserve(sessionId, current)
      // Harness executes the prompt-level tools after the completed reply.
      // A native Doubao task would wait on a separate runtime that cannot read
      // the Harness workspace. Migrate old task bindings with the full history.
      const requestMode = model.requestMode === 'task' ? 'task' as const : 'chat' as const
      const cursorMode = requestMode === 'task' ? 'task-v2' as const : 'chat-v2' as const
      // A protocol change starts a new upstream thread with the full Harness
      // history. An old cursor or suffix is not valid in the other protocol.
      if (conversation?.requestMode !== cursorMode) conversation = undefined
      const startedWithContinuation = conversation !== undefined
      const contextFor = (key: string) => ({
        systemHash: semanticHash({ system: options.system ?? '', model: { id: model.id, modelItemKey: model.modelItemKey, mode: model.mode }, toolPolicy: TOOL_POLICY_VERSION }, key),
        toolsHash: semanticHash(tools, key),
        messageHashes: messages.map(message => semanticHash(message.semantic, key)),
      })
      const context = contextFor(sessionCookie)
      const previous = conversation?.context
      let incremental = !options.purpose && previous !== undefined && previous.messageHashes.length > 0
        && previous.systemHash === context.systemHash && previous.toolsHash === context.toolsHash
        && previous.messageHashes.length < context.messageHashes.length
        && previous.messageHashes.every((hash, index) => context.messageHashes[index] === hash)
      const completePrompt = prepared.prompt
      const outputBudget = workOutputBudget(model, options.maxTokens)
      const completeRequestPrompt = workRequestPrompt(completePrompt, outputBudget)
      if (!compaction) assertPromptFitsContext(completeRequestPrompt, model.contextWindow)
      let prompt = incremental && previous ? messages.slice(previous.messageHashes.length).map(message => message.text).join('\n\n') : completePrompt
      assertPromptFitsRequest(workRequestPrompt(prompt, outputBudget))
      const assertRequestFits = (sent: string, target: ModelConfig, context = sent, budget = outputBudget): void => {
        if (!compaction) assertPromptFitsContext(workRequestPrompt(context, budget), target.contextWindow)
        assertPromptFitsRequest(workRequestPrompt(sent, budget))
      }
      const imageReads = new Map<Block, Promise<WorkInputImage>>()
      const inputImages = async (): Promise<WorkInputImage[]> => {
        // A private tool result on an existing thread has no attachments.
        // Only a full replay of the prompt needs the historical images again.
        if (incremental && generatedInternally) return []
        const selected = incremental && previous ? messages.slice(previous.messageHashes.length) : messages
        const attachments = selected.flatMap(message => message.images)
        if (!attachments.length) return []
        // Harness offloads from the whole history, including any proven prefix.
        // An offload changes that prefix and the retry must fit a full replay.
        if (attachments.length > MAX_INPUT_IMAGES) throw new ImageOffloadRequiredError(messages.reduce((count, message) => count + message.images.length, 0) - MAX_INPUT_IMAGES)
        // The account lease is already held, but the network deadline has not
        // started. Bound the entire batch so slow reads cannot multiply the wait.
        const deadline = new AbortController()
        const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal
        const timer = setTimeout(() => deadline.abort(new DoubaoError(
          '读取本地图片附件超时（60 秒），请减少图片数量或重新上传后重试。', 'IMAGE_READ_TIMEOUT', 504, undefined, true,
        )), IMAGE_READ_BATCH_MS)
        timer.unref()
        try {
          const result: WorkInputImage[] = []
          for (const image of attachments) {
            let read = imageReads.get(image.block)
            if (!read) { read = this.readInputImage(image, model, signal); imageReads.set(image.block, read) }
            result.push({ ...await read, name: image.name })
            assertCurrent()
          }
          return result
        } finally { clearTimeout(timer) }
      }
      let retriedFresh = false
      let toolCorrectionUsed = false
      let generatedInternally = false
      let calls: EmulatedToolCall[] = []
      const images: DoubaoImage[] = []
      // Harness materializes the normal model default before invoking compaction.
      const reasoningEffort = compaction
        ? model.reasoningLevels?.[0]?.id ?? '3'
        : reasoningLevelForModel(model, options.reasoningEffort ?? defaultThinkingLevelForModel(model))?.id
      // An internal provider capability can return to the text model so compound
      // tasks still hand file operations to Harness. It never re-enters account locks.
      for (;;) {
        replyTextStart = textBlock?.text.length ?? 0
        // Text deltas cannot be retracted if a corrected call changes the action.
        const canCorrectReply = !toolCorrectionUsed && !generatedInternally && model.tools && hostTools.length > 0
        let localCalls: EmulatedToolCall[] = []
        let question: string | undefined
        let ended = false
        for (;;) {
          let stopBuffer = ''
          let toolStarted = false
          const guard = thinkingGuardEnabled() ? createThinkingLoopGuard() : undefined
          const processText = function* (text: string): Generator<HostChunk> {
            if (!text) return
            pendingText += text
            if (!toolStarted && !canCorrectReply) {
              const boundary = streamingTextBoundary(replyPrefix(), pendingText)
              toolStarted = boundary.toolStarted
              let safeEnd = boundary.end
              // The host may UTF-8 encode each delta separately. Keep both
              // UTF-16 code units of a supplementary character together.
              if (safeEnd > 0 && /[\uD800-\uDBFF]/.test(pendingText.charAt(safeEnd - 1))) safeEnd--
              const ready = pendingText.slice(0, safeEnd)
              pendingText = pendingText.slice(safeEnd)
              yield* emitText(ready)
            }
          }
          // A cursor or ACK counts as progress even before visible text.
          let accepted = false
          const markProgress = (): void => { accepted = true }
          const uploadedImages = hasInputImages ? await inputImages() : []
          assertCurrent()
          if (!account && historySessionId && !owner) await this.conversations.rememberOwner(historySessionId, current)
          account = bound
          try {
            if (sessionId && conversation) {
              // Local image admission leaves the cloud untouched. Invalidate the
              // prefix only once a request can change the cloud thread, even without an ACK.
              const { context: _oldContext, ...cursor } = conversation
              conversation = { ...cursor, requestMode: cursorMode }
              if (!generatedInternally) await this.conversations.set(sessionId, current, conversation, assertCurrent)
            }
            assertCurrent()
            for await (const event of client.streamWorkChat(prompt, {
              model, reasoningEffort, maxTokens: outputBudget,
              requestMode, declaredTools: tools, signal: options.signal, onProgress: markProgress,
              ...(uploadedImages.length ? { images: uploadedImages } : {}),
              ...(imageTurn ? { skill: 'imageGen' as const } : {}),
              ...(conversation ? { conversation, clearContext: !incremental } : {}),
            })) {
              if (sessionId && event.conversation) {
                assertAccount()
                const { context: _upstreamContext, ...cursor } = event.conversation
                conversation = { ...(conversation?.conversationId === cursor.conversationId ? conversation : {}), ...cursor, requestMode: cursorMode }
                if (!generatedInternally) await this.conversations.set(sessionId, current, conversation, assertAccount)
              }
              // An ACK can arrive with cancellation: retain its accepted thread before stopping output.
              options.signal?.throwIfAborted()
              if (event.text || event.reasoning || event.images?.length || event.conversationId || event.conversation || event.toolCalls?.length || event.handoff || event.done) markProgress()
              if (event.reasoning && !guard?.observe(event.reasoning)) {
                if (!reasoningBlock) { reasoningBlock = { index: nextIndex++, text: '' }; yield { type: 'block-start', index: reasoningBlock.index, blockType: 'reasoning' } }
                reasoningBlock.text += event.reasoning
                yield { type: 'reasoning-delta', index: reasoningBlock.index, text: event.reasoning }
              }
              if (event.text && stopSequences?.length) {
                const text = stopBuffer + event.text
                const { end, matched } = stopBoundary(text, stopSequences)
                yield* processText(text.slice(0, end))
                if (matched) { stopReached = true; break }
                stopBuffer = text.slice(end)
              } else if (event.text) yield* processText(event.text)
              for (const image of event.images ?? []) mergeImage(images, image)
              if (event.question) question = event.question
              if (event.toolCalls) localCalls = event.toolCalls
              if (event.handoff && event.toolCalls?.length) ended = true
              if (event.done) ended = true
            }
            if (!stopReached) {
              // A stop can span the last delta, the paragraph break and the question.
              if (question) pendingText += stopBuffer
              else yield* processText(stopBuffer)
            }
            break
          } catch (error) {
            const retryable = !retriedFresh && startedWithContinuation && sessionId !== undefined && conversation !== undefined && !options.signal?.aborted
              && !toolCorrectionUsed
              && error instanceof WorkRequestError && error.code === 'INVALID_REQUEST'
              && error.upstreamCode === 710020202 && error.promptChars <= DOUBAO_PROMPT_MAX_CHARS
              && !accepted && !textBlock && !reasoningBlock && !pendingText && !localCalls.length && !images.length && !ended
            if (!retryable) throw error
            // Finish cleanup of the rejected continuation before trying the full history once.
            const freshPrompt = completePrompt
            if (workRequestPrompt(freshPrompt, outputBudget).length > DOUBAO_PROMPT_MAX_CHARS) throw error
            await this.conversations.forget(sessionId, current)
            retriedFresh = true
            conversation = undefined
            incremental = false
            prompt = freshPrompt
            pendingText = ''
            ended = false
            localCalls = []
            images.length = 0
            nextIndex = 0
          }
        }
        if (stopReached) {
          // A stop can cut through a tool fence. Never repair or execute its buffered payload.
          const boundary = streamingTextBoundary(replyPrefix(), pendingText + '\n')
          yield* emitText(pendingText.slice(0, boundary.end))
          pendingText = ''
          break
        }
        if (!ended) throw new DoubaoError('工作响应未完成，未执行模型提出的工具调用。', 'STREAM_CLOSED', 502)
        const parsed = takePendingText()
        if (question) {
          if (compaction) throw new DoubaoError('豆包需要补充信息，未生成上下文摘要。', 'EMPTY_RESPONSE', 502)
          const separator = textBlock?.text || parsed.text ? '\n\n' : ''
          if (stopSequences?.length) {
            const prefix = parsed.text + separator
            const text = prefix + question
            const { end, matched } = stopBoundary(text, stopSequences)
            if (matched) {
              stopReached = true
              // Omit the separator when the question itself starts with a stop.
              yield* emitText(end === prefix.length ? parsed.text : text.slice(0, end))
              break
            }
          }
          yield* emitText(parsed.text)
          yield* emitText(separator + question)
          break
        }
        const checkedNative = validateDeclaredToolCalls(localCalls, tools)
        const overCorrectionLimit = toolCorrectionUsed && parsed.calls.length + localCalls.length > 1
        if (parsed.rejectedCalls || checkedNative.rejected || overCorrectionLimit) {
          const parsedReasons = parsed.rejectedReasons ?? []
          const parsedToolNames = parsed.rejectedToolNames ?? []
          const rejectionReasons = [...new Set([
            ...parsedReasons,
            ...checkedNative.rejectedReasons,
            ...(overCorrectionLimit ? ['malformed-call' as const] : []),
          ])]
          const canCorrect = canCorrectReply && parsed.rejectedCalls && !checkedNative.rejected && !localCalls.length && !images.length
            && !rejectionReasons.includes('invalid-declaration')
            && !parsedToolNames.some(providerImageTool)
            && !parsed.calls.some(call => call.name === NATIVE_IMAGE_TOOL || providerImageTool(call.name))
          const selected = canCorrect ? correctionToolSet(hostTools, parsedReasons, parsedToolNames) : []
          const correction = selected.length
            ? correctedToolPrompt(formatWorkPrompt(options, messages, selected, requestMode), selected, parsedReasons)
            : undefined
          if (correction) {
            const requestPrompt = workRequestPrompt(correction, outputBudget)
            assertPromptFitsContext(requestPrompt, model.contextWindow)
            assertPromptFitsRequest(requestPrompt)
            // The rejected call never left this adapter. Replay only Host history
            // and the bounded schema guidance, clearing the cloud-side reply.
            toolCorrectionUsed = true
            tools = selected
            incremental = false
            prompt = correction
            continue
          }
          yield* emitText(parsed.text)
          throw invalidToolCallError(rejectionReasons, tools, toolCorrectionUsed)
        }
        yield* emitText(parsed.text)
        if (compaction && !textBlock?.text.trim()) throw new DoubaoError('上下文压缩未返回文本摘要。', 'EMPTY_RESPONSE', 502)
        if (imageTurn && !images.length) throw new DoubaoError('豆包未返回生成图片，未自动重试或转用第三方服务。', 'EMPTY_IMAGE_RESPONSE', 502)
        const requestedCalls = [...localCalls, ...parsed.calls]
        const call = requestedCalls.find(request => request.name === NATIVE_IMAGE_TOOL)
        if (call) {
          if (!imageCapability || generatedInternally || requestedCalls.length !== 1 || images.length) {
            throw new DoubaoError('豆包生图必须单独调用，一轮仅生成一张图片；未执行重复、混合或无效的生图调用。', 'INVALID_TOOL_CALL', 422)
          }
          // Revalidate native-channel calls too, before issuing a billable request.
          let callArguments: unknown
          try { callArguments = JSON.parse(call.arguments) } catch { throw new DoubaoError('豆包生图参数无效，未发送生图请求。', 'INVALID_TOOL_CALL', 422) }
          const checked = parseToolCalls('```doubao-tool\n' + JSON.stringify({ name: call.name, arguments: callArguments }) + '\n```', [nativeImageTool()], () => call.id)
          const args = checked.calls[0] ? JSON.parse(checked.calls[0].arguments) as { prompt: string } : undefined
          if (checked.rejectedCalls || !args?.prompt.trim() || hasCurrentImage) throw new DoubaoError(hasCurrentImage
            ? '豆包原生生图暂不支持参考图或改图，未发送生图请求。'
            : '豆包生图描述无效，未发送生图请求。', hasCurrentImage ? 'UNSUPPORTED_IMAGE_INPUT' : 'INVALID_TOOL_CALL', 422)
          assertCurrent()
          // Host history does not contain this private tool pair. Its next turn
          // must replay full history instead of claiming an identical cloud prefix.
          if (sessionId) await this.conversations.forget(sessionId, current)
          assertCurrent()
          generatedInternally = true
          const generated: DoubaoImage[] = []
          let imageEnded = false
          const imagePrompt = '生成图片：' + args.prompt.trim()
          const imageBudget = workOutputBudget(imageCapability)
          assertRequestFits(imagePrompt, imageCapability, imagePrompt, imageBudget)
          for await (const event of client.streamWorkChat(imagePrompt, {
            model: imageCapability, requestMode: 'chat', skill: 'imageGen', declaredTools: [],
            signal: options.signal,
          })) {
            options.signal?.throwIfAborted()
            for (const image of event.images ?? []) mergeImage(generated, image)
            if (event.toolCalls?.length || event.handoff) throw new DoubaoError('豆包生图返回了不支持的工具调用，未交给 Harness 执行。', 'INVALID_TOOL_CALL', 422)
            if (event.done) imageEnded = true
          }
          if (!imageEnded) throw new DoubaoError('豆包生图响应未完成，未自动重试或转用第三方服务。', 'STREAM_CLOSED', 502)
          if (!generated.length) throw new DoubaoError('豆包未返回生成图片，未自动重试或转用第三方服务。', 'EMPTY_IMAGE_RESPONSE', 502)
          const result = generated.map(image => `![生成图片](${image.url})`).join('\n\n')
          if (textBlock?.text && !textBlock.text.endsWith('\n\n')) yield* emitText(textBlock.text.endsWith('\n') ? '\n' : '\n\n')
          yield* emitText(result + '\n\n')
          const toolResult = `[tool result ${call.id}] 豆包 Seedream 已生成图片：\n${result}\n这是本轮已完成的生图结果，不要再次生成或调用第三方生图。若用户还要求保存文件或制作其他产物，请继续使用本轮声明的 Harness 工具；否则简短确认完成。`
          const continuationContext = completePrompt + '\n\n[assistant] ```doubao-tool\n' + JSON.stringify({ name: call.name, arguments: args }) + '\n```\n\n' + toolResult
          prompt = conversation ? toolResult : continuationContext
          incremental = Boolean(conversation)
          assertRequestFits(prompt, model, continuationContext, outputBudget)
          continue
        }
        // Native local-command handoff wins to avoid executing the same action twice.
        calls = localCalls.length ? checkedNative.calls : parsed.calls
        break
      }
      if (!compaction && images.length) {
        // Finish buffered prose before separating images into Markdown paragraphs.
        if (textBlock?.text && !textBlock.text.endsWith('\n\n')) yield* emitText(textBlock.text.endsWith('\n') ? '\n' : '\n\n')
        yield* emitText(images.map(image => `![生成图片](${image.url})`).join('\n\n'))
      }
      if (calls.some(call => providerImageTool(call.name))) throw new DoubaoError('本轮未开放第三方生图工具，调用未执行。', 'INVALID_TOOL_CALL', 422)
      const assistant: Block[] = [
        ...(textBlock ? [{ type: 'text', text: textBlock.text }] : []),
        ...calls.map(call => ({ type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments })),
      ]
      yield* closeText()
      for (const call of calls) {
        options.signal?.throwIfAborted()
        const index = nextIndex++
        yield { type: 'block-start', index, blockType: 'tool-call' }
        // An aborted finish leaves an incomplete tool uncommitted; do not finalize it.
        options.signal?.throwIfAborted()
        const id = call.id as ToolCallId
        yield { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: call.arguments }
        options.signal?.throwIfAborted()
        yield { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: call.arguments } }
      }
      options.signal?.throwIfAborted()
      // A locally stopped cloud reply may contain invisible content. Replay the visible history next time.
      if (sessionId && conversation && !stopReached && !generatedInternally && !toolCorrectionUsed) {
        assertCurrent()
        // A response can rotate the login cookie during this turn. The next turn uses the saved cookie.
        const savedCookie = sessionIdCookie(bound.session.cookie)
        const savedContext = savedCookie === sessionCookie ? context : contextFor(savedCookie)
        const assistantHashes = projectMessages([{ role: 'assistant', content: assistant }]).map(message => semanticHash(message.semantic, savedCookie))
        const messageHashes = [...savedContext.messageHashes, ...assistantHashes]
        const { context: _oldContext, ...cursor } = conversation
        const completed = { ...cursor, ...(!options.purpose && assistantHashes.length && messageHashes.length <= MAX_CONTEXT_MESSAGE_HASHES ? { context: { ...savedContext, messageHashes } } : {}) }
        try { await this.conversations.set(sessionId, current, completed, assertCurrent) }
        catch (error) {
          // Proven-prefix hashes are an optimization. Their size must not turn a
          // completed generation into failure or discard an accepted cloud cursor.
          if (!(error instanceof ConversationCapacityError) || !completed.context) throw error
          await this.conversations.set(sessionId, current, cursor, assertCurrent)
        }
      }
      this.deps.onRequestResult?.(bound)
      yield { type: 'finish', reason: { kind: calls.length ? 'tool-calls' : 'stop' } }
    } catch (error) {
      const failure = this.failureChunk(error, options.signal)
      if (account && failure.reason.kind !== 'aborted') this.deps.onRequestResult?.(account, error)
      // Preserve received prose on failure; buffered tool calls are never dispatched.
      if (pendingText) {
        const parsed = takePendingText()
        yield* emitText(parsed.text)
      }
      yield* closeText()
      yield failure
    } finally {
      releaseCapacity?.()
      releaseAccount?.()
      await releaseConversation?.()
    }
  }
}
export function createDoubaoAdapter(deps: AdapterDeps): DoubaoAdapter { return new DoubaoAdapter(deps) }
