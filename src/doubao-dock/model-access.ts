import type { ModelConfig } from './types.js'

// Older task-only catalogs used the upstream key. A colon cannot occur in that key.
export function doubaoModelId(key: string, mode: 'chat' | 'task'): string {
  return mode === 'chat' ? key + ':chat' : key
}

/** Product requirement only; neither the catalog nor a credit balance proves account eligibility. */
export function requiresSubscription(model: Pick<ModelConfig, 'name' | 'subscriptionRequired'>): boolean {
  return model.subscriptionRequired === true || /^(?:豆包|doubao)\s*2[.．]1\s*pro$/iu.test(model.name.trim())
}
