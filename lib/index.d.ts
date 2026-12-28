import z from "@deepseek-ai/schemastery";
import { IncomingMessage, ServerResponse } from "node:http";
import { SettingsPathOp } from "@deepseek-ai/dsh-settings";
//#region src/web-panel.d.ts
/** The web-server capability required by the supported host versions. */
interface WebServerSeam {
  register(route: {
    kind: 'exact' | 'prefix';
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => unknown;
  }): () => void;
}
//#endregion
//#region src/host.d.ts
declare function onPanelInvoke(channel: any, payload: any): Promise<any>;
declare function onLoad(): Promise<void>;
declare function onUnload(): Promise<void>;
//#endregion
//#region src/index.d.ts
/** The Cordis row id; also the settings namespace this plugin is served under. */
declare const name = "llm-dsh-xdpool";
/**
 * `settings` is declared so the host renders this plugin's own section instead
 * of reading `undefined` while it builds the provider list; `llm` is the seam
 * the six providers register into.
 */
declare const inject: string[];
/**
 * Every field is marked volatile.
 *
 * The settings write gate refuses an entry whose schema declares no volatile
 * field at all, and `describe()` skips such an entry, so an unmarked schema
 * means the card can neither render nor save. Reading a volatile field hands
 * back the live value once peeled (see {@link unwrapVolatile}).
 */
interface Config {
  /** Master switch. A missing value reads as enabled. */
  enabled?: boolean;
  /** Per-vendor switches; a vendor whose switch is off gets no gateway. */
  sourceWorkbuddy?: boolean;
  sourceTrae?: boolean;
  sourceQoder?: boolean;
  sourceDoubao?: boolean;
  /** Explicit WorkBuddy desktop auth-file path override. */
  authFile?: string;
  /** Daily check-in: whether it runs, and at which local hours. */
  autoCheckin?: {
    enabled?: boolean;
    hours?: number[];
    perAccountDevice?: boolean;
  };
  /** Rate-limit cooldown per account, in seconds. */
  cooldownSeconds?: number;
  /** Per-account credit floor, keyed by account id. */
  creditReserves?: Record<string, number>;
  /** Account ids switched off on the panel. */
  disabledAccountIds?: string[];
  /** Regions parked on their own, as `source:region` keys. */
  disabledRegions?: string[];
  /** How the WorkBuddy pool spreads requests. */
  distribution?: 'priority' | 'round-robin' | 'expiry';
  /** Per-gateway model selection, keyed by gateway. */
  modelSelection?: Record<string, unknown>;
  /** Picked WorkBuddy account per region. */
  preferredAccountIds?: Record<string, string>;
  /** Picked account per source region. */
  preferredSourceAccounts?: Record<string, string | {
    id: string;
  }>;
  /** Accounts removed from the pool, with their label and region kept so the panel can restore them. */
  removedAccounts?: unknown[];
  /** Per-source account states keyed by source, region and account id. */
  sourceAccountStates?: Record<string, unknown>;
  /** Whether the credits readout is shown beside the composer. */
  showComposerPoints?: boolean;
  /** How each source region spreads requests. */
  sourceDistributions?: Record<string, string>;
}
declare const Config: z<Config>;
/**
 * The slice of `ctx.llm` this plugin uses.
 *
 * Declared structurally rather than imported so the same source still compiles
 * against a host that predates one of the calls. The return types mirror the
 * published handles: both registrations hand back a disposer (the real ones also
 * carry `replace`, which this plugin does not use), and `registerModelDiscovery`
 * returns the disposer the activation effect relies on. Calling any of them
 * after the fiber is disposed throws, so a stale write cannot leave an orphan.
 */
interface LlmSeam {
  registerAdapter(providerIds: string[], adapter: unknown): () => void;
  registerConfigurableProviders(rows: Array<{
    provider: string;
    displayName: string;
    settingsNs: string;
    settingsPath: string[];
    declared: boolean;
  }>): () => void;
  registerModelDiscovery(ns: string, fn: (request: {
    provider?: string;
    baseURL?: string;
  }, signal?: AbortSignal) => Promise<Array<{
    id: string;
    name: string;
    contextWindow?: number;
    maxTokens?: number;
    inputModalities?: string[];
  }>>): () => void;
}
interface SettingsService {
  configure?(presentation: {
    auto?: boolean;
  }, owner?: unknown): (() => void) | undefined;
  mutate?(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void> | void;
}
interface ClientContext {
  llm: LlmSeam;
  settings: SettingsService;
  logger: {
    info?(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
  effect(callback: () => unknown, label?: string): unknown;
  inject(names: string[], callback: (scoped: ClientContext) => unknown): unknown;
  on(name: string, listener: (...args: unknown[]) => void): () => void;
  get(name: string): unknown;
  parallel(name: string, ...args: unknown[]): Promise<void>;
  fiber?: {
    entry?: {
      id?: unknown;
      options?: {
        id?: string;
      };
    };
  };
  /** Present once `webServer` is injected; the panel routes mount into it. */
  webServer?: WebServerSeam;
}
/**
 * Activate the plugin.
 *
 * Order matters: the core's `onLoad` builds the pool and the account client,
 * its registered background service brings the gateways up, and the declaration
 * pass that follows is what hands the six rows to {@link LlmSeam}.
 */
declare function apply(ctx: ClientContext, config?: Config): void;
//#endregion
export { Config, apply, inject, name, onLoad, onPanelInvoke, onUnload };