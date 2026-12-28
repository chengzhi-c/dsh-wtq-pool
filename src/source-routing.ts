import type { QoderClientCredential } from './qoder-client'
import type { QoderCredential } from './qoder-credentials'
import { sourceCredentialExpired, type SourcePool } from './source-pool'
import { sourceSignInId, type ManagedSource, type SourceCredential } from './source-signins'

export const TRAE_REGIONS = ['cn', 'ai']
export const QODER_REGIONS = ['cn', 'global']

interface AccountState {
  source: ManagedSource
  region: string
  id: string
  state: 'disabled' | 'removed'
  label?: string
}

export function qoderClientCredential(credential: QoderCredential): QoderClientCredential {
  const { userID, token, expiresAtMs, name, email, machineID } = credential
  return {
    userID, token,
    ...expiresAtMs === undefined ? {} : { expiresAtMs },
    ...name === '' ? {} : { name },
    ...email === '' ? {} : { email },
    ...machineID === undefined ? {} : { machineID },
  }
}

export function createSourceRouting(
  readStates: () => unknown,
  accountStateKey: SourcePool['accountStateKey'],
  order: SourcePool['orderSourceCredentials'],
) {
  function readEntry(key: string, entry: unknown): AccountState | undefined {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return
    const { source, region, id, state, label } = entry as Record<string, unknown>
    if (source !== 'trae' && source !== 'qoder') return
    const regions = source === 'trae' ? TRAE_REGIONS : QODER_REGIONS
    if (typeof region !== 'string' || !regions.includes(region) || typeof id !== 'string' || !id) return
    if (key !== accountStateKey(source, region, id) || (state !== 'disabled' && state !== 'removed')) return
    return { source, region, id, state, ...state === 'removed' ? { label: typeof label === 'string' ? label : id } : {} }
  }

  function sourceAccountStates(value = readStates()): Record<string, AccountState> {
    const states: Record<string, AccountState> = {}
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, raw] of Object.entries(value)) {
        const entry = readEntry(key, raw)
        if (entry) states[key] = entry
      }
    }
    return states
  }

  function sourceAccountState(source: ManagedSource, region: string, id: string) {
    const key = accountStateKey(source, region, id)
    const states = readStates()
    if (!states || typeof states !== 'object') return
    return readEntry(key, (states as Record<string, unknown>)[key])?.state
  }

  function sourceAccountEnabled(source: ManagedSource, region: string, id: string) {
    return sourceAccountState(source, region, id) === undefined
  }

  function sourceAccountProbeable(source: ManagedSource, region: string, id: string, credential: SourceCredential, now: number) {
    return sourceAccountEnabled(source, region, id) && !sourceCredentialExpired(credential, now)
  }

  function routeCredentials(source: ManagedSource, region: string, credentials: SourceCredential[], purpose?: 'chat') {
    const enabled = credentials.filter(item => sourceAccountEnabled(source, region, sourceSignInId(item)))
    // An expired preference still anchors the order shown in the preview.
    const ordered = order(source, region, enabled, sourceSignInId, purpose === 'chat')
    const now = Date.now()
    return ordered.filter(item => !sourceCredentialExpired(item, now))
      .map(item => 'token' in item ? qoderClientCredential(item) : item)
  }

  return { sourceAccountStates, sourceAccountState, sourceAccountEnabled, sourceAccountProbeable, routeCredentials }
}
