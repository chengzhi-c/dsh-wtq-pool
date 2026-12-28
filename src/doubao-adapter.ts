import { createDoubaoAdapter } from './doubao-dock/adapter.js'
import type { ConversationStore } from './doubao-dock/conversations.js'
import { doubaoWork } from './doubao-work.js'

export function createDoubaoWorkAdapter(
  attachments: () => unknown,
  conversations: ConversationStore,
  signal?: AbortSignal,
  resolveImageAccess?: (ref: unknown) => { readonlyPath: string } | undefined,
) {
  return createDoubaoAdapter({
    signal,
    getAccount: () => doubaoWork.getAccount(),
    getModels: accountId => doubaoWork.getModels(accountId),
    getModelCatalog: () => doubaoWork.getModelCatalog(),
    getModelProfileId: () => `${doubaoWork.isAutomatic() ? 'automatic' : 'account'}:${doubaoWork.getAccount()?.id ?? ''}`,
    isAutomatic: () => doubaoWork.isAutomatic(),
    routeRequest: (model, owner, needs, fitsContext) => doubaoWork.routeRequest(model, owner, needs, fitsContext),
    isAccountCurrent: account => doubaoWork.isRequestCurrent(account),
    resolveImageAccess,
    createClient: account => doubaoWork.createClient(account),
    conversations,
    attachments,
    onRequestResult: (account, error) => doubaoWork.recordRequestResult(account, error),
  })
}
