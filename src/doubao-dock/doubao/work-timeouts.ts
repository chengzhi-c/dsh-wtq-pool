export interface WorkTimeouts {
  firstResponseSeconds: number
  idleSeconds: number
  totalMinutes: number
}

export const DEFAULT_WORK_TIMEOUTS: Readonly<WorkTimeouts> = Object.freeze({
  firstResponseSeconds: 180,
  idleSeconds: 180,
  totalMinutes: 30,
})

export function isWorkTimeouts(value: unknown): value is WorkTimeouts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== 3 || !keys.every(key => Object.hasOwn(DEFAULT_WORK_TIMEOUTS, key))) return false
  const { firstResponseSeconds, idleSeconds, totalMinutes } = value as WorkTimeouts
  const within = (n: number, max: number): boolean => Number.isInteger(n) && n >= 1 && n <= max
  return within(firstResponseSeconds, 3600) && within(idleSeconds, 3600) && within(totalMinutes, 240)
    && Math.max(firstResponseSeconds, idleSeconds) <= totalMinutes * 60
}

export type WorkDeadline = 'first-response' | 'idle' | 'total'

/** The absolute deadline belongs to the request lifecycle and is never refreshed. */
export function watchWorkResponse(limits: WorkTimeouts, expire: (kind: WorkDeadline) => void) {
  let timer: NodeJS.Timeout | undefined
  let deadline = 0
  let remainingMs: number | undefined
  // Upload, admission and identity checks happen before the model sees the
  // request. The absolute deadline still bounds that preparation.
  function start(idle = false): void {
    if (timer) return
    const delay = remainingMs ?? (idle ? limits.idleSeconds : limits.firstResponseSeconds) * 1000
    deadline = performance.now() + delay
    timer = setTimeout(() => expire(idle ? 'idle' : 'first-response'), delay)
    timer.unref()
  }
  function stop(): void {
    clearTimeout(timer)
    timer = undefined
    remainingMs = undefined
  }
  function pause(newOutput: boolean): void {
    // Only new model content earns a full idle window. Delivering ACKs or
    // cursors must preserve the time already spent waiting for the model.
    if (!timer) return
    stop()
    if (!newOutput) remainingMs = Math.max(0, deadline - performance.now())
  }
  return { start, pause, stop }
}
