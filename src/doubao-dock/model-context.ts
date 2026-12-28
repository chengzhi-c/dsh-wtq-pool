/** Defaults used when the work menu omits an explicit budget. */
export const DEFAULT_CONTEXT_WINDOW = 128_000
export const MIN_CONTEXT_WINDOW = 1
export const MAX_CONTEXT_WINDOW = 1_048_576
export const DEFAULT_OUTPUT_BUDGET = 8192
export const MAX_OUTPUT_BUDGET = 1_000_000

export function formatContextWindow(value: number): string {
  if (value < 1000) return String(value)
  const thousands = value / 1000
  if (Number(thousands.toFixed(1)) < 1000) return thousands.toFixed(1).replace(/\.0$/, '') + 'K'
  return (value / 1_000_000).toFixed(2).replace(/\.0+$|(\.\d*?[1-9])0+$/, '$1') + 'M'
}
