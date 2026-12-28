/** Read a bounded UTF-8 response without waiting for an uncooperative body to cancel. */
export async function readBoundedResponse(response: Response, maxBytes: number, signal?: AbortSignal): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid response byte limit.')
  if (signal?.aborted) {
    void response.body?.cancel().catch(() => {})
    signal.throwIfAborted()
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  let complete = false
  // Cancelling closes pending reads immediately, even if the underlying
  // source never settles its cancellation promise.
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      // A synchronous pull can deliver a chunk and abort in the same turn.
      signal?.throwIfAborted()
      if (done) { complete = true; break }
      size += value.byteLength
      if (size > maxBytes) throw new Error('Response body exceeds the byte limit.')
      // Consume each view before the source can reuse its backing buffer.
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    signal?.removeEventListener('abort', cancel)
    if (!complete && !signal?.aborted) cancel()
    reader.releaseLock()
  }
}
