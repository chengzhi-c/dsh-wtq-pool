import { createHash, createHmac, randomUUID } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { readBoundedResponse } from '../response.js'
import { DOUBAO_ORIGIN, number, record, string } from './protocol.js'

/** Image bytes resolved by Harness's attachment service, never by reading a model path. */
export interface WorkInputImage { data: Uint8Array; mediaType: string; name?: string; width?: number; height?: number }
export interface UploadedWorkImage { key: string; name: string; size: number; width?: number; height?: number }
export const MAX_INPUT_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_INPUT_IMAGES = 10
const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/avif': 'avif', 'image/heic': 'heic' }

export class ImageInputError extends Error {
  constructor(message: string, readonly code = 'IMAGE_UPLOAD_FAILED', readonly status = 502) { super(message); this.name = 'ImageInputError' }
}
export function validateWorkImages(images: readonly WorkInputImage[]): void {
  if (images.length > MAX_INPUT_IMAGES) throw new ImageInputError(`单轮最多支持 ${MAX_INPUT_IMAGES} 张图片。`, 'INVALID_IMAGE', 400)
  for (const image of images) {
    if (typeof image.mediaType !== 'string' || !Object.hasOwn(EXTENSIONS, image.mediaType.toLowerCase()) || !(image.data instanceof Uint8Array) || !image.data.byteLength || image.data.byteLength > MAX_INPUT_IMAGE_BYTES) {
      throw new ImageInputError('图片格式无效或超过 20 MiB；请使用 PNG、JPEG、WebP、GIF、BMP、AVIF 或 HEIC 图片。', 'INVALID_IMAGE', 400)
    }
  }
}
interface UploadAuth { accessKey: string; secretKey: string; sessionToken: string; serviceId: string }
const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Uint8Array, data: string): Buffer => createHmac('sha256', key).update(data).digest()
const encode = (value: string): string => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

/** The official ImageX uploader signs the /top/v1 proxy path using its short-lived STS token. */
export function signImageUpload(url: URL, method: 'GET' | 'POST', auth: UploadAuth, body = '', now = new Date()): Record<string, string> {
  const date = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const headers: Record<string, string> = { 'x-amz-date': date, 'x-amz-security-token': auth.sessionToken }
  if (body) headers['x-amz-content-sha256'] = sha256(body)
  const names = Object.keys(headers).sort()
  const query = [...url.searchParams].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${encode(key)}=${encode(value)}`).join('&')
  const canonical = [method, url.pathname, query, names.map(name => `${name}:${headers[name]}`).join('\n') + '\n', names.join(';'), sha256(body)].join('\n')
  const scope = `${date.slice(0, 8)}/cn-north-1/imagex/aws4_request`
  const key = hmac(hmac(hmac(hmac(`AWS4${auth.secretKey}`, date.slice(0, 8)), 'cn-north-1'), 'imagex'), 'aws4_request')
  const signature = createHmac('sha256', key).update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha256(canonical)}`).digest('hex')
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${auth.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
  if (body) headers['content-type'] = 'application/json'
  return headers
}

export function imageCrc32(data: Uint8Array): string {
  return crc32(data).toString(16).padStart(8, '0')
}
function uploadHost(value: unknown): string {
  const host = string(value)
  if (!host) throw new ImageInputError('豆包未返回有效的图片上传地址。')
  let url: URL
  try { url = new URL(host.includes('://') ? host : `https://${host}`) } catch { throw new ImageInputError('豆包图片上传地址无效。') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || !/(?:^|\.)(?:byteimg\.com|bytedance\.com|bytedancevod\.com|bytecdn\.cn|volces\.com|doubao\.com)$/.test(url.hostname)) throw new ImageInputError('豆包图片上传地址无效。')
  return url.origin
}
interface ImageUploadOptions {
  prepare: () => Promise<unknown>
  fetch: typeof globalThis.fetch
  signal: AbortSignal
  assertCurrent: () => void
  storageUserId?: string
}
async function uploadJson(url: URL | string, init: RequestInit, options: ImageUploadOptions): Promise<Record<string, unknown>> {
  options.signal.throwIfAborted(); options.assertCurrent()
  const response = await options.fetch(url, { ...init, redirect: 'error', signal: options.signal })
  try { options.assertCurrent() } catch (error) { void response.body?.cancel().catch(() => {}); throw error }
  if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new ImageInputError(`豆包图片上传失败（HTTP ${response.status}）。`, 'IMAGE_UPLOAD_FAILED', response.status === 429 ? 429 : response.status >= 500 ? 502 : 400) }
  let payload: Record<string, unknown> | undefined
  try { payload = record(JSON.parse(await readBoundedResponse(response, 1024 * 1024, options.signal))) } catch { options.signal.throwIfAborted(); throw new ImageInputError('豆包图片上传响应无效。') }
  options.assertCurrent()
  if (!payload || record(payload.ResponseMetadata)?.Error) throw new ImageInputError('豆包未确认图片上传成功。')
  return payload
}

function imageDimension(value: unknown): number | undefined {
  const dimension = number(value)
  return dimension !== undefined && dimension > 0 && Number.isSafeInteger(dimension) ? dimension : undefined
}

/** Upload through the same prepare → ImageX apply → binary → commit flow as Doubao. */
export async function uploadWorkImages(images: readonly WorkInputImage[], options: ImageUploadOptions): Promise<UploadedWorkImage[]> {
  validateWorkImages(images)
  if (!images.length) return []
  const prepared = record(record(await options.prepare())?.data)
  const token = record(prepared?.upload_auth_token)
  const auth = { accessKey: string(token?.access_key), secretKey: string(token?.secret_key), sessionToken: string(token?.session_token), serviceId: string(prepared?.service_id) }
  if (!auth.accessKey || !auth.secretKey || !auth.sessionToken || !auth.serviceId) throw new ImageInputError('豆包未返回有效的图片上传凭据。')
  const credentials = auth as UploadAuth
  const uploaded: UploadedWorkImage[] = []
  for (const image of images) {
    const extension = EXTENSIONS[image.mediaType.toLowerCase()]
    const name = (image.name?.split(/[\\/]/).at(-1) || `image-${uploaded.length + 1}`).replace(/[\r\n\0]/g, '').slice(0, 200)
    const filename = name.toLowerCase().endsWith(`.${extension}`) ? name : `${name}.${extension}`
    const apply = new URL(`${DOUBAO_ORIGIN}/top/v1`)
    apply.search = new URLSearchParams({ Action: 'ApplyImageUpload', Version: '2018-08-01', ServiceId: auth.serviceId, NeedFallback: 'true', FileSize: String(image.data.byteLength), FileExtension: `.${extension}`, s: randomUUID().replaceAll('-', '') }).toString()
    const applied = await uploadJson(apply, { method: 'GET', headers: signImageUpload(apply, 'GET', credentials) }, options)
    const address = record(record(applied.Result)?.UploadAddress)
    const store = record(Array.isArray(address?.StoreInfos) ? address.StoreInfos[0] : undefined)
    const key = string(store?.StoreUri), authorization = string(store?.Auth), sessionKey = string(address?.SessionKey)
    const host = uploadHost(Array.isArray(address?.UploadHosts) ? address.UploadHosts[0] : undefined)
    if (!key || !authorization || !sessionKey || !/^[\w./-]{1,2048}$/.test(key) || key.split('/').some(part => part === '.' || part === '..')) throw new ImageInputError('豆包图片上传参数无效。')
    const headers: Record<string, string> = { authorization, 'content-type': 'application/octet-stream', 'content-crc32': imageCrc32(image.data) }
    if (options.storageUserId) headers['x-storage-u'] = options.storageUserId
    const binary = await uploadJson(`${host}/upload/v1/${key}`, { method: 'POST', headers, body: Buffer.from(image.data) }, options)
    if (number(binary.code) !== 2000) throw new ImageInputError('豆包未确认图片数据上传成功。')
    const commit = new URL(`${DOUBAO_ORIGIN}/top/v1`)
    commit.search = new URLSearchParams({ Action: 'CommitImageUpload', Version: '2018-08-01', ServiceId: auth.serviceId }).toString()
    const body = JSON.stringify({ SessionKey: sessionKey, SuccessOids: [key] })
    const committed = await uploadJson(commit, { method: 'POST', headers: signImageUpload(commit, 'POST', credentials, body), body }, options)
    const result = record(committed.Result)
    const entry = record(Array.isArray(result?.Results) ? result.Results[0] : undefined)
    const plugin = record(Array.isArray(result?.PluginResult) ? result.PluginResult[0] : undefined)
    const uri = string(plugin?.ImageUri)?.trim() || string(entry?.ImageUri)?.trim() || string(entry?.Uri)?.trim()
    // Some successful replies contain only PluginResult. An explicit
    // unsuccessful or malformed status still overrides any returned URI.
    const status = entry?.UriStatus
    if (!uri || (status !== undefined && status !== 2000 && status !== '2000')) throw new ImageInputError('豆包未确认图片提交成功。')
    const width = imageDimension(plugin?.ImageWidth) ?? imageDimension(image.width)
    const height = imageDimension(plugin?.ImageHeight) ?? imageDimension(image.height)
    uploaded.push({ key: uri, name: filename, size: image.data.byteLength, ...(width ? { width } : {}), ...(height ? { height } : {}) })
  }
  return uploaded
}
