import { createHash } from 'node:crypto'

/** Shared by both host editions. */
export const LOG_PREFIX = 'wtq-pool'

/** Correlate account log entries without printing names or email addresses. */
export function accountLogTag(label: string | undefined): string {
  return 'acct-' + createHash('sha256').update(String(label ?? '')).digest('hex').slice(0, 8)
}
