import type { WorkConversation } from '../conversations.js'
import { record } from './protocol.js'

const identifier = (value: unknown): string | undefined => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(value) ? value : undefined

/** Transport cursors only: never persist echoed messages or account credentials. */
export function conversationMetadata(current: WorkConversation | undefined, payload: unknown, continuation = false): WorkConversation | undefined {
  const value = record(payload)
  if (!value) return current
  const mode = current?.requestMode ? { requestMode: current.requestMode } : {}
  let next = current ? {
    conversationId: current.conversationId,
    ...mode,
    ...(current.sectionId !== undefined ? { sectionId: current.sectionId } : {}),
    ...(current.messageIndex !== undefined ? { messageIndex: current.messageIndex } : {}),
    ...(current.localConversationId !== undefined ? { localConversationId: current.localConversationId } : {}),
  } : undefined
  for (const row of [record(value.ack_client_meta), record(value.message), record(value.meta)]) {
    if (!row) continue
    const id = identifier(row.conversation_id)
    // A continuation can advance the main conversation but cannot select another one.
    if (continuation && (!id || id !== current?.conversationId)) continue
    if (id && id !== '0' && id !== next?.conversationId) next = { conversationId: id, ...mode }
    if (!next || (id && id !== next.conversationId)) continue
    const index = typeof row.index_in_conv === 'string' && /^\d+$/u.test(row.index_in_conv) ? Number(row.index_in_conv) : row.index_in_conv
    const validIndex = typeof index === 'number' && Number.isSafeInteger(index) && index >= 0
    // A late frame cannot combine an old section with a newer message cursor.
    if (validIndex && next.messageIndex !== undefined && index < next.messageIndex) continue
    const sectionId = identifier(row.section_id), localConversationId = identifier(row.local_conversation_id)
    if (sectionId !== undefined) next.sectionId = sectionId
    if (localConversationId !== undefined) next.localConversationId = localConversationId
    if (validIndex) next.messageIndex = index
  }
  return next
}
