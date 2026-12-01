// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/config.ts.
// Changed: left out `accountState` with `ExtensionOrigin` (the browser-extension seam) and `probeDshVersion` (nothing calls it); `dshHome` is `agencyHome`, `dshCommand` is `agencyCommand`, and `probeDsh` looks for `@agency-agency/agency` where the donor looked for `@deepseek-ai/dsh`, and the comments name agency (the name table); `registryUrl`, `registryScope`, `profile`, `agencyCommand`, `allowTestHooks`, the settings `registryUrl` and `profile` (the restore parts) are as written; the domicile socket setting left out with the device report's desktop fields; `SETTINGS_FILE`, `serviceUrl` and its default, `clientId`, `heartbeatMs`, `requestTimeoutMs` and the settings reader, with its refusal of a file inside the profile tree, are as written. Added: `Config`, the same fields as a Schemastery schema, because Cordis accepts any Standard Schema at run time but the Loader writes a committed config back through `Config.simplify` (vendor/loader/src/index.ts:136-139), which only Schemastery has, and DSH's config-schema tool (app-boot/src/config-schema/collect.ts:212) takes only a native Schemastery one; `apply` still parses with `HostPluginConfig`, as the donor does.
// The plugin row's config, plus machine-local settings read from $AGENCY_HOME/cordis-accounts.settings.json.
// zod validates what a row or the settings file holds; `Config` below is the same set of fields as the schema Cordis and the Loader read.
import Schema from '@deepseek-ai/schemastery';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const HttpUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//.test(u), 'http(s) only')
  .transform((u) => u.replace(/\/+$/, ''));

const ProfileName = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);

export const HostPluginConfig = z
  .object({
    /** Account service base URL (no trailing slash). */
    serviceUrl: HttpUrl.default('http://127.0.0.1:4800'),
    /** Registry for account-owned plugin packages, written as a scoped `.npmrc` line before a frozen install. */
    registryUrl: HttpUrl.optional(),
    /** Registry scope the `.npmrc` line covers. */
    registryScope: z.string().regex(/^@[a-z0-9][a-z0-9-]*$/).default('@cordis-accounts'),
    /** Profile restored into; defaults to the running profile (`profileContext.name`), else `default`. */
    profile: ProfileName.optional(),
    /** Agency home; defaults to `profileContext.home`, else $AGENCY_HOME, else ~/.agency/core. */
    agencyHome: z.string().min(1).optional(),
    /**
     * Executable for `agency plugin --profile <p> install --frozen-lockfile`. Default: the running agency
     * (this Node binary + the launcher it was started with), else `agency` on PATH.
     */
    agencyCommand: z.string().min(1).optional(),
    /** Host version reported to the service. */
    hostVersion: z.string().min(1).optional(),
    /** Simulated second device: report a declared (not measured) capability set for this platform. */
    declarePlatform: z.enum(['linux', 'darwin']).optional(),
    /** Device-code client id sent to the service. */
    clientId: z.string().min(1).default('cordis-host'),
    /** Heartbeat interval while signed in; 0 disables the timer (one check still runs at start). */
    heartbeatMs: z.number().int().nonnegative().default(60_000),
    /** Per-request timeout for service calls. */
    requestTimeoutMs: z.number().int().positive().default(10_000),
    /** Accept `injectFailure` on restore.apply (tests only). */
    allowTestHooks: z.boolean().default(false),
  })
  .strict();
export type HostPluginConfig = z.output<typeof HostPluginConfig>;
export type HostPluginConfigInput = z.input<typeof HostPluginConfig>;

/** The row's config as Cordis and the Loader see it: the fields of `HostPluginConfig`, with the same defaults. */
export const Config: Schema<HostPluginConfigInput> = Schema.object({
  serviceUrl: Schema.string().default('http://127.0.0.1:4800').description('Account service base URL.'),
  registryUrl: Schema.string().description('Registry for account-owned plugin packages, written as a scoped .npmrc line before a frozen install.'),
  registryScope: Schema.string().default('@cordis-accounts').description('Registry scope the .npmrc line covers.'),
  profile: Schema.string().description('Profile restored into; default the running profile.'),
  agencyHome: Schema.string().description('Agency home; default the core home.'),
  agencyCommand: Schema.string().description('Executable for the frozen install; default the running agency.'),
  hostVersion: Schema.string().description('Host version reported to the service.'),
  declarePlatform: Schema.union(['linux', 'darwin'] as const).description('Report a declared capability set for this platform.'),
  clientId: Schema.string().default('cordis-host').description('Device-code client id sent to the service.'),
  heartbeatMs: Schema.natural().default(60_000).description('Heartbeat interval while signed in; 0 disables the timer.'),
  requestTimeoutMs: Schema.natural().min(1).default(10_000).description('Per-request timeout for service calls.'),
  allowTestHooks: Schema.boolean().default(false).description('Accept injectFailure on restore.apply (tests only).'),
});

/** Machine-local settings: never synced, refused if they resolve inside the synced profile tree. */
export const HostSettings = z
  .object({
    serviceUrl: HttpUrl.optional(),
    registryUrl: HttpUrl.optional(),
    profile: ProfileName.optional(),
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

/**
 * Find the running agency: walk up from the launched script (`process.argv[1]`) to the
 * `@agency-agency/agency` package.json. Returns null when not launched by agency.
 */
export function probeDsh(argv1: string | undefined): { version: string; entry: string } | null {
  if (!argv1) return null;
  let entry: string;
  try {
    entry = fs.realpathSync(argv1);
  } catch {
    return null;
  }
  let dir = path.dirname(entry);
  for (let i = 0; i < 8; i++) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string };
      if (pkg.name === '@agency-agency/agency' && typeof pkg.version === 'string') return { version: pkg.version, entry };
    } catch {
      /* keep walking */
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}
