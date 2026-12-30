// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/seams.ts.
// Changed: `WebRoute`, `WebServerSeam`, `PeerAdmission` and `ConnectionSeam` and the `webServer` and `connection` members of `HostContext` left out (web server); `CommandsSeam` added for the command table (`register`, as packages/agency/commands declares it); `PluginManagerSeam` added for the plugin list sync (the plugin manager's own methods, picked from its `PluginManager` as packages/agency/plugin-commands picks them), with the `HostContext` members that reach it: `inject` (Cordis's `ctx.inject`, which runs its callback while the plugin manager is there), `on` and `logger`, and the three events the sync hears (`PluginManagerEvents`: `changed`, `install-log`, `operation`); the `profileContext` remark says agency; `HostContext` gains `provide` (the service `account`, account-service.ts) and `emit` (the event `account/check`), typed by their one name so that Cordis's own fit; the rest is as written.
// Structural types for the Cordis seams this plugin uses, written from the README contracts at
// deepseek-ai/deepseek-harness@8bd0733 (read-only in .work/donor-dsh). No DSH code is copied or
// imported: DSH provides these services at runtime, and tests provide a fake ctx.
import type { CommandSpec } from '@agency-agency/commands';
import type { AccountService } from './account-service.ts';
import type { PluginInstallLogChunk, PluginManager, PluginOperation } from '@agency-agency/plugin-manager';

/** `ctx.credentials` record operations (packages/credentials/credentials). */
export type CredentialRecord = { kind: 'grant'; payload: unknown } | { kind: 'api-key'; key?: string; env?: Record<string, string> };
export interface CredentialsSeam {
  readRecord(key: string): Promise<CredentialRecord | undefined>;
  modifyRecord(key: string, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>): Promise<unknown>;
  deleteRecord(key: string): Promise<unknown>;
  describeRecord?(key: string): Promise<{ configured: boolean; kind?: string; writable?: boolean }>;
}

/** `ctx.authorization` (packages/credentials/authorization). */
export interface AuthorizationNotice {
  message: string;
  url?: string;
  code?: string;
}
export interface AuthorizationSession {
  readonly method?: string;
  readonly signal: AbortSignal;
  notify(notice: AuthorizationNotice): void;
  prompt(prompt: { kind: 'text' | 'secret'; message: string }): Promise<string>;
}
export interface AuthorizationFlow {
  key: string;
  label: string;
  methods: readonly [{ id: string; label: string }, ...{ id: string; label: string }[]];
  run(session: AuthorizationSession): Promise<void>;
}
export interface AuthorizationInteraction {
  notify(notice: AuthorizationNotice): void;
  prompt(prompt: unknown): Promise<string>;
}
export interface AuthorizationSeam {
  registerFlow(flow: AuthorizationFlow): () => void;
  begin(request: { key: string; method?: string; interaction: AuthorizationInteraction; signal?: AbortSignal }): Promise<{ status: 'authorized' | 'cancelled' }>;
  cancel(key: string): void;
}

/** `ctx.get('profileContext')` (packages/boot/app-boot): present only in a profile launched by agency. */
export interface ProfileContextLike {
  readonly name: string;
  readonly home: string;
  readonly dir?: string;
}

/** `ctx.commands` (packages/agency/commands): the table the verbs are registered on. */
export interface CommandsSeam {
  register(spec: CommandSpec): () => void;
}

/** `ctx.pluginManager` (packages/boot/plugin-manager): what the plugin list sync calls. */
export type PluginManagerSeam = Pick<PluginManager, 'listBundles' | 'installBundle' | 'setBundleEnabled' | 'removeBundle' | 'registries'>;

/** The plugin manager's events the sync listens to. */
export interface PluginManagerEvents {
  'plugin-manager/changed': () => void;
  'plugin-manager/install-log': (chunk: PluginInstallLogChunk) => void;
  'plugin-manager/operation': (operation: PluginOperation) => void;
}

/** The context `inject` hands its callback while the plugin manager is there. */
export interface PluginManagerContext {
  pluginManager: PluginManagerSeam;
  on<K extends keyof PluginManagerEvents>(name: K, listener: PluginManagerEvents[K]): unknown;
  effect(execute: () => () => void, label?: string): unknown;
}

/** The slice of a Cordis Context the plugin touches. */
export interface HostContext {
  commands: CommandsSeam;
  authorization: AuthorizationSeam;
  credentials: CredentialsSeam;
  effect(execute: () => () => void, label?: string): unknown;
  get?(name: string): unknown;
  /**
   * Runs the callback while the named services are there, and stops it when one goes. Its context is typed `never` here so
   * that Cordis's own `inject` (whose callback takes a whole Context) fits; for `['pluginManager']` it is a `PluginManagerContext`.
   */
  inject?(deps: string[], callback: (ctx: never) => void): unknown;
  logger?: { warn(format: string, ...args: unknown[]): void };
  /** Cordis's `ctx.provide`: the plugin provides the service `account` while it runs (account-service.ts). */
  provide?(name: 'account', value: AccountService): unknown;
  /** Cordis's `ctx.emit`: the plugin emits `account/check` when the account may have changed (account-service.ts). */
  emit?(name: 'account/check'): void;
}
