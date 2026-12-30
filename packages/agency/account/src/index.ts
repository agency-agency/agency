// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/index.ts.
// Changed: `CONTRACTS_VERSION` comes from the contracts file beside this one; left out the exports of the web routes (`buildRoutes`, `runAction`, `accountStateHandler`, `internalView`, `ActionBody`), `etagOf` and `toAccountState`, and `probeDshVersion`; `probeDsh` and the restore engine's exports (`RestoreEngine`, `restorePaths`, `spawnInstall`, `NPMRC_MARKER`) left out with the restore; added `accountCommands` and `accountView`, `RowConfig` (what a row may hold), and the plugin list sync (`PluginSync`, the wire contract `PluginEntry` and `PluginList`, and the sync's view); the rest is as written. Added `repoReader` and its types. Added the account seam: `provide`, `ACCOUNT_CHECK`, `accountService`, `resultOf` and the types `AccountService`, `AccountResult` and `EntityTag`.
// @agency-agency/account: the agency account plugin (the donor's host plugin, as a plugin of the core with three verbs).
import { CONTRACTS_VERSION } from './contracts-index.ts';

export const contractsVersion: string = CONTRACTS_VERSION;

export { Config, apply, createPlugin, inject, name, provide } from './plugin.ts';
export type { ApplyOverrides } from './plugin.ts';
export { DEFAULT_SERVICE_URL, HostPluginConfig, HostSettings, RowConfig, SETTINGS_FILE, readSettings } from './config.ts';
export type { HostPluginConfigInput, RowConfigInput } from './config.ts';
export { accountCommands, accountView } from './commands.ts';
export type { AccountView } from './commands.ts';
export { PluginSync } from './sync.ts';
export { repoReader } from './repository.ts';
export type { ManifestRead, RepoReader, RepoReaderOptions } from './repository.ts';
export { PluginEntry, PluginList } from './contracts-plugins.ts';
export { AccountHost } from './host.ts';
export { ACCOUNT_CHECK, accountService, resultOf } from './account-service.ts';
export type { AccountResult, AccountService, EntityTag } from './account-service.ts';
export type { HostEvent } from './host.ts';
export { ServiceClient, ServiceError } from './service-client.ts';
export type { FetchLike, PluginsPut } from './service-client.ts';
export { CREDENTIAL_KEY, SessionPayload } from './state.ts';
export type { HostState, PluginSyncView } from './state.ts';
export type * from './seams.ts';
