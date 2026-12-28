/**
 * Stop relaying sustained, repetitive reasoning without cancelling the upstream
 * turn: a useful answer or tool call may still follow the repeated thoughts.
 *
 * Repetition is measured by the character weight of distinct non-empty lines
 * in a bounded tail, rather than by a natural language's character vocabulary.
 * Detection follows the TRAE-channel guard in dsh-our-free-model (MIT).
 */
const WINDOW_CHARS = 3000
const MAX_DISTINCT_CHAR_RATIO = 0.35
const MIN_LINES = 40
const MIN_LOOP_CHARS = 2000

export interface ThinkingLoopGuard {
  observe(delta: string): boolean
}

/** Unset means enabled; explicit falsy spellings let callers opt out. */
export function thinkingGuardEnabled(raw: string | undefined = process.env.DOUBAO_DOCK_THINKING_GUARD): boolean {
  if (raw === undefined) return true
  return !['0', 'false', 'no', 'off'].includes(raw.trim().toLowerCase())
}

export function createThinkingLoopGuard(): ThinkingLoopGuard {
  let tail = ''
  let runChars = 0
  let trailingSpace = true
  let stopped = false

  return {
    observe(delta: string): boolean {
      if (stopped || delta === '') return stopped
      tail = (tail + delta).slice(-WINDOW_CHARS)
      const lines = tail.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
      const unique = new Set(lines)
      const totalChars = lines.reduce((sum, line) => sum + line.length, 0)
      const distinctChars = [...unique].reduce((sum, line) => sum + line.length, 0)
      const ratio = totalChars === 0 ? 1 : distinctChars / totalChars
      if (lines.length < MIN_LINES || ratio >= MAX_DISTINCT_CHAR_RATIO) {
        runChars = 0
        trailingSpace = true
        return false
      }
      // Count a separator once, even if blank lines or indentation span
      // several chunks after a short repeated passage.
      runChars += delta.replace(/\s+/g, ' ').length - (trailingSpace && /^\s/.test(delta) ? 1 : 0)
      trailingSpace = /\s$/.test(delta)
      stopped = runChars >= MIN_LOOP_CHARS
      return stopped
    },
  }
}
