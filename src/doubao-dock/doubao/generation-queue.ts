import { DoubaoError, WorkCooldownError } from './client.js'
import { getAccountScheduler, RequestCooldownError, RequestSessionChangedError } from './request-scheduler.js'

/** Waiting generations per local account; the active generation is not included. */
export const ACCOUNT_GENERATION_QUEUE_LIMIT = 32

function generationError(error: unknown): Error {
  if (error instanceof RequestCooldownError) return new WorkCooldownError(error.remainingMs)
  if (error instanceof RequestSessionChangedError) return new DoubaoError('账号已移除或会话已更新，请重新发起请求。', 'ACCOUNT_CHANGED', 409, undefined, true)
  return error instanceof Error ? error : new Error('账号生成队列暂不可用。')
}

interface GenerationWaiter {
  signal?: AbortSignal
  abort: () => void
  unsubscribe: () => void
  resolve: (release: () => void) => void
  reject: (error: Error) => void
}
interface GenerationSlot { waiting: GenerationWaiter[] }

/** Process-local leases end only after the upstream generator finishes cleanup. */
class AccountGenerationQueue {
  private readonly slots = new Map<string, GenerationSlot>()
  acquire(accountId: string, signal?: AbortSignal): (() => void) | Promise<() => void> {
    signal?.throwIfAborted()
    const scheduler = getAccountScheduler(accountId)
    try { scheduler.assertAvailable() }
    catch (error) { throw generationError(error) }
    let slot = this.slots.get(accountId)
    if (!slot) {
      slot = { waiting: [] }
      this.slots.set(accountId, slot)
      return this.lease(accountId, slot)
    }
    if (slot.waiting.length >= ACCOUNT_GENERATION_QUEUE_LIMIT) throw new DoubaoError('当前账号等待的生成请求过多，请稍后再试。', 'ACCOUNT_QUEUE_FULL', 429)
    const queued = slot, epoch = scheduler.epoch
    let waiter: GenerationWaiter, blocked: Error | undefined
    return new Promise<() => void>((resolve, reject) => {
      const fail = (error: Error): void => {
        const index = queued.waiting.indexOf(waiter)
        if (index < 0) return
        queued.waiting.splice(index, 1)
        signal?.removeEventListener('abort', waiter.abort)
        waiter.unsubscribe()
        reject(generationError(error))
      }
      waiter = { signal, resolve, reject, unsubscribe: () => {},
        abort: () => fail(new DOMException('请求已取消。', 'AbortError')) }
      queued.waiting.push(waiter)
      signal?.addEventListener('abort', waiter.abort, { once: true })
      // Keep observing through the microtask between handing off a lease and
      // accepting it. The cooldown can already have expired when we resume.
      waiter.unsubscribe = scheduler.onBlocked(error => { blocked ??= error; fail(error) })
      if (!queued.waiting.includes(waiter)) waiter.unsubscribe()
      if (signal?.aborted) waiter.abort()
    }).then(release => {
      waiter.unsubscribe()
      try {
        scheduler.assertCurrent(epoch)
        signal?.throwIfAborted()
        if (blocked) throw blocked
        return release
      }
      catch (error) { release(); throw generationError(error) }
    })
  }

  private lease(accountId: string, slot: GenerationSlot): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      for (;;) {
        const next = slot.waiting.shift()
        if (!next) {
          if (this.slots.get(accountId) === slot) this.slots.delete(accountId)
          return
        }
        next.signal?.removeEventListener('abort', next.abort)
        if (next.signal?.aborted) {
          next.unsubscribe()
          next.reject(new DOMException('请求已取消。', 'AbortError'))
          continue
        }
        next.resolve(this.lease(accountId, slot))
        return
      }
    }
  }
}

const accountGenerations = new AccountGenerationQueue()

export function acquireAccountGeneration(accountId: string, signal?: AbortSignal): (() => void) | Promise<() => void> {
  return accountGenerations.acquire(accountId, signal)
}
