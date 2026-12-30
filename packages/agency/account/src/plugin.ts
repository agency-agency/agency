// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/plugin.ts.
// Changed: `inject` is `['commands', 'authorization', 'credentials']` (the donor's `webServer` and `connection` are the web server, which agency has none of; `commands` is agency's command table); the route registration (`buildRoutes`, `ctx.webServer.register`) is the registration of the three verbs on the command table (`accountCommands`, commands.ts); `Config` is the Schemastery schema of config.ts; the home is the `agencyHome` a test passes, else `profileContext.home`, else the core's home through home-paths (the donor had no home of its own and answered `dsh-home.unknown`); the donor's profile, registry, `probeDsh` and install command left out with the restore; the donor's `keepAliveMs` override (the web route's) is left out; the host version is `config.hostVersion`, else the runtime version the launcher prints for `--version` (app-boot's `getDshRuntimeVersion`, a read of its manifest), where the donor read the version of the running dsh. New: while the core's plugin manager is there (`ctx.inject(['pluginManager'], ...)`, so the plugin still loads in a core without one), the host's plugin list sync is handed it and hears its `plugin-manager/changed`, `plugin-manager/install-log` and `plugin-manager/operation` events; the sync's lines go to the core's log (`ctx.logger.warn`), and so does one sentence on why the plugin is misconfigured, when it is. The flow registration and the start that does not block startup are as written. The settings service is read at each `status` for the keys the account's plugins expect (keys.ts). The row's config is `RowConfig` (config.ts): the service address and the home are not in it, and a row that names either leaves the plugin misconfigured; a test passes them to `createPlugin`. `ApplyOverrides.repo`, and the reader a core builds takes the address of agency's index from repo-facts' `agencyIndexUrl` when the plugin starts. The profile's folder (`profileContext.dir`) goes to the host, so the sync reads what the profile's lockfile records of each registry copy. The plugin provides the Cordis service `account` (account-service.ts), the narrow seam its sibling plugins inject optionally, and emits `account/check` (no argument) when the host checks the account: at a start that restored a registered session, after a sign-in that registered this server, and after each heartbeat the service answers; no other timer. `provide` names it for the Loader.
// Cordis function plugin: `name`, `inject`, `Config` (Schemastery, as the Loader reads it), `apply(ctx, config)`.
import { getDshRuntimeVersion } from '@agency-agency/app-boot';
import { agencyIndexUrl } from '@agency-agency/repo-facts';
import { resolveDshHome } from '@agency-agency/home-paths';
import path from 'node:path';
import { Config, HostPluginConfig, type HostSettings, RowConfig, SETTINGS_FILE, readSettings } from './config.ts';
import { accountCommands } from './commands.ts';
import { ACCOUNT_CHECK, accountService } from './account-service.ts';
import { AccountHost } from './host.ts';
import type { SettingsSeam } from './keys.ts';
import { toPlatform } from './platform-capabilities.ts';
import type { HostContext, PluginManagerContext, ProfileContextLike } from './seams.ts';
import { type RepoReader, repoReader } from './repository.ts';
import type { FetchLike } from './service-client.ts';

export const name = 'cordis-accounts';
export const inject = ['commands', 'authorization', 'credentials'];
export const provide = 'account';
export { Config };

/** Test and demo seams; the launcher never passes these. */
export interface ApplyOverrides {
  fetch?: FetchLike;
  now?: () => Date;
  capabilityReport?: AccountHostCtor['capabilityReport'];
  sleep?: AccountHostCtor['sleep'];
  hostname?: string;
  onHost?: (host: AccountHost) => void;
  /** The service address and the home, which a row cannot set (config.ts); the settings file still overrides the address. */
  serviceUrl?: string;
  agencyHome?: string;
  /** What the plugin list sync reads of a repository and of agency's index; the AGENCY_INDEX_URL environment variable is the way to point a real core at another index. */
  repo?: RepoReader;
}
type AccountHostCtor = ConstructorParameters<typeof AccountHost>[0];

export function createPlugin(overrides: ApplyOverrides = {}) {
  return function apply(ctx: HostContext, rawConfig: unknown): AccountHost {
    // Cordis validates through `Config` already; parsing again makes direct calls (tests) behave the same, and refuses a row that names the address or the home.
    const row = RowConfig.safeParse(rawConfig ?? {});
    const seams = { ...(overrides.serviceUrl !== undefined ? { serviceUrl: overrides.serviceUrl } : {}), ...(overrides.agencyHome !== undefined ? { agencyHome: overrides.agencyHome } : {}) };
    const parsed = row.success ? HostPluginConfig.safeParse({ ...row.data, ...seams }) : row;
    const profileContext = (ctx.get?.('profileContext') as ProfileContextLike | undefined) ?? undefined;
    let misconfigured: string | null = parsed.success ? null : 'config.invalid';
    const config = parsed.success ? parsed.data : HostPluginConfig.parse({});
    const agencyHome = config.agencyHome ?? overrides.agencyHome ?? profileContext?.home ?? resolveDshHome();
    const settings = readSettings(agencyHome);
    if (!settings.ok) misconfigured ??= settings.rule;
    const s: HostSettings = settings.ok ? settings.settings : {};
    const effective = { ...config, ...(s.serviceUrl ? { serviceUrl: s.serviceUrl } : {}) };
    try {
      if (!config.declarePlatform) toPlatform(process.platform);
    } catch {
      misconfigured ??= 'platform.unsupported';
    }
    const hostVersion = config.hostVersion ?? getDshRuntimeVersion();
    // `status` says only that the plugin is misconfigured; the core's log says why, once.
    if (misconfigured) ctx.logger?.warn('%s', `cordis-accounts: ${misconfiguration(misconfigured, parsed.success ? [] : parsed.error.issues, path.join(agencyHome, SETTINGS_FILE))}`);

    const host = new AccountHost({
      config: effective,
      credentials: ctx.credentials,
      authorization: ctx.authorization,
      agencyHome,
      hostVersion,
      misconfigured,
      fetch: overrides.fetch,
      now: overrides.now,
      capabilityReport: overrides.capabilityReport,
      sleep: overrides.sleep,
      repo: overrides.repo ?? repoReader({ indexUrl: agencyIndexUrl() }),
      profileDir: profileContext?.dir,
      hostname: overrides.hostname,
      settings: () => ctx.get?.('settings') as SettingsSeam | undefined,
      log: (message) => ctx.logger?.warn('%s', message),
      check: () => ctx.emit?.(ACCOUNT_CHECK),
    });
    overrides.onHost?.(host);

    // The narrow seam: sibling plugins reach the account's agencies, skills and keys through it, never the token.
    ctx.provide?.('account', accountService(host));

    for (const spec of accountCommands(host)) ctx.commands.register(spec);
    if (!misconfigured) ctx.effect(() => ctx.authorization.registerFlow(host.flow), 'cordis-accounts: sign-in flow');
    // The plugin list syncs only through the plugin manager: while it is there, the sync has it and hears what it changes.
    if (!misconfigured) {
      ctx.inject?.(['pluginManager'], (scope: PluginManagerContext) => {
        const pm = scope.pluginManager;
        scope.on('plugin-manager/install-log', (chunk) => host.sync.observe(chunk));
        scope.on('plugin-manager/operation', (operation) => host.sync.operation(operation));
        scope.on('plugin-manager/changed', () => host.sync.changed());
        scope.effect(() => {
          host.sync.attach(pm);
          return () => host.sync.detach(pm);
        }, 'cordis-accounts: plugin list');
      });
    }
    ctx.effect(() => {
      void host.start().catch(() => undefined);
      return () => host.dispose();
    }, 'cordis-accounts: host');
    return host;
  };
}

/** One sentence on why the plugin is misconfigured: the row's refused fields, or the settings file. */
function misconfiguration(rule: string, issues: readonly { code: string; path: readonly PropertyKey[]; message: string; keys?: readonly string[] }[], settingsFile: string): string {
  if (rule === 'settings.invalid') return `${settingsFile} is refused: it must be {"serviceUrl": "<an http or https address>"}`;
  if (rule === 'settings.inside-synced-tree') return `${settingsFile} is refused: it resolves inside the profile tree`;
  if (rule === 'platform.unsupported') return `this platform (${process.platform}) is not supported`;
  const fields = issues.map((issue) => issue.code === 'unrecognized_keys' ? `${(issue.keys ?? []).join(', ')}: not a field of the row` : `${issue.path.map(String).join('.')}: ${issue.message}`);
  const address = issues.some((issue) => issue.code === 'unrecognized_keys' && (issue.keys ?? []).some((key) => key === 'serviceUrl' || key === 'agencyHome'));
  return `the row's config is refused (${fields.join('; ')})${address ? `; the service address is set in ${settingsFile}` : ''}`;
}

/** The entry the Loader calls. */
export const apply = createPlugin();
