import type { ServerResponse } from 'node:http'
import { pumpToResponse, relayStreamOf } from './loopback'
import { LOG_PREFIX } from './log'

export interface GatewayLogger {
  warn?(...args: unknown[]): void
}

export interface DirectoryCacheOptions<Credential, Model, Read> {
  label: string
  ttlMs: number
  failureBackoffMs: number
  timeoutMs: number
  signal: AbortSignal
  credentials(): Promise<readonly Credential[]>
  credentialId(credential: Credential): string
  fetch(credential: Credential, signal: AbortSignal): Promise<Read>
  merge(current: readonly Model[], read: Read): readonly Model[]
}

export interface DirectoryCache<Model> {
  get(force?: boolean): Promise<readonly Model[]>
  current(): readonly Model[]
  errorText(): string
}

export function createDirectoryCache<Credential, Model, Read>(
  options: DirectoryCacheOptions<Credential, Model, Read>,
): DirectoryCache<Model> {
  let cachedModels: readonly Model[] = []
  let catalogAt = 0
  let catalogFailedAt = 0
  let catalogErrorText = ''
  let catalogInFlight: { promise: Promise<readonly Model[]>; force: boolean } | undefined

  async function get(force = false): Promise<readonly Model[]> {
    const fresh = Date.now() - catalogAt < options.ttlMs
    if (!force && fresh && cachedModels.length > 0) return cachedModels
    if (catalogInFlight !== undefined) {
      if (!force || catalogInFlight.force) return catalogInFlight.promise
      await catalogInFlight.promise.catch(() => {})
      return get(true)
    }
    if (!force && catalogFailedAt > 0 && Date.now() - catalogFailedAt < options.failureBackoffMs) {
      if (cachedModels.length > 0) return cachedModels
      throw new Error(`${options.label} model directory read failed recently, backing off: ${catalogErrorText}`)
    }

    const promise = (async () => {
      try {
        let current: readonly Credential[] | undefined = await options.credentials()
        if (current.length === 0) throw new Error(`no ${options.label} sign-in found on this machine`)
        // Keep the original order and scope, but refresh eligibility after each failed read.
        const ids = new Set(current.map(options.credentialId))
        let lastError: unknown
        for (const id of ids) {
          current ??= await options.credentials()
          options.signal.throwIfAborted()
          const credential = current.find(candidate => options.credentialId(candidate) === id)
          if (credential === undefined) continue
          try {
            const read = await options.fetch(
              credential,
              AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]),
            )
            options.signal.throwIfAborted()
            cachedModels = options.merge(cachedModels, read)
            catalogAt = Date.now()
            catalogFailedAt = 0
            return cachedModels
          } catch (error: unknown) {
            options.signal.throwIfAborted()
            lastError = error
            current = undefined
          }
        }
        throw lastError ?? new Error(`no ${options.label} sign-in could read the model directory`)
      } catch (error: unknown) {
        catalogFailedAt = Date.now()
        catalogErrorText = error instanceof Error ? error.message : String(error)
        throw error
      }
    })()
    const entry = { promise, force }
    catalogInFlight = entry
    return promise.finally(() => {
      if (catalogInFlight === entry) catalogInFlight = undefined
    })
  }

  return {
    get,
    current: () => cachedModels,
    errorText: () => catalogErrorText,
  }
}

export function forwardGatewayResponse(
  relayed: Response,
  res: ServerResponse,
  watcher: AbortController,
  label: string,
  logger?: GatewayLogger,
): boolean {
  if (watcher.signal.aborted) {
    void relayStreamOf(relayed).cancel().catch(() => {})
    return false
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
  void pumpToResponse(relayStreamOf(relayed), res).catch((error: unknown) => {
    const aborted = watcher.signal.aborted || (error instanceof Error && error.name === 'AbortError')
    if (!aborted) logger?.warn?.(`${LOG_PREFIX}: ${label} relay stream failed mid-flight`, error instanceof Error ? error.name : 'unknown error')
    if (res.writable) res.end()
  })
  return true
}
