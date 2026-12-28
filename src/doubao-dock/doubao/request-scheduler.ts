const TOKEN_INTERVAL_MS = 1000
const COOLDOWN_STEPS_MS = [10_000, 30_000, 120_000] as const
const MAX_WAITING_REQUESTS = 128

export class RequestCooldownError extends Error {
  readonly deadline: number
  constructor(readonly retryAfterMs: number) {
    super('该账号请求正在冷却。')
    this.name = 'RequestCooldownError'
    this.deadline = performance.now() + retryAfterMs
  }
  get remainingMs(): number {
    return Math.max(0, Math.ceil(this.deadline - performance.now()))
  }
}

export class RequestSessionChangedError extends Error {
  constructor() {
    super('账号已移除或会话已更新，请重试。')
    this.name = 'RequestSessionChangedError'
  }
}

export interface RequestSchedulerControl {
  readonly epoch: number
  /** Requests still preparing to dispatch must not outlive a cooldown. */
  readonly cooldownVersion: number
  acquire(signal: AbortSignal): Promise<void>
  assertCurrent(epoch: number): void
  assertAvailable(): void
  backoff(): RequestCooldownError
  pause(error: Error): void
  onBlocked(listener: (error: Error) => void): () => void
}

interface Waiter {
  signal: AbortSignal
  abort: () => void
  resolve: () => void
  reject: (error: Error) => void
}

/** A capacity-one bucket controls request starts without holding an SSE connection. */
class AccountRequestScheduler implements RequestSchedulerControl {
  private readonly waiting: Waiter[] = []
  private timer?: ReturnType<typeof setTimeout>
  private nextTokenAt = 0
  private cooldownUntil = 0
  private cooldownStep = 0
  private cooldownCount = 0
  private paused?: Error
  private generation = 0
  private retired = false
  private readonly blockedListeners = new Set<(error: Error) => void>()

  get epoch(): number { return this.generation }
  get cooldownVersion(): number { return this.cooldownCount }

  assertCurrent(epoch: number): void {
    if (this.retired || epoch !== this.generation) throw new RequestSessionChangedError()
  }

  onBlocked(listener: (error: Error) => void): () => void {
    this.blockedListeners.add(listener)
    return () => { this.blockedListeners.delete(listener) }
  }

  assertAvailable(): void {
    if (this.retired) throw new RequestSessionChangedError()
    const remaining = this.cooldownUntil - performance.now()
    if (remaining > 0) throw new RequestCooldownError(Math.ceil(remaining))
    if (this.paused) throw this.paused
  }

  acquire(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      try { signal.throwIfAborted(); this.assertAvailable() }
      catch (error) { reject(error); return }
      if (this.waiting.length >= MAX_WAITING_REQUESTS) { reject(new Error('账号请求队列已满。')); return }
      const waiter: Waiter = { signal, resolve, reject, abort: () => {
        const index = this.waiting.indexOf(waiter)
        if (index < 0) return
        this.waiting.splice(index, 1)
        signal.removeEventListener('abort', waiter.abort)
        reject(new DOMException('请求已取消。', 'AbortError'))
        this.drain()
      } }
      this.waiting.push(waiter)
      signal.addEventListener('abort', waiter.abort, { once: true })
      if (signal.aborted) waiter.abort(); else this.drain()
    })
  }

  backoff(): RequestCooldownError {
    this.cooldownCount++
    const delay = COOLDOWN_STEPS_MS[this.cooldownStep]!
    this.cooldownStep = Math.min(this.cooldownStep + 1, COOLDOWN_STEPS_MS.length - 1)
    const error = new RequestCooldownError(delay)
    this.cooldownUntil = error.deadline
    this.rejectWaiting(error)
    return error
  }

  pause(error: Error): void {
    this.paused = error
    // Expiring a cooldown never resumes work held before a verification error.
    let failure = error
    try { this.assertAvailable() } catch (blocked) { failure = blocked as Error }
    this.rejectWaiting(failure)
  }

  resume(): void {
    this.generation++
    this.paused = undefined
    this.rejectWaiting(new RequestSessionChangedError())
  }

  retire(): void {
    this.generation++
    this.retired = true
    this.rejectWaiting(new RequestSessionChangedError())
  }

  private rejectWaiting(error: Error): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    for (const waiter of this.waiting.splice(0)) {
      waiter.signal.removeEventListener('abort', waiter.abort)
      waiter.reject(error)
    }
    for (const listener of [...this.blockedListeners]) listener(error)
  }

  private drain(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined }
    if (!this.waiting.length) return
    try { this.assertAvailable() } catch (error) { this.rejectWaiting(error as Error); return }
    const delay = Math.ceil(this.nextTokenAt - performance.now())
    if (delay > 0) {
      this.timer = setTimeout(() => { this.timer = undefined; this.drain() }, delay)
      this.timer.unref?.()
      return
    }
    const waiter = this.waiting.shift()!
    waiter.signal.removeEventListener('abort', waiter.abort)
    if (waiter.signal.aborted) waiter.reject(new DOMException('请求已取消。', 'AbortError'))
    else { this.nextTokenAt = performance.now() + TOKEN_INTERVAL_MS; waiter.resolve() }
    this.drain()
  }
}

// Shared by settings and Host clients, keyed by stable local account identity.
const schedulers = new Map<string, AccountRequestScheduler>()

export function getAccountScheduler(accountId: string): RequestSchedulerControl {
  let scheduler = schedulers.get(accountId)
  if (!scheduler) { scheduler = new AccountRequestScheduler(); schedulers.set(accountId, scheduler) }
  return scheduler
}

/** Explicitly saving a verified login lifts verification pause, retaining throttling. */
export function resumeAccountScheduler(accountId: string): void { schedulers.get(accountId)?.resume() }

/** Removing an account also invalidates clients that were already using it. */
export function retireAccountScheduler(accountId: string): void {
  const scheduler = schedulers.get(accountId)
  if (!scheduler) return
  schedulers.delete(accountId)
  scheduler.retire()
}
