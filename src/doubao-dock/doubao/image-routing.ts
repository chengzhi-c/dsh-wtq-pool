import type { ModelConfig } from '../types.js'
import { doubaoModelId } from '../model-access.js'
import type { InboundTool } from './tools.js'

/** Private provider capability: consumed by the adapter, never sent to the Host executor. */
export const NATIVE_IMAGE_TOOL = 'doubao_generate_image'
export const NATIVE_IMAGE_PROMPT_LIMIT = 8_000
export const IMAGE_TASK_ID = 'image-gen'
export const IMAGE_CHAT_ID = doubaoModelId(IMAGE_TASK_ID, 'chat')

export function isImageModel(id: string): boolean {
  return id === IMAGE_TASK_ID || id === IMAGE_CHAT_ID
}

// Match the confirmed WorkBuddy entry point only; image readers and file tools
// must remain available. Reserve our own name so a Host tool cannot impersonate it.
export function providerImageTool(name: string): boolean {
  return name === 'workbuddy_draw_image' || name === NATIVE_IMAGE_TOOL
}

export function nativeImageTool(): InboundTool {
  return { type: 'function', function: {
    name: NATIVE_IMAGE_TOOL,
    description: '使用当前豆包账号的 Seedream 原生文生图，一次生成一张图片。用户需要生成图片时使用此工具；不支持参考图、改图或本机文件操作。生成后可继续调用 Harness 工具保存文件。',
    parameters: { type: 'object', properties: {
      prompt: { type: 'string', minLength: 1, maxLength: NATIVE_IMAGE_PROMPT_LIMIT, description: '完整图片描述，包含风格、人物、场景和构图；只生成一张' },
    }, required: ['prompt'], additionalProperties: false },
  } }
}

/** Never inherit the text model's subscription carrier or reasoning settings. */
export function nativeImageModel(models: readonly ModelConfig[]): ModelConfig | undefined {
  const enabled = (id: string) => models.find(model => model.id === id && model.enabled && model.mode === 'work')
  const configured = enabled(IMAGE_TASK_ID) ?? enabled(IMAGE_CHAT_ID)
  return configured ? { ...structuredClone(configured), tools: false, images: false, reasoning: false, thinking: 'disabled' } : undefined
}

export function imageRoutingRule(available: boolean): string {
  return '\n\n本轮豆包生图路由：WorkBuddy 生图工具不可用，不要调用它，也不要通过命令、脚本或其他工具绕过此限制。'
    + (available
      ? `用户需要生成图片时，使用 ${NATIVE_IMAGE_TOOL}，由适配器调用同一豆包账号的 Seedream；不得把参考图或改图请求降级成文生图。一次只请求一张图片，收到生图结果后再继续保存文件等操作。`
      : '当前未启用豆包原生生图入口。若用户要求生成图片，请直接说明当前模型不支持图片生成，不要转用第三方生图服务。')
}
