/** Adapt the shared core's PI interface to the Cordis services in index.ts. */

/** One model row of a provider declaration. */
export interface ProviderModelDescriptor {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  supportsImages?: boolean
  thinkingLevels?: string[]
  defaultThinkingLevel?: string
}

/** One provider row, as the core publishes it. */
export interface ProviderDescriptor {
  id: string
  name: string
  baseUrl: string
  apiStyle?: string
  authKind?: string
  models: ProviderModelDescriptor[]
}

/** Result of a declaration write, for the panel footer. */
export interface DeclarationResult {
  ok: boolean
  changed: boolean
  error?: string
  /** How many rows the attempt carried; reported in the load-time log line. */
  providerCount?: number
}

/** Installed by apply() before the core loads. */
export interface PiBridge {
  /** The settings document the user has saved for this plugin. */
  getSettings: () => Promise<Record<string, unknown>> | Record<string, unknown>
  /** Merge a partial patch into the settings document; throws when refused. */
  setSettings: (patch: Record<string, unknown>) => Promise<void> | void
  /** Edit only these keys and return the reserves committed by the settings service. */
  setCreditReserve: (ids: string[], reserve: number) => Promise<Record<string, number>>
  /** A writable directory this plugin may keep its own files in. */
  getDataPath: () => Promise<string> | string
  /** Subscribe to settings edits made outside this process. */
  onSettingsChanged: (handler: (next: Record<string, unknown>) => void) => void
  /** Detach the handler {@link onSettingsChanged} installed. */
  offSettingsChanged: (handler: (next: Record<string, unknown>) => void) => void
  /** Publish the provider rows; the core calls this on every declaration pass. */
  declareProviders: (descriptors: ProviderDescriptor[]) => DeclarationResult
}

let bridge: PiBridge
let startService: () => unknown

/** Install the host bridge. Called once, before the core's `onLoad`. */
export function installPi(next: PiBridge): void {
  bridge = next
}

export const pi = {
  plugin: {
    getSettings: () => bridge.getSettings(),
    setSettings: (patch: Record<string, unknown>) => bridge.setSettings(patch),
    setCreditReserve: (ids: string[], reserve: number) => bridge.setCreditReserve(ids, reserve),
    getDataPath: () => bridge.getDataPath(),
  },
  events: {
    on: (_name: 'plugin:settingsChanged', handler: (next: Record<string, unknown>) => void): void => bridge.onSettingsChanged(handler),
    off: (_name: 'plugin:settingsChanged', handler: (next: Record<string, unknown>) => void): void => bridge.offSettingsChanged(handler),
  },
  /** Cordis starts the core's registered service after onLoad completes. */
  services: {
    register: (service: { id: string; start: () => unknown; stop: () => unknown }): void => {
      startService = service.start
    },
  },
  declareProviders: (descriptors: ProviderDescriptor[]): DeclarationResult => bridge.declareProviders(descriptors),
}

/** Start the core service; activation handles startup failures. */
export async function startRegisteredService(): Promise<void> {
  await startService()
}
