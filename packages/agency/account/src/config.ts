// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/config.ts.
// Changed: left out `accountState` with `ExtensionOrigin` (the browser-extension seam) and `probeDshVersion` (nothing calls it); `dshHome` is `agencyHome` and the comments name agency (the name table); the restore parts left out with the restore (`registryUrl`, `registryScope`, `profile`, `dshCommand`, `allowTestHooks`, `probeDsh`, and the settings `registryUrl` and `profile`); the default of `serviceUrl` is the hosted service, `https://account.agency.agency`, where the donor's was a local one; the domicile socket setting left out with the device report's desktop fields; `SETTINGS_FILE`, `serviceUrl`, `clientId`, `requestTimeoutMs` and the settings reader, with its refusal of a file inside the profile tree, are as written; but `serviceUrl` and `agencyHome` are not fields of the row (`RowConfig`), so that no plugin's patch can point the credential at another service or another home: the settings file sets the address, and only code (a test) passes either (plugin.ts). Added: `Config`, the same fields as a Schemastery schema, because Cordis accepts any Standard Schema at run time but the Loader writes a committed config back through `Config.simplify` (vendor/loader/src/index.ts:136-139), which only Schemastery has, and DSH's config-schema tool (app-boot/src/config-schema/collect.ts:212) takes only a native Schemastery one; `apply` still parses with `HostPluginConfig`, as the donor does. `heartbeatMs` defaults to an hour (`HOURLY_MS`), where the donor's was a minute, since the device's last contact is not the heartbeat's to keep and the heartbeat is the account check of the sibling plugins; daily is `86_400_000`; it is at most what a Node timer holds, since a longer one fires at once.
// The plugin row's config, plus machine-local settings read from $AGENCY_HOME/cordis-accounts.settings.json.
// zod validates what a row or the settings file holds; `Config` below is the same set of fields as the schema Cordis and the Loader read.
// The service address is the hosted service, or what the person wrote in the settings file: never a row's, since any plugin's
// patch can write a row's config, and the address is where this server's credential is sent.
import Schema from '@deepseek-ai/schemastery';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const HttpUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//.test(u), 'http(s) only')
  .transform((u) => u.replace(/\/+$/, ''));

/** The heartbeat's default interval: hourly. Daily is `heartbeatMs: 86_400_000`. */
export const HOURLY_MS = 3_600_000;

/** The longest interval a Node timer holds; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** The hosted account service. */
export const DEFAULT_SERVICE_URL = 'https://account.agency.agency';

export const HostPluginConfig = z
  .object({
    /** Account service base URL (no trailing slash). */
    serviceUrl: HttpUrl.default(DEFAULT_SERVICE_URL),
    /** Agency home; defaults to `profileContext.home`, else $AGENCY_HOME, else ~/.agency/core. */
    agencyHome: z.string().min(1).optional(),
    /** Host version reported to the service. */
    hostVersion: z.string().min(1).optional(),
    /** Simulated second device: report a declared (not measured) capability set for this platform. */
    declarePlatform: z.enum(['linux', 'darwin']).optional(),
    /** Device-code client id sent to the service. */
    clientId: z.string().min(1).default('cordis-host'),
    /** Heartbeat interval while signed in: hourly by default, `86_400_000` for daily; 0 disables the timer (one check still runs at start). At most what a timer holds (about 24.8 days). */
    heartbeatMs: z.number().int().nonnegative().max(MAX_TIMER_MS).default(HOURLY_MS),
    /** Per-request timeout for service calls. */
    requestTimeoutMs: z.number().int().positive().default(10_000),
  })
  .strict();
export type HostPluginConfig = z.output<typeof HostPluginConfig>;
export type HostPluginConfigInput = z.input<typeof HostPluginConfig>;

/** What a row may hold: the host's config without the service address and the home. A row that names either is refused (strict). */
export const RowConfig = HostPluginConfig.omit({ serviceUrl: true, agencyHome: true });
export type RowConfigInput = z.input<typeof RowConfig>;

/** The row's config as Cordis and the Loader see it: the fields of `RowConfig`, with the same defaults. */
export const Config: Schema<RowConfigInput> = Schema.object({
  hostVersion: Schema.string().description('Host version reported to the service.'),
  declarePlatform: Schema.union(['linux', 'darwin'] as const).description('Report a declared capability set for this platform.'),
  clientId: Schema.string().default('cordis-host').description('Device-code client id sent to the service.'),
  heartbeatMs: Schema.natural().max(MAX_TIMER_MS).default(HOURLY_MS).description('Heartbeat interval while signed in, in milliseconds: 3600000 (hourly) by default, 86400000 for daily; 0 disables the timer. Each heartbeat the service answers is an account check (account/check).'),
  requestTimeoutMs: Schema.natural().min(1).default(10_000).description('Per-request timeout for service calls.'),
});

/** Machine-local settings: never synced, refused if they resolve inside the synced profile tree. */
export const HostSettings = z
  .object({
    serviceUrl: HttpUrl.optional(),
  })
  .strict();
export type HostSettings = z.output<typeof HostSettings>;

export const SETTINGS_FILE = 'cordis-accounts.settings.json';

export type SettingsResult = { ok: true; settings: HostSettings } | { ok: false; rule: 'settings.inside-synced-tree' | 'settings.invalid' };

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Read `$AGENCY_HOME/cordis-accounts.settings.json` (absent = empty). */
export function readSettings(agencyHome: string): SettingsResult {
  const file = path.join(agencyHome, SETTINGS_FILE);
  let real: string;
  try {
    real = fs.realpathSync(file);
  } catch {
    return { ok: true, settings: {} };
  }
  let profilesReal = path.join(agencyHome, 'profiles');
  try {
    profilesReal = fs.realpathSync(profilesReal);
  } catch {
    /* no profiles dir yet */
  }
  if (isInside(real, profilesReal)) return { ok: false, rule: 'settings.inside-synced-tree' };
  try {
    const parsed = HostSettings.safeParse(JSON.parse(fs.readFileSync(real, 'utf8')));
    return parsed.success ? { ok: true, settings: parsed.data } : { ok: false, rule: 'settings.invalid' };
  } catch {
    return { ok: false, rule: 'settings.invalid' };
  }
}
