// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/index.ts.
// Changed: `CONTRACTS_VERSION` comes from the contracts file beside this one; left out the exports of the restore engine and the web routes (`RestoreEngine`, `restorePaths`, `spawnInstall`, `NPMRC_MARKER`, `buildRoutes`, `runAction`, `accountStateHandler`, `internalView`, `ActionBody`), `etagOf` and `toAccountState`, `probeDsh` and `probeDshVersion`; added `accountCommands` and `accountView`; the rest is as written.
// @agency-agency/account: the agency account plugin (the donor's host plugin, as a plugin of the core with three verbs).
import { CONTRACTS_VERSION } from './contracts-index.ts';

export const contractsVersion: string = CONTRACTS_VERSION;

export { Config, apply, createPlugin, inject, name } from './plugin.ts';
export type { ApplyOverrides } from './plugin.ts';
export { HostPluginConfig, HostSettings, SETTINGS_FILE, readSettings } from './config.ts';
export type { HostPluginConfigInput } from './config.ts';
export { accountCommands, accountView } from './commands.ts';
export type { AccountView } from './commands.ts';
export { AccountHost } from './host.ts';
export type { HostEvent } from './host.ts';
export { ServiceClient, ServiceError } from './service-client.ts';
export type { FetchLike } from './service-client.ts';
export { CREDENTIAL_KEY, SessionPayload } from './state.ts';
export type { HostState } from './state.ts';
export type * from './seams.ts';
