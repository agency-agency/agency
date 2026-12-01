// Donor: agency-agency/agency@cda2235 packages/boot/plugin-manager/src/install-spec.ts (PACKAGE_NAME, PACKAGE_NAME_MAX_LENGTH,
// FULL_COMMIT and the Git address forms); the rest is new.
// The plugin list: one per account, with a revision. `GET /v1/plugins` answers a PluginList with
// `ETag: "<revision>"`; `PUT /v1/plugins` takes a PluginListPut with `If-Match: "<revision>"`.
// An entry names what the plugin manager needs to install the same plugin again, and nothing else.
// Plugins installed from a folder on the machine, and agency's own built-in bundles, are never listed.
import semver from 'semver';
import { z } from 'zod';

/** The most entries one list may hold. */
export const PLUGIN_LIST_MAX_ENTRIES = 1000;
/** The largest `PUT /v1/plugins` body, in bytes (256 KiB). */
export const PLUGIN_LIST_MAX_BYTES = 256 * 1024;

export const PluginSource = z.enum(['registry', 'git']);
export type PluginSource = z.infer<typeof PluginSource>;

/**
 * One listed plugin. `spec` is the version or range for a registry plugin and the pinned commit for a Git plugin;
 * `location` is the registry address (null: the default registry) or the repository address (required).
 */
export const PluginEntry = z
  .object({
    name: z.string(),
    spec: z.string(),
    source: PluginSource,
    location: z.string().nullable(),
    enabled: z.boolean(),
  })
  .strict();
export type PluginEntry = z.infer<typeof PluginEntry>;

export const PluginList = z
  .object({
    revision: z.number().int().nonnegative(),
    plugins: z.array(PluginEntry),
  })
  .strict();
export type PluginList = z.infer<typeof PluginList>;

/** The body of `PUT /v1/plugins`: the whole list. */
export const PluginListPut = z.object({ plugins: z.array(PluginEntry) }).strict();
export type PluginListPut = z.infer<typeof PluginListPut>;

/** The check an entry failed, as the 422 body names it. */
export const PLUGIN_CHECKS = ['shape', 'name', 'duplicate', 'spec', 'location', 'credentials'] as const;
export type PluginCheck = (typeof PLUGIN_CHECKS)[number];

/** An npm package name, the plugin manager's rule (`@agency-agency/plugin-manager` install-spec.ts). */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const PACKAGE_NAME_MAX_LENGTH = 214;
/** A full SHA-1 commit name, the plugin manager's pin for a Git spec. */
const FULL_COMMIT = /^[0-9a-f]{40}$/i;
/** pnpm's host shorthands for a Git repository. */
const GIT_SHORTHAND = /^(?:github|gitlab|bitbucket|gist):[^\s#?:]+$/i;
/** The scp-like Git address the plugin manager reads (`git@host:path`). */
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
const GIT_SCP = /^git@[^\s/:@]+:[^\s#?]+$/i;

export function isPackageName(name: string): boolean {
  return name.length <= PACKAGE_NAME_MAX_LENGTH && PACKAGE_NAME.test(name);
}

/** A user or password in an address (`scheme://user@`), or a query string, where tokens travel. */
function carriesCredentials(text: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(text) || text.includes('?');
}

/** A version or a range only: no tag, alias, URL, path or protocol. */
function isRange(spec: string): boolean {
  return spec !== '' && spec === spec.trim() && semver.validRange(spec) !== null;
}

/**
 * Checks an address: 'location' when it is not one or is not https (a Git address may be ssh too; a registry may be http on a loopback address), 'credentials' when it carries a user, a password or a query
 * string (where tokens travel). A Git address over SSH may name a user, which is not a credential.
 */
function checkAddress(location: string, source: PluginSource): PluginCheck | null {
  if (/\s/.test(location)) return 'location';
  if (source === 'git' && GIT_SHORTHAND.test(location)) return null;
  if (source === 'git' && /^git@/i.test(location)) return location.includes('?') ? 'credentials' : GIT_SCP.test(location) ? null : 'location';
  let url: URL;
  try {
    url = new URL(source === 'git' ? location.replace(/^git\+/i, '') : location);
  } catch {
    return 'location';
  }
  // Never http: or git:// except a registry on this machine's own loopback address (a registry run for tests or by a developer):
  // anyone on the path can rewrite the others, and the other servers install what an address serves.
  const protocols = source === 'git' ? ['https:', 'ssh:'] : ['https:'];
  const loopbackRegistry = source === 'registry' && url.protocol === 'http:' && LOOPBACK_HOST.test(url.hostname);
  if (!(protocols.includes(url.protocol) || loopbackRegistry) || url.hostname === '') return 'location';
  if (source === 'git' && !/^(?:git\+)?[a-z]+:\/\//i.test(location)) return 'location';
  if (url.password !== '' || url.search !== '' || location.includes('?')) return 'credentials';
  if (url.username !== '' && url.protocol !== 'ssh:') return 'credentials';
  if (url.hash !== '' || location.includes('#')) return 'location';
  if (source === 'git' && url.pathname.replace(/\/+$/, '') === '') return 'location';
  return null;
}

/** The first check one entry fails, or null when it passes them all. */
export function checkPluginEntry(entry: unknown): PluginCheck | null {
  const parsed = PluginEntry.safeParse(entry);
  if (!parsed.success) return 'shape';
  const e = parsed.data;
  if (!isPackageName(e.name)) return 'name';
  if (carriesCredentials(e.spec)) return 'credentials';
  if (e.source === 'registry' ? !isRange(e.spec) : !FULL_COMMIT.test(e.spec)) return 'spec';
  if (e.location === null) return e.source === 'registry' ? null : 'location';
  return checkAddress(e.location, e.source);
}

/** Where a list failed: the entry's index, its name when the name passed its check, and the check. */
export interface PluginListRefusal {
  entry: number;
  name: string | null;
  check: PluginCheck;
}

/** Checks every entry in order, then that names are unique. The first refusal, or null. */
export function checkPluginEntries(entries: readonly unknown[]): PluginListRefusal | null {
  const seen = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const check = checkPluginEntry(entries[i]);
    const name = (entries[i] as { name?: unknown } | null)?.name;
    const shown = typeof name === 'string' && isPackageName(name) ? name : null;
    if (check) return { entry: i, name: shown, check };
    if (seen.has(name as string)) return { entry: i, name: shown, check: 'duplicate' };
    seen.add(name as string);
  }
  return null;
}
