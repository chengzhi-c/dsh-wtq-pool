import { NATIVE_IMAGE_TOOL } from './image-routing.js'
import { canonicalJson, checkDeclaredSchema, isJsonObject } from './tool-schema.js'

/**
 * Adapted from dsh-connect-doubao (https://github.com/Wahwayhale/dsh-connect-doubao).
 * Copyright (c) 2026 Wahwayhale. MIT.
 * Doubao reads tool declarations in the prompt. Harness validates permissions
 * and executes the declared calls.
 */

/** One inbound OpenAI tool definition, as pi-ai sends it. */
export interface InboundTool {
  type?: string
  function?: {
    name?: string
    description?: string
    parameters?: Record<string, unknown>
  }
}

/** A tool call the model asked for. */
export interface EmulatedToolCall {
  id: string
  name: string
  /** JSON string, because that is the OpenAI wire shape. */
  arguments: string
}

/** The fence the model is told to use, and that we parse back. */
export const TOOL_FENCE_LANGUAGE = 'doubao-tool'
const TOOL_FENCE_MARKER = '```'

interface CodeFence { start: number; end: number; marker: string; language: string; body: string; closed: boolean }

export type ToolCallRejectionReason = 'unknown-tool' | 'invalid-json' | 'schema-mismatch' | 'unclosed-fence' | 'malformed-call' | 'imprecise-number' | 'invalid-declaration'

/** Track all Markdown fences so examples inside ordinary code stay visible. */
function toolFences(text: string): CodeFence[] {
  const fences: CodeFence[] = []
  let open: { start: number; bodyStart: number; marker: string; language: string } | undefined
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    if (!match[0]) break
    const line = match[0].replace(/[\r\n]+$/, '')
    if (open) {
      const closing = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (closing?.[1] && closing[1][0] === open.marker[0] && closing[1].length >= open.marker.length) {
        // Leave the closing line's newline outside the removed fence so prose
        // on either side keeps its original paragraph and indentation boundaries.
        fences.push({ ...open, end: match.index + line.length, body: text.slice(open.bodyStart, match.index), closed: true })
        open = undefined
      }
      continue
    }
    const opening = /^[ ]{0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line)
    if (!opening || (opening[1]?.[0] === '`' && opening[2]?.includes('`'))) continue
    open = { start: match.index, bodyStart: match.index + match[0].length, marker: opening[1]!, language: opening[2]!.trim() }
  }
  if (open) fences.push({ ...open, end: text.length, body: text.slice(open.bodyStart), closed: false })
  return fences.filter(fence => fence.marker.startsWith(TOOL_FENCE_MARKER) && fence.language === TOOL_FENCE_LANGUAGE)
}

/** Hold only a possible opening line until its language is unambiguous. */
export function streamingTextBoundary(prefix: string, pending: string): { end: number; toolStarted: boolean } {
  const lineStart = Math.max(pending.lastIndexOf('\n'), pending.lastIndexOf('\r')) + 1
  const complete = pending.slice(0, lineStart)
  if (complete.includes(TOOL_FENCE_LANGUAGE)) {
    // Consult the full Markdown context only when a candidate header arrives.
    const [tool] = toolFences(prefix + complete)
    if (tool) return { end: tool.start - prefix.length, toolStarted: true }
  }
  const tail = pending.slice(lineStart).replace(/^ {0,3}/, '')
  if (!tail) {
    const atLineStart = lineStart > 0 || !prefix || /[\r\n]$/.test(prefix)
    return { end: atLineStart ? lineStart : pending.length, toolStarted: false }
  }
  const ticks = /^`{1,}/.exec(tail)?.[0] ?? ''
  const language = tail.slice(ticks.length)
  const possible = ticks.length > 0 && (language.trim() === ''
    ? true
    : ticks.length >= TOOL_FENCE_MARKER.length && TOOL_FENCE_LANGUAGE.startsWith(language.trim()))
  const hold = possible && (lineStart > 0 || !prefix || /[\r\n]$/.test(prefix))
  return { end: hold ? lineStart : pending.length, toolStarted: false }
}

export function buildToolContract(tools: readonly InboundTool[]): string {
  const lines = tools
    .filter((tool) => tool.type === 'function' && typeof tool.function?.name === 'string' && tool.function.name !== '')
    .map((tool) => {
      const fn = tool.function!
      return JSON.stringify({ name: fn.name, description: fn.description ?? '', parameters: fn.parameters ?? { type: 'object', properties: {} } })
    })
  if (!lines.length) return ''
  return [
    '',
    '',
    '你是执行型助手，只能通过本次 DSH 请求明确列出的工具操作当前工作区。可用工具定义（每行一个 JSON）：',
    ...lines,
    '',
    '调用工具时，输出一个语言标记为 ' + TOOL_FENCE_LANGUAGE + ' 的代码围栏。',
    '围栏内放一个合法的 JSON 对象：{"name":"<工具名>","arguments":{...}}，或用 JSON 数组一次提交多个互不依赖的调用。',
    '仅调用本轮声明的工具，遵守 DSH 权限。输出调用后结束本轮回复，等待 [tool result] 后再继续。',
    '以实际工具结果为准，避免重复调用。再次编辑同一文件前请先读取最新内容。',
    '仅输出用户需要的结果，保留内部推理。',
  ].join('\n')
}

/**
 * Split a model reply into tool calls and the text the user should see.
 *
 * The fence is REMOVED from the visible text: a tool call is not prose, and
 * leaving it in would show the user JSON they never asked to read.
 *
 * Malformed or unfinished explicit tool fences are removed and rejected so the
 * caller can report an invalid call without exposing its raw JSON as prose.
 */
export function parseToolCalls(
  text: string,
  declaredTools: readonly InboundTool[],
  makeId: (index: number) => string = (i) => 'call_' + Date.now() + '_' + i,
): { calls: EmulatedToolCall[]; text: string; rejectedCalls: boolean; rejectedReasons?: ToolCallRejectionReason[]; rejectedToolNames?: string[] } {
  const calls: EmulatedToolCall[] = []
  let rejectedCalls = false
  const rejectedReasons = new Set<ToolCallRejectionReason>()
  const rejectedToolNames = new Set<string>()
  let rest = '', cursor = 0
  for (const fence of toolFences(text)) {
    rest += text.slice(cursor, fence.start)
    cursor = fence.end
    const parsed = parseCallJsonList(fence.body.trim(), declaredTools, fence.closed)
    rejectedCalls ||= parsed.rejected
    for (const reason of parsed.reasons) rejectedReasons.add(reason)
    for (const name of parsed.rejectedToolNames) rejectedToolNames.add(name)
    for (const call of parsed.calls) calls.push({ id: makeId(calls.length), ...call })
  }
  rest += text.slice(cursor)
  const rejection = rejectedReasons.has('unclosed-fence')
    ? '工具调用内容不完整，未交给 Harness 执行。'
    : rejectedReasons.has('imprecise-number')
      ? '工具调用未执行：参数中的整数超出可精确传递范围，请改用字符串传递标识符。'
      : rejectedReasons.has('invalid-declaration')
        ? '工具调用未执行：工具声明无效，无法校验参数。'
        : '工具调用未执行：调用未在本次 DSH 工具列表中，或参数不符合声明。'
  const cleanText = rejectedCalls ? [rest, rejection].filter(Boolean).join('\n\n') : rest
  return {
    calls: dedupeCalls(calls), text: cleanText, rejectedCalls,
    ...(rejectedCalls ? { rejectedReasons: [...rejectedReasons], rejectedToolNames: [...rejectedToolNames] } : {}),
  }
}

/** Native handoffs must obey the same final allow-list and schema as text calls. */
export function validateDeclaredToolCalls(calls: readonly EmulatedToolCall[], declaredTools: readonly InboundTool[]): { calls: EmulatedToolCall[]; rejected: boolean; rejectedReasons: ToolCallRejectionReason[]; rejectedToolNames: string[] } {
  const accepted: EmulatedToolCall[] = []
  const rejectedReasons = new Set<ToolCallRejectionReason>()
  const rejectedToolNames = new Set<string>()
  for (const call of calls) {
    if (!isJsonObject(call)) { rejectedReasons.add('malformed-call'); continue }
    const parsed = parseCallJsonList(call, declaredTools)
    if (parsed.rejected || parsed.calls.length !== 1) {
      for (const reason of parsed.reasons) rejectedReasons.add(reason)
      for (const name of parsed.rejectedToolNames) rejectedToolNames.add(name)
      continue
    }
    accepted.push({ ...parsed.calls[0]!, id: call.id })
  }
  return rejectedReasons.size
    ? { calls: [], rejected: true, rejectedReasons: [...rejectedReasons], rejectedToolNames: [...rejectedToolNames] }
    : { calls: dedupeCalls(accepted), rejected: false, rejectedReasons: [], rejectedToolNames: [] }
}

// JSON.parse accepts exponents that overflow to Infinity. Reject them before
// serialization can silently substitute null for a nested numeric argument.
function serializeArguments(args: Record<string, unknown>): string {
  return JSON.stringify(args, (_key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError('Non-finite tool argument')
    return value
  })
}

// JSON.parse silently rounds integers outside ±(2^53 - 1), so two distinct
// identifiers can arrive as one value. Inspect number tokens before parsing.
const JSON_NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
function unsafeIntegerLiteral(json: string): string | undefined {
  for (let index = 0; index < json.length;) {
    const char = json[index]
    if (char === '"') {
      index++
      while (index < json.length) {
        if (json[index] === '\\') { index += 2; continue }
        if (json[index] === '"') { index++; break }
        index++
      }
      continue
    }
    if (char === '-' || (char !== undefined && char >= '0' && char <= '9')) {
      JSON_NUMBER.lastIndex = index
      const match = JSON_NUMBER.exec(json)
      if (match) {
        const value = Number(match[0])
        if (Number.isInteger(value) && !Number.isSafeInteger(value)) return match[0]
        index += match[0].length
        continue
      }
    }
    index++
  }
  return undefined
}

/** Match the declared name before checking arguments so malformed calls
 * retain their identity for the adapter's correction decision. */
function parseCallJsonList(
  raw: string | EmulatedToolCall,
  declaredTools: readonly InboundTool[],
  closed = true,
): { calls: Array<{ name: string; arguments: string }>; rejected: boolean; reasons: ToolCallRejectionReason[]; rejectedToolNames: string[] } {
  let value: unknown
  if (typeof raw === 'string' && unsafeIntegerLiteral(raw)) {
    return { calls: [], rejected: true, reasons: ['imprecise-number'], rejectedToolNames: [] }
  }
  try { value = typeof raw === 'string' ? JSON.parse(raw) : raw }
  catch { return { calls: [], rejected: true, reasons: [closed ? 'invalid-json' : 'unclosed-fence'], rejectedToolNames: [] } }
  const items = Array.isArray(value) ? value : [value]
  const calls: Array<{ name: string; arguments: string }> = []
  const reasons = new Set<ToolCallRejectionReason>()
  const rejectedToolNames = new Set<string>()
  if (!closed) reasons.add('unclosed-fence')
  else if (!items.length) reasons.add('malformed-call')
  for (const item of items) {
    if (!isJsonObject(item)) { reasons.add('malformed-call'); continue }
    const record = typeof raw === 'string' && isJsonObject(item.function) ? item.function : item
    const name = typeof raw === 'string' ? record.name ?? record.tool ?? record.function : record.name
    if (typeof name !== 'string' || !name) { reasons.add('malformed-call'); continue }
    const declared = declaredTools.find(tool => tool.type === 'function' && tool.function?.name === name)
    if (!declared) { reasons.add('unknown-tool'); continue }
    // Keep only declared names, never untrusted names or argument values.
    const reject = (reason: ToolCallRejectionReason) => { reasons.add(reason); rejectedToolNames.add(name) }
    if (!closed) { reject('unclosed-fence'); continue }

    // Missing text arguments default to an empty object. Explicit null
    // cannot fall through to an alias; native calls use a JSON string.
    const field = ['arguments', 'params', 'input'].find(key => Object.hasOwn(record, key))
    let args: unknown = typeof raw !== 'string' ? raw.arguments : field ? record[field] : {}
    if (typeof raw !== 'string' && typeof args !== 'string') { reject('malformed-call'); continue }
    if (typeof args === 'string') {
      if (unsafeIntegerLiteral(args)) { reject('imprecise-number'); continue }
      try { args = JSON.parse(args) } catch { reject('invalid-json'); continue }
    }
    if (!isJsonObject(args)) { reject('malformed-call'); continue }
    let serialized: string
    try { serialized = serializeArguments(args) } catch { reject('invalid-json'); continue }
    const checked = checkDeclaredSchema(declared.function?.parameters, args)
    if (checked.declarationError !== undefined) { reject('invalid-declaration'); continue }
    if (!checked.valid) { reject('schema-mismatch'); continue }
    calls.push({ name, arguments: serialized })
  }
  return { calls, rejected: reasons.size > 0, reasons: [...reasons], rejectedToolNames: [...rejectedToolNames] }
}

export function taskRelativePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.includes('\0') || value.includes(':')) return
  const path = value.replaceAll('\\', '/')
  const parts = path.split('/')
  if (path.startsWith('/') || parts.includes('..')) return
  return parts.filter(part => part !== '' && part !== '.').join('/') || undefined
}

export function isTaskMetadataPath(path: string): boolean {
  return path.split('/', 1)[0]?.toLowerCase() === '.sessions'
}

/**
 * Convert a conservative subset of task-local filesystem operations into
 * functions declared by this DSH request. This helper never accesses disk.
 */
export function taskWorkspaceOperationsToDshCalls(input: unknown, declaredTools: readonly InboundTool[]): { calls: EmulatedToolCall[]; reason?: string } {
  if (!isJsonObject(input) || !Array.isArray(input.operations) || input.operations.length === 0) return { calls: [], reason: '任务操作格式无效或为空。' }
  if (input.operations.length > 64) return { calls: [], reason: '单次任务操作数量超过桥接上限。' }
  const operations = input.operations.filter(isJsonObject)
  if (operations.length !== input.operations.length) return { calls: [], reason: '任务操作包含无效项目。' }
  const normalizePath = (value: unknown): string | undefined => {
    if (typeof value !== 'string' || value.length > 1024) return
    const path = taskRelativePath(value)
    if (path && !isTaskMetadataPath(path)) return path
  }
  const q = String.fromCharCode(39)
  const bs = String.fromCharCode(92)
  const shellQuote = (value: string): string => q + value.split(q).join(q + bs + q + q) + q
  const allowed = (names: readonly string[]): InboundTool[] => declaredTools.filter((tool) => tool.type === 'function' && names.includes(tool.function?.name ?? ''))
  const validate = (tool: InboundTool, args: Record<string, unknown>): EmulatedToolCall | undefined => {
    const name = tool.function?.name
    if (!name) return undefined
    const fence = String.fromCharCode(96).repeat(3) + TOOL_FENCE_LANGUAGE + String.fromCharCode(10) + JSON.stringify({ name, arguments: args }) + String.fromCharCode(10) + String.fromCharCode(96).repeat(3)
    return parseToolCalls(fence, declaredTools).calls[0]
  }
  const types = operations.map((operation) => operation.type)
  if (types.every((type) => type === 'ensure_dir' || type === 'ensure_file')) {
    const commands: string[] = []
    const symlinkGuards: string[] = []
    for (const operation of operations) {
      const path = normalizePath(operation.path)
      if (!path) return { calls: [], reason: '目录/文件路径不是相对工作区路径。' }
      // `mkdir -p` and `touch` follow symlinked ancestors.  Check every
      // existing prefix before running any mutation in the workspace.
      const parts = path.split('/')
      for (let index = 1; index <= parts.length; index += 1) {
        symlinkGuards.push('[ ! -L ' + shellQuote(parts.slice(0, index).join('/')) + ' ]')
      }
      if (operation.type === 'ensure_dir') commands.push('mkdir -p -- ' + shellQuote(path))
      else {
        const slashAt = path.lastIndexOf('/')
        const parent = slashAt < 0 ? '' : path.slice(0, slashAt)
        if (parent) commands.push('mkdir -p -- ' + shellQuote(parent))
        commands.push('touch -- ' + shellQuote(path))
      }
    }
    const command = [...new Set(symlinkGuards), ...commands].join(' && ')
    if (command.length > 16_000) return { calls: [], reason: '目录/文件初始化超过桥接上限。' }
    for (const tool of allowed(['bash'])) {
      const props = isJsonObject(tool.function?.parameters?.properties) ? tool.function.parameters.properties : {}
      const key = Object.hasOwn(props, 'command') ? 'command' : Object.hasOwn(props, 'cmd') ? 'cmd' : 'command'
      const args: Record<string, unknown> = { [key]: command }
      if (Object.hasOwn(props, 'description')) args.description = '在当前 DSH 工作区创建任务所需目录或空文件'
      const call = validate(tool, args)
      if (call) return { calls: [call] }
    }
    return { calls: [], reason: '当前 DSH 请求没有声明 Bash 工作区工具。' }
  }
  if (operations.length === 1 && (types[0] === 'read_file' || types[0] === 'read')) {
    const operation = operations[0]!
    const path = normalizePath(operation.path)
    if (!path) return { calls: [], reason: '读取文件路径不是相对工作区路径。' }
    for (const tool of allowed(['read_file', 'read'])) {
      const props = isJsonObject(tool.function?.parameters?.properties) ? tool.function.parameters.properties : {}
      const key = Object.hasOwn(props, 'file_path') ? 'file_path' : 'path'
      const call = validate(tool, { [key]: path })
      if (call) return { calls: [call] }
    }
    return { calls: [], reason: '当前 DSH 请求没有声明兼容的文件读取工具。' }
  }
  if (operations.length === 1 && (types[0] === 'write_file' || types[0] === 'write')) {
    const operation = operations[0]!
    const path = normalizePath(operation.path)
    if (!path || typeof operation.content !== 'string') return { calls: [], reason: '写文件路径或内容格式无效。' }
    if (operation.mode !== undefined && operation.mode !== 'replace') return { calls: [], reason: '当前桥接只支持 replace 写入模式。' }
    for (const tool of allowed(['write_file', 'write'])) {
      const props = isJsonObject(tool.function?.parameters?.properties) ? tool.function.parameters.properties : {}
      const key = Object.hasOwn(props, 'file_path') ? 'file_path' : 'path'
      const args: Record<string, unknown> = { [key]: path, content: operation.content }
      if (Object.hasOwn(props, 'mode') && operation.mode !== undefined) args.mode = operation.mode
      if (Object.hasOwn(props, 'revision') && operation.revision !== undefined) args.revision = operation.revision
      const call = validate(tool, args)
      if (call) return { calls: [call] }
    }
    return { calls: [], reason: '当前 DSH 请求没有声明兼容的写文件工具。' }
  }
  // Task turns also append to their own bookkeeping files (trajectory, memory).
  // An append is a write when the tool has no append mode, so only route it to a
  // tool that declares one — never silently truncate the file it appends to.
  if (operations.length === 1 && types[0] === 'append_file') {
    const operation = operations[0]!
    const path = normalizePath(operation.path)
    if (!path || typeof operation.content !== 'string') return { calls: [], reason: '追加文件路径或内容格式无效。' }
    for (const tool of allowed(['edit_file', 'write_file', 'write'])) {
      const props = isJsonObject(tool.function?.parameters?.properties) ? tool.function.parameters.properties : {}
      if (!Object.hasOwn(props, 'append') && !Object.hasOwn(props, 'mode')) continue
      const key = Object.hasOwn(props, 'file_path') ? 'file_path' : 'path'
      const args: Record<string, unknown> = { [key]: path, content: operation.content }
      if (Object.hasOwn(props, 'append')) args.append = true
      else if (Object.hasOwn(props, 'mode')) args.mode = 'append'
      const call = validate(tool, args)
      if (call) return { calls: [call] }
    }
    return { calls: [], reason: '当前 DSH 请求没有声明支持追加语义的写文件工具。' }
  }
  return { calls: [], reason: '这组工作任务操作不属于已支持的安全映射。' }
}

export function dedupeCalls(calls: readonly EmulatedToolCall[]): EmulatedToolCall[] {
  if (calls.length < 2) return [...calls]
  const seen = new Set<string>()
  const out: EmulatedToolCall[] = []
  for (const call of calls) {
    // Compare object members irrespective of order, but keep the first call's
    // wire representation and preserve the order of array arguments.
    let args = call.arguments
    try { args = canonicalJson(JSON.parse(args)) } catch { /* Fall back to exact comparison. */ }
    const key = `${call.name}\u0000${args}`
    // The image router must see and reject repeated billable requests.
    if (seen.has(key) && call.name !== NATIVE_IMAGE_TOOL) continue
    seen.add(key)
    out.push(call)
  }
  return out
}
