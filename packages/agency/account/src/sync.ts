// Donors: packages/agency/repo-facts and the q-sync notes (D8) for the name check; cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/host.ts (work started for one sign-in is dropped once the session changes; a service that does not answer is the host's error state and a refused credential signs it out; the start reconcile runs once the record is adopted) and packages/host-plugin/scripts/service-fixture.ts `publishSnapshot` (a write that names the revision it read in If-Match); deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/index.ts (`listBundles` with `installed`, `official`, `availability`, `enabled` and `source`; `installBundle` with `registry`, `enabled` and `expected`, `setBundleEnabled`, `removeBundle`; `registries`, whose configured registry and fallbacks an install asks when no registry is named; `updateRefusal` for the saved specs that install the same package again, a registry spec under the package's own name or a Git spec pinned to a full commit; the registry a package was installed from, kept for this process only, as its `installedFrom`; the `plugin-manager/changed`, `plugin-manager/install-log` and `plugin-manager/operation` events; `updateBundle`, which with hot reload removes the installed version and then installs the new one, each step its own operation) and src/install-spec.ts (`parseInstallSpec`, `pinnedGitOrigin`).
// Changed: new file. The plugin list of the account, kept the way a browser keeps its extensions on an account: at sign-in and at start the account's list is read and merged with this server's plugins (what the account lists and this server lacks is installed through the plugin manager, with its on/off state; what this server has and the account lacks is added; for a plugin on both sides the account's on/off state and spec win at sign-in, and this server's at start), then the merged list is written. After each change the plugin manager announces, read once none of its operations is under way (with hot reload an update removes the installed version and then installs the new one: one change, not a removal and an install), this server's changes are written onto the list it last read, with If-Match; a 412 answers the current list, and the same changes are written onto that one. A service that does not answer leaves everything as it is: the changes wait for the next change or the next heartbeat. A plugin this server still has but no longer lists is unchanged on the account; only one the plugin manager no longer has is removed from it (listed here or not, as the start counts it), and a removal made while the service was out of reach is found again at the next start from the names the session record keeps (`synced`, taken from the read the written list was made from, so a removal made while a write is on its way is kept), which also keep this server from writing back a plugin another server took off the account. At sign-in, the account's copy that replaced this server's and installed but did not start goes before this server's comes back, as in the plugin manager's update, and a copy that does not come back is said in `status`; an account plugin that installs and does not start is said as such. A list the service refuses as over its limits (413) keeps this server's additions off it, named in `status` with the limit in plain words; they are not sent again by the heartbeat, only with the next change made here, or at the next start or sign-in. A change the list as last read already shows is taken as sent only once the account's list, read again, shows it too: another server may have written since. Every read of this server's list, the start's and the merge's too, waits until no operation of the plugin manager is under way. A plugin removed here while the merge runs (it held it at the read before, and the merge did not take it out itself) is this server's removal, sent with the merge. Before a Git entry of the account is installed, the package.json at its commit is read (packages/agency/repo-facts, through `RepoReader`, repository.ts): an entry whose commit declares another package name than the entry's is skipped, the package of that other name is left alone, and the mismatch is said in `status` and the core's log (the account's owner approved that commit once, so nothing is asked; the sync does not sign the server out); a commit that declares only `dsh.bundle` is skipped too, before pnpm runs, with a line that says it is a DSH plugin; otherwise the declared name and version go to the plugin manager as `expected`, and when pnpm stops for the plugin's own build at that commit (its key in `pendingBuilds`, repo-facts' `ownBuildKey`) the install runs once more with that key alone in `approvedBuilds`, as DSH's "Allow these scripts and retry" does; a repository that cannot be read is skipped the same way, with the reason in `status`, and read again at the next sign-in or start. `status` names this server's third-party plugins (`thirdParty`) once agency's index has been read, each copy by what it is (repo-facts' `installedStandingOf`: a Git copy by its repository and commit, a registry copy by its name, the exact version saved and the integrity the profile's pnpm-lock.yaml records, so a first-party registry copy is not named), off the sync's queue (a failed read is tried again at the next sign-in or start, and by a heartbeat once five minutes have passed, and said once; one that worked is asked for again by a heartbeat after an hour, and a refresh that fails keeps the index already read). A repository and commit are read once between one sign-in or start and the next (`manifests`),. A plugin kept here that the account no longer lists because another server removed it is named in `notListed`.
import { parseInstallSpec, pinnedGitOrigin } from '@agency-agency/plugin-manager';
import { normalizeRegistry } from '@agency-agency/plugin-manager/registry';
import type { BundleInfo, ChangeResult, InstallBundleOptions, ParsedInstallSpec, PluginInstallLogChunk, PluginOperation, Registry } from '@agency-agency/plugin-manager';
import type { PluginEntry, PluginList } from './contracts-plugins.ts';
import { installedStandingOf, ownBuildKey } from '@agency-agency/repo-facts';
import { type ManifestRead, type RepoReader, printable, repoReader } from './repository.ts';
import type { PluginManagerSeam } from './seams.ts';
import type { PluginsPut, ServiceClient } from './service-client.ts';
import type { PluginSyncView } from './state.ts';

/** How long agency's index as read is kept before a heartbeat asks for it again, and how long after a read that failed. */
const INDEX_FRESH_MS = 60 * 60 * 1000;
const INDEX_RETRY_MS = 5 * 60 * 1000;

/** How many times one write is made again onto the list a 412 answered before it waits for the next change or heartbeat. */
export const STALE_WRITES = 5;

/** The bundle fields the list is read from. */
export type BundleFacts = Pick<BundleInfo, 'name' | 'installed' | 'enabled' | 'official' | 'availability' | 'source' | 'error'>;

/** This server's side of the list. */
export interface LocalList {
  /** The plugins this server lists, by name, in the order the plugin manager lists them. */
  entries: Map<string, PluginEntry>;
  /** Every bundle this server has, listed or not: an account entry of one of these names is never installed over it. */
  present: Set<string>;
  /** This server's plugins the list leaves out, with why. A folder and a built-in bundle are never listed and not named here. */
  notListed: Map<string, string>;
}

/**
 * Whether an address or a spec carries credentials: a password in a URL or in front of a host, any user of an http(s) URL
 * (where a token goes), or a query string. A user name alone in an ssh address (`git@host`) is not a credential.
 * @param value - a location or a spec.
 * @returns true when it must not leave this server.
 */
export function carriesCredentials(value: string): boolean {
  if (value.includes('?')) return true;
  const url = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)@/i.exec(value);
  if (url) return url[2].includes(':') || /^(?:git\+)?https?$/i.test(url[1]);
  return /^[^/@?#:]+:[^/@?#]*@/.test(value);
}

/**
 * One installed bundle as an entry of the list, or why it is not one.
 * @param name - the dependency name.
 * @param source - the spec `listBundles` names for it, which `pnpm add` installs again.
 * @param enabled - whether the profile selects it.
 * @param registry - the registry it came from: a URL, null for pnpm's own, undefined when not known (then the default).
 * @returns the entry, or `folder` (never listed) or the reason it is left off the list.
 */
export function entryOf(name: string, source: string, enabled: boolean, registry: Registry | undefined): PluginEntry | string {
  let parsed: ParsedInstallSpec;
  try {
    parsed = parseInstallSpec(source);
  } catch {
    return 'invalid-spec';
  }
  let entry: PluginEntry;
  if (parsed.kind === 'path' || (parsed.kind === 'tarball' && parsed.path !== undefined)) return 'folder';
  if (parsed.kind === 'tarball') return 'tarball';
  if (parsed.kind === 'registry') {
    // An alias or another protocol in the range (`npm:`, `jsr:`, `workspace:`) names another package than the dependency.
    if (parsed.name !== name || parsed.range === undefined || parsed.range.includes(':')) return 'alias';
    entry = { name, spec: parsed.range, source: 'registry', location: registry ?? null, enabled };
  } else {
    // Only a commit reinstalls the same thing; a branch, a tag or no ref at all moves.
    if (pinnedGitOrigin(source) === undefined) return 'git-not-pinned';
    const hash = source.indexOf('#');
    const commit = source.slice(hash + 1);
    // The list names the commit alone: a `path:` directory inside the repository has no field to go in.
    if (!/^[0-9a-f]{40}$/i.test(commit)) return 'git-path';
    entry = { name, spec: commit, source: 'git', location: source.slice(0, hash), enabled };
  }
  if (carriesCredentials(entry.spec) || (entry.location !== null && carriesCredentials(entry.location))) return 'credentials';
  return entry;
}

/**
 * This server's side of the list, from the plugin manager's `listBundles`. A bundle the installation ships, an official one, a
 * selection with no dependency of the profile's own, and a dependency that declares no bundle are built in or not a plugin; a
 * dependency installed from a folder on this machine is never listed.
 * @param bundles - what `listBundles` answered.
 * @param registryOf - the registry a package came from, when known.
 * @returns the entries, every name this server has, and what is left off the list.
 */
export function localList(bundles: readonly BundleFacts[], registryOf: (name: string) => Registry | undefined): LocalList {
  const entries = new Map<string, PluginEntry>();
  const present = new Set<string>();
  const notListed = new Map<string, string>();
  for (const bundle of bundles) {
    if (bundle.installed || bundle.enabled || bundle.availability === 'installation') present.add(bundle.name);
    if (!bundle.installed || bundle.source === undefined || bundle.official || bundle.error?.code === 'not-bundle') continue;
    const read = entryOf(bundle.name, bundle.source, bundle.enabled, registryOf(bundle.name));
    if (typeof read !== 'string') entries.set(bundle.name, read);
    else if (read !== 'folder') notListed.set(bundle.name, read);
  }
  return { entries, present, notListed };
}

/** The spec the plugin manager installs for an entry. */
export function installSpec(entry: PluginEntry): string {
  return entry.source === 'git' ? `${entry.location ?? ''}#${entry.spec}` : `${entry.name}@${entry.spec}`;
}

/** Whether two entries install the same thing (their on/off state aside). */
export function sameInstall(a: PluginEntry, b: PluginEntry): boolean {
  return a.name === b.name && a.spec === b.spec && a.source === b.source && a.location === b.location;
}

function sameEntry(a: PluginEntry, b: PluginEntry): boolean {
  return sameInstall(a, b) && a.enabled === b.enabled;
}

/** Whether two lists are the same entries in the same order. */
export function sameList(a: readonly PluginEntry[], b: readonly PluginEntry[]): boolean {
  return a.length === b.length && a.every((entry, i) => sameEntry(entry, b[i]));
}

/**
 * What changed on this server between two reads: an entry that is new or differs, or null for a plugin that is gone. A name that
 * left the entries but is still here (now installed from a branch, a tag or an address with a token, or not a plugin) is
 * unchanged: the account keeps its entry. A name this server had but did not list (such a plugin, or one from a folder) is gone
 * too once the plugin manager no longer has it, as the start counts it.
 * @param before - the entries at the earlier read.
 * @param after - the entries now.
 * @param present - every name this server has, listed or not.
 * @param had - other names this server had at the earlier read, listed or not.
 * @returns the changes by name.
 */
export function localChanges(before: ReadonlyMap<string, PluginEntry>, after: ReadonlyMap<string, PluginEntry>, present: ReadonlySet<string>, had: Iterable<string> = []): Map<string, PluginEntry | null> {
  const changes = new Map<string, PluginEntry | null>();
  for (const [name, entry] of after) {
    const was = before.get(name);
    if (was === undefined || !sameEntry(was, entry)) changes.set(name, entry);
  }
  for (const name of [...before.keys(), ...had]) if (!present.has(name)) changes.set(name, null);
  return changes;
}

/**
 * A list with changes written onto it: null takes the name out, an entry replaces the one of its name where it stands or is
 * added at the end.
 */
export function applyChanges(list: readonly PluginEntry[], changes: ReadonlyMap<string, PluginEntry | null>): PluginEntry[] {
  const out = list.filter((entry) => changes.get(entry.name) !== null).map((entry) => changes.get(entry.name) ?? entry);
  for (const [name, entry] of changes) if (entry !== null && !out.some((kept) => kept.name === name)) out.push(entry);
  return out;
}

/** What merging the account's list into this server does here, through the plugin manager. */
export interface MergePlan {
  /** Entries this server lacks: installed with their on/off state. */
  install: PluginEntry[];
  /** At sign-in, a plugin on both sides whose spec or address differs: this server's copy is replaced by the account's. */
  replace: { from: PluginEntry; to: PluginEntry }[];
  /** At sign-in, a plugin on both sides whose on/off state differs: switched to the account's. */
  switch: PluginEntry[];
}

/**
 * Merge the account's list into this server, as a browser does at its first sign-in: what the account lists and this server
 * lacks is installed; a name this server has from a folder or built in is left as it is. For a plugin on both sides the
 * account wins at sign-in; at start this server does, so nothing here changes.
 */
export function planMerge(account: readonly PluginEntry[], local: LocalList, at: 'signin' | 'start'): MergePlan {
  const plan: MergePlan = { install: [], replace: [], switch: [] };
  for (const entry of account) {
    const mine = local.entries.get(entry.name);
    if (mine === undefined) {
      if (!local.present.has(entry.name)) plan.install.push(entry);
      continue;
    }
    if (at !== 'signin') continue;
    if (!sameInstall(mine, entry)) plan.replace.push({ from: mine, to: entry });
    else if (mine.enabled !== entry.enabled) plan.switch.push(entry);
  }
  return plan;
}

/**
 * The list a merge writes: the account's entries in its order (at start, this server's own entry for a plugin on both sides),
 * then this server's plugins the account lacks. An entry the account lists stays on it whether or not it installed here.
 */
export function mergedList(account: readonly PluginEntry[], local: LocalList, at: 'signin' | 'start', leaveOut: ReadonlySet<string> = new Set()): PluginEntry[] {
  const named = new Set(account.map((entry) => entry.name));
  const theirs = account.map((entry) => (at === 'start' ? local.entries.get(entry.name) ?? entry : entry));
  const mine = [...local.entries.values()].filter((entry) => !named.has(entry.name) && !leaveOut.has(entry.name));
  return [...theirs, ...mine];
}

/** Why a plugin manager change did not take effect, in the plugin manager's own words. */
function failure(result: ChangeResult): string | undefined {
  if (result.application !== 'failed' && result.application !== 'cancelled') return undefined;
  const kind = result.packageResult?.kind;
  if (result.error?.code === 'operation-error' && kind !== undefined) return kind;
  return result.error?.code ?? result.application;
}

/** The limit a 413 names, in the words `status` shows. */
export function tooLargeCheck(put: { limit: 'entries' | 'bytes'; max: number | null }): string {
  if (put.max === null) return 'the account\'s list is full';
  return put.limit === 'entries' ? `the account keeps at most ${put.max} plugins` : `the account keeps a list of at most ${Math.floor(put.max / 1024)} KB`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The signed-in session the list is kept for. */
export interface SyncSession {
  token: string;
  epoch: number;
}

/** What the sync asks of the account host. */
export interface PluginSyncHost {
  /** The session the list is kept for; null while signed out, when nothing syncs. */
  session(): SyncSession | null;
  /** Whether work started for a session may still finish: the same sign-in, not signing out, not disposed. */
  current(epoch: number): boolean;
  /** A service call failed: unreachable or a 5xx is the host's error state, a refused credential signs the host out. */
  serviceError(error: unknown): Promise<void>;
  /** The sync's view changed. */
  publish(view: PluginSyncView): void;
  /** The names this server held when the account's list was last in step with it; kept across starts, empty at a new sign-in. */
  synced(): readonly string[];
  /** Keep those names for the next start. */
  saveSynced(names: string[], epoch: number): Promise<void>;
  /** One line for the core's log. */
  log(message: string): void;
  /** The profile's folder, whose pnpm-lock.yaml records the integrity of each registry copy; undefined when the core gives none. */
  profileDir(): string | undefined;
}

/** The plugin list of the signed-in account, kept in step with this server's plugin manager. */
export class PluginSync {
  private readonly host: PluginSyncHost;
  private readonly service: ServiceClient;
  private pm: PluginManagerSeam | null = null;
  private at: 'signin' | 'start' = 'start';
  /** The account's list as last read or written. */
  private list: PluginList | null = null;
  /** This server's entries when they were last compared. */
  private base: Map<string, PluginEntry> | null = null;
  /** Every name this server had at that read: what the list last written was made from. */
  private basePresent: ReadonlySet<string> = new Set();
  /** This server's changes the account does not have yet. */
  private readonly pending = new Map<string, PluginEntry | null>();
  /** The registry each package was installed from in this process, read off the plugin manager's install runs. */
  private readonly observed = new Map<string, Registry>();
  /** The registry the account's list names for a package. */
  private readonly known = new Map<string, string | null>();
  /** The registries this server asks when none is named: a package installed from one of them came from the default. */
  private defaults: Set<string> | null = null;
  private readonly failed = new Map<string, string>();
  private readonly refused = new Map<string, string>();
  /** Of the refused, those that took the list over the account's limits (413): sent again with the next change made here. */
  private readonly tooLarge = new Set<string>();
  private notListed = new Map<string, string>();
  /** The account's entries this server has tried to install, replace or switch since the sign-in or the start: each is tried once. */
  private readonly tried = new Set<string>();
  private reconciled = false;
  private generation = 0;
  private queue: Promise<void> = Promise.resolve();
  private lastLogged = '';
  /** The plugin manager's operations under way (`plugin-manager/operation`): this server's list is read only once none is. */
  private readonly running = new Set<string>();
  /** A change was announced and not read yet. */
  private unread = false;
  private readTimer: ReturnType<typeof setTimeout> | null = null;
  /** Reads waiting for the operations under way to end. */
  private waiting: (() => void)[] = [];
  /** The plugins the merge under way took out itself (to replace them, or a package a Git install named otherwise). */
  private readonly mergeRemoved = new Set<string>();

  /** What a Git entry's commit declares and where agency's index puts a plugin. */
  private readonly repo: RepoReader;
  /** Agency's index as read once (kept while it was read; a failed read is tried again at the next sign-in or start). */
  private indexRead: Promise<void> | null = null;
  private index: Awaited<ReturnType<RepoReader['index']>> | null = null;
  /** This server's plugins that are not a folder, with the spec that says where each came from (none for one the list leaves out). */
  private candidates = new Map<string, string | undefined>();
  /** What each repository read this session answered (a commit never changes): a read that failed or hung is not made again until the next sign-in or start. */
  private readonly manifests = new Map<string, Promise<ManifestRead>>();
  /** When agency's index was last asked for and whether that ask has ended. */
  private indexAt = 0;
  private indexSettled = false;

  constructor(host: PluginSyncHost, service: ServiceClient, repo: RepoReader = repoReader()) {
    this.host = host;
    this.service = service;
    this.repo = repo;
  }

  /** The package names on the account's list as last read or written. */
  listedNames(): string[] {
    return this.list?.plugins.map((entry) => entry.name) ?? [];
  }

  /** The plugin manager while it is there. */
  manager(): PluginManagerSeam | null {
    return this.pm;
  }

  /** What `status` shows of the list. */
  view(): PluginSyncView {
    return {
      revision: this.list?.revision ?? null,
      pending: [...this.pending.keys()],
      failed: [...this.failed].map(([name, reason]) => ({ name, reason })),
      notListed: [...[...this.notListed].map(([name, reason]) => ({ name, reason })), ...this.removedElsewhere().map((name) => ({ name, reason: 'another server removed it from the account' })), ...[...this.refused].map(([name, check]) => ({ name, reason: `refused: ${check}` }))],
      thirdParty: this.index === null ? [] : [...this.candidates].filter(([, source]) => source === undefined || installedStandingOf(source, this.index?.ok ? this.index : undefined, this.host.profileDir()) === 'third-party').map(([name]) => name),
      index: this.index === null || this.index.ok ? null : this.index.error,
    };
  }

  /**
   * This server's plugins the account no longer lists because another server removed them: held when the list last matched
   * this server, still installed here, off the list as last read, with no change of this server's waiting to be written and no
   * refusal. They are kept here and not written back; a change made to one here is this server's change and lists it again.
   */
  private removedElsewhere(): string[] {
    const list = this.list;
    const base = this.base;
    if (list === null || base === null) return [];
    const named = new Set(list.plugins.map((entry) => entry.name));
    return this.host.synced().filter((name) => base.has(name) && !named.has(name) && !this.pending.has(name) && !this.refused.has(name));
  }

  /** The plugin manager is there: merge if a sign-in is waiting for it. */
  attach(pm: PluginManagerSeam): void {
    this.pm = pm;
    this.defaults = null;
    this.running.clear();
    this.wake();
    this.retry();
  }

  detach(pm: PluginManagerSeam): void {
    if (this.pm !== pm) return;
    this.pm = null;
    this.running.clear();
    this.wake();
    if (this.readTimer !== null) clearTimeout(this.readTimer);
    this.readTimer = null;
  }

  /** A sign-in (`signin`) or a start with a record (`start`): read the account's list and merge. */
  begin(at: 'signin' | 'start'): void {
    this.reset();
    this.at = at;
    this.retry();
  }

  /** Signed out: forget the account's list; queued work does nothing. */
  end(): void {
    this.reset();
  }

  /** The plugin manager announced a change of the profile: it is read once no operation of the plugin manager is under way. */
  changed(): void {
    this.unread = true;
    this.readWhenIdle();
  }

  /**
   * One operation of the plugin manager started or ended. With hot reload an update is two of them, the removal of the
   * installed version and the install of the new one, and its next one starts in the same turn as the last ends: the list
   * read between them would send a removal no person made.
   */
  operation(op: PluginOperation): void {
    if (op.phase === 'started') this.running.add(op.id);
    else {
      this.running.delete(op.id);
      if (this.running.size === 0) this.wake();
      this.readWhenIdle();
    }
  }

  private wake(): void {
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  /** Resolves a turn after the last operation of the plugin manager under way ended, so a list read is never one made half way through an update. */
  private async idle(): Promise<void> {
    for (;;) {
      if (this.running.size > 0) await new Promise<void>((resolve) => this.waiting.push(resolve));
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (this.running.size === 0) return;
    }
  }

  /** Read this server's list a turn after the last operation ended, unless another started by then. */
  private readWhenIdle(): void {
    if (!this.unread || this.running.size > 0 || this.readTimer !== null) return;
    this.readTimer = setTimeout(() => {
      this.readTimer = null;
      if (!this.unread || this.running.size > 0) return;
      this.unread = false;
      this.enqueue((s) => this.recordLocal(s));
    }, 0);
    this.readTimer.unref?.();
  }

  /** One chunk of a plugin manager run: a successful `pnpm add` of a registry package says which registry it came from. */
  observe(chunk: PluginInstallLogChunk): void {
    if (chunk.exitCode !== 0 || chunk.argv[1] !== 'add' || typeof chunk.argv[2] !== 'string') return;
    let parsed: ParsedInstallSpec;
    try {
      parsed = parseInstallSpec(chunk.argv[2]);
    } catch {
      return;
    }
    if (parsed.kind !== 'registry') return;
    const flag = chunk.argv.find((arg) => arg.startsWith('--registry='));
    this.observed.set(parsed.name, flag === undefined ? null : flag.slice('--registry='.length));
  }

  /** The heartbeat (or the plugin manager arriving): merge if that has not happened since sign-in or start, else send what waits. */
  retry(): void {
    this.refreshIndex();
    this.enqueue(async (s) => {
      if (!this.reconciled) await this.reconcile(s);
      else if (this.pending.size > 0) await this.push(s);
    });
  }

  /** Resolves once the queued work is done, a read waiting for its turn included (tests). */
  async settled(): Promise<void> {
    let seen: Promise<void> | undefined;
    while (seen !== this.queue || this.readTimer !== null) {
      if (this.readTimer !== null) await new Promise((resolve) => setTimeout(resolve, 0));
      seen = this.queue;
      await seen;
    }
  }

  private reset(): void {
    this.generation++;
    this.list = null;
    this.base = null;
    this.basePresent = new Set();
    this.pending.clear();
    this.known.clear();
    this.failed.clear();
    this.refused.clear();
    this.tooLarge.clear();
    this.notListed = new Map();
    this.tried.clear();
    this.manifests.clear();
    this.candidates = new Map();
    if (this.index?.ok === false) {
      this.index = null;
      this.indexRead = null;
    }
    this.reconciled = false;
    this.lastLogged = '';
  }

  private enqueue(task: (s: SyncSession) => Promise<void>): void {
    const generation = this.generation;
    this.queue = this.queue.then(async () => {
      const s = this.host.session();
      if (s === null || this.pm === null || generation !== this.generation || !this.host.current(s.epoch)) return;
      try {
        await task(s);
      } catch (error) {
        this.log(`plugin list: ${messageOf(error)}`);
      }
      if (generation === this.generation) this.publish();
    });
  }

  private current(s: SyncSession, generation: number): boolean {
    return generation === this.generation && this.pm !== null && this.host.current(s.epoch);
  }

  private publish(): void {
    this.host.publish(this.view());
  }

  private log(message: string): void {
    if (message === this.lastLogged) return;
    this.lastLogged = message;
    this.host.log(message);
  }

  /**
   * Where a package came from, as the list names it: a registry this server asks unbidden is the default (null), unless the
   * account names that one; a package this process did not install has the registry the account names, else the default.
   */
  private registryOf(name: string): Registry | undefined {
    const known = this.known.get(name);
    if (!this.observed.has(name)) return known;
    const used = this.observed.get(name) ?? null;
    if (used === null || this.defaults?.has(used)) return known === used ? known : null;
    return used;
  }

  private async local(pm: PluginManagerSeam): Promise<LocalList> {
    await this.idle();
    this.defaults ??= await defaultRegistries(pm);
    const local = localList(await pm.listBundles(), (name) => this.registryOf(name));
    this.notListed = local.notListed;
    this.candidates = new Map([...[...local.entries.values()].map((entry): [string, string | undefined] => [entry.name, installSpec(entry)]), ...[...local.notListed.keys()].map((name): [string, undefined] => [name, undefined])]);
    this.readIndex();
    return local;
  }

  /**
   * Read agency's index, once, off the sync's queue (a slow answer holds nothing up): `status` names the third-party plugins
   * once it is in, and says once that it could not be read.
   */
  private readIndex(): void {
    if (this.indexRead !== null) return;
    this.indexSettled = false;
    this.indexRead = this.repo.index().then(
      (read) => {
        this.indexAt = Date.now();
        this.indexSettled = true;
        // A refresh that fails keeps the index already read: standing does not turn to "every plugin is third-party" for a passing outage.
        if (read.ok || this.index?.ok !== true) {
          if (!read.ok && this.index?.ok !== false) this.host.log(`plugin list: agency's index could not be read (${read.error}); the plugins are shown as third-party`);
          this.index = read;
        }
        this.publish();
      },
      () => {
        this.indexAt = Date.now();
        this.indexSettled = true;
      },
    );
  }

  /**
   * At a heartbeat: ask for agency's index again once what was read has aged (an hour; five minutes after a read that failed), so a
   * core that stays up learns that a plugin has been listed since it was installed, and one that started before the network did
   * stops showing every plugin as third-party. One request each time, from this server alone.
   */
  private refreshIndex(): void {
    if (this.indexRead === null || !this.indexSettled) return;
    const age = Date.now() - this.indexAt;
    if (age < (this.index?.ok === true ? INDEX_FRESH_MS : INDEX_RETRY_MS)) return;
    this.indexRead = null;
    this.readIndex();
  }

  /** Learn where the account's registry plugins come from, for packages this process did not install itself. */
  private learn(list: PluginList): void {
    for (const entry of list.plugins) if (entry.source === 'registry') this.known.set(entry.name, entry.location);
  }

  /** This server's changes, with the account's registry for a package whose registry this process does not know. */
  private changesFor(list: PluginList): Map<string, PluginEntry | null> {
    const out = new Map(this.pending);
    for (const [name, entry] of this.pending) {
      if (entry === null || entry.source !== 'registry' || this.observed.has(name)) continue;
      const theirs = list.plugins.find((listed) => listed.name === name && listed.source === 'registry');
      if (theirs !== undefined) out.set(name, { ...entry, location: theirs.location });
    }
    return out;
  }

  private async read(s: SyncSession): Promise<PluginList | null> {
    try {
      return await this.service.getPlugins(s.token);
    } catch (error) {
      if (this.host.current(s.epoch)) await this.host.serviceError(error);
      return null;
    }
  }

  /** Write the list. An entry carrying credentials never leaves this server, whichever side it came from. */
  private async write(s: SyncSession, revision: number, plugins: PluginEntry[]): Promise<PluginsPut | null> {
    const clean = plugins.filter((entry) => !carriesCredentials(entry.spec) && (entry.location === null || !carriesCredentials(entry.location)));
    try {
      return await this.service.putPlugins(s.token, revision, clean);
    } catch (error) {
      if (this.host.current(s.epoch)) await this.host.serviceError(error);
      return null;
    }
  }

  /** The name of the entry a 422 names, when it is one of the entries sent. */
  private refusedName(put: Extract<PluginsPut, { status: 'refused' }>, sent: readonly PluginEntry[]): string | undefined {
    if (typeof put.entry === 'number') return sent[put.entry]?.name;
    return typeof put.entry === 'string' && sent.some((entry) => entry.name === put.entry) ? put.entry : undefined;
  }

  /** After a local change: compare with the last read and keep the changes; send them, or merge first when that has not happened since the sign-in or the start. */
  private async recordLocal(s: SyncSession): Promise<void> {
    const generation = this.generation;
    const local = await this.local(this.pm!);
    if (!this.current(s, generation)) return;
    if (this.base === null) {
      this.base = local.entries;
      this.basePresent = local.present;
      return;
    }
    // A name this server had without listing it is a removal to send only when the account lists it.
    const had = [...this.basePresent].filter((name) => this.list === null || this.list.plugins.some((entry) => entry.name === name));
    const changes = localChanges(this.base, local.entries, local.present, had);
    for (const [name, change] of changes) {
      this.pending.set(name, change);
      this.refused.delete(name);
      this.tooLarge.delete(name);
    }
    // A change made here may make room: what the limits kept off the list is sent with it.
    if (changes.size > 0) {
      for (const name of this.tooLarge) {
        const entry = local.entries.get(name);
        if (entry !== undefined) this.pending.set(name, entry);
        this.refused.delete(name);
      }
      this.tooLarge.clear();
    }
    this.base = local.entries;
    this.basePresent = local.present;
    if (this.pending.size === 0) return;
    if (this.reconciled) await this.push(s);
    else await this.reconcile(s);
  }

  /** Send this server's changes, written onto the account's list as last read; on a 412, onto the list it answers. */
  private async push(s: SyncSession): Promise<void> {
    const generation = this.generation;
    let list = this.list!;
    // Whether `list` is the account's as it is now, read or answered in this push, not as last read.
    let fresh = false;
    for (let attempt = 0; attempt < STALE_WRITES; attempt++) {
      const next = applyChanges(list.plugins, this.changesFor(list));
      if (sameList(next, list.plugins)) {
        // The list as last read already has the change, but another server may have written since (put back a plugin
        // removed here): the account's list is read once before the change is taken as sent.
        if (!fresh) {
          const current = await this.read(s);
          if (current === null || !this.current(s, generation)) return;
          list = this.list = current;
          this.learn(current);
          fresh = true;
          continue;
        }
        this.pending.clear();
        this.list = list;
        await this.remember(s, generation, list, this.basePresent);
        return;
      }
      const put = await this.write(s, list.revision, next);
      if (put === null || !this.current(s, generation)) return;
      if (put.status === 'saved') {
        this.list = put.list;
        this.learn(put.list);
        this.pending.clear();
        await this.remember(s, generation, put.list, this.basePresent);
        return;
      }
      if (put.status === 'stale') {
        const current = put.list ?? (await this.read(s));
        if (current === null || !this.current(s, generation)) return;
        list = this.list = current;
        this.learn(current);
        fresh = true;
        continue;
      }
      if (put.status === 'too-large') {
        // What this server adds to the list stays off it; the rest (a removal, a switch) is sent without it.
        const named = new Set(list.plugins.map((entry) => entry.name));
        const added = [...this.pending].filter(([name, entry]) => entry !== null && !named.has(name)).map(([name]) => name);
        const off = added.length > 0 ? added : [...this.pending].filter(([, entry]) => entry !== null).map(([name]) => name);
        if (off.length === 0) {
          this.log(`plugin list: the account service refused the list (${tooLargeCheck(put)}); it is sent again on the next change`);
          return;
        }
        this.keepOff(off, put);
        continue;
      }
      const name = this.refusedName(put, next);
      if (name === undefined || !this.pending.get(name)) {
        this.log(`plugin list: the account service refused the list (${String(put.entry)}: ${put.check ?? 'no reason given'}); it is sent again on the next change`);
        return;
      }
      this.pending.delete(name);
      this.refused.set(name, put.check ?? 'no reason given');
      this.log(`plugin list: the account service refused ${name} (${put.check ?? 'no reason given'}); it stays off the list`);
    }
  }

  /** Read the account's list, merge it into this server and this server into it, and write the result. */
  private async reconcile(s: SyncSession): Promise<void> {
    const generation = this.generation;
    const pm = this.pm!;
    if (this.base === null) {
      const first = await this.local(pm);
      this.base = first.entries;
      this.basePresent = first.present;
    }
    // A plugin this server held when the account's list last matched it, and no longer has, was removed here, while the
    // service was out of reach or after the writes ran out: the removal is still this server's change.
    const here = await this.local(pm);
    if (!this.current(s, generation)) return;
    for (const name of this.host.synced()) if (!here.present.has(name) && !this.pending.has(name)) this.pending.set(name, null);
    let list = await this.read(s);
    for (let attempt = 0; list !== null && attempt < STALE_WRITES; attempt++) {
      if (!this.current(s, generation)) return;
      this.learn(list);
      const before = await this.local(pm);
      if (!this.current(s, generation)) return;
      this.removedHere(before, list);
      // This server's changes since the start or the sign-in, written onto the account's list, are what is merged.
      await this.apply(pm, applyChanges(list.plugins, this.changesFor(list)), before, s, generation);
      if (!this.current(s, generation)) return;
      const local = await this.local(pm);
      if (!this.current(s, generation)) return;
      // A plugin removed here while the merge installed is this server's removal too.
      this.removedHere(local, list);
      const target = applyChanges(list.plugins, this.changesFor(list));
      // A plugin this server held when the list last matched, which the account no longer lists, was removed elsewhere: it is
      // not written back.
      const named = new Set(list.plugins.map((entry) => entry.name));
      const removedElsewhere = this.host.synced().filter((name) => !named.has(name) && !this.pending.has(name));
      const merged = mergedList(target, local, this.at, new Set([...this.refused.keys(), ...removedElsewhere]));
      if (sameList(merged, list.plugins)) {
        this.settle(list);
        await this.remember(s, generation, list, local.present);
        return;
      }
      const put = await this.write(s, list.revision, merged);
      if (put === null || !this.current(s, generation)) return;
      if (put.status === 'saved') {
        this.settle(put.list);
        await this.remember(s, generation, put.list, local.present);
        return;
      }
      if (put.status === 'stale') {
        list = put.list ?? (await this.read(s));
        continue;
      }
      if (put.status === 'too-large') {
        // This server's plugins the account lacks stay off it; the account's own are kept and installed as they are.
        const named = new Set(list.plugins.map((entry) => entry.name));
        const off = merged.filter((entry) => !named.has(entry.name)).map((entry) => entry.name);
        if (off.length === 0) {
          this.log(`plugin list: the account service refused the list (${tooLargeCheck(put)}); merged again on the next heartbeat`);
          return;
        }
        this.keepOff(off, put);
        continue;
      }
      const name = this.refusedName(put, merged);
      if (name === undefined || !local.entries.has(name) || list.plugins.some((entry) => entry.name === name)) {
        this.log(`plugin list: the account service refused the list (${String(put.entry)}: ${put.check ?? 'no reason given'}); merged again on the next heartbeat`);
        return;
      }
      this.pending.delete(name);
      this.refused.set(name, put.check ?? 'no reason given');
      this.log(`plugin list: the account service refused ${name} (${put.check ?? 'no reason given'}); it stays off the list`);
    }
  }

  /**
   * Keep which of the account's plugins, and which already kept apart from it, this server held when the list it matches was
   * made, for the next start. Not a fresh read: a plugin removed while the write was on its way is still a removal to send.
   */
  private async remember(s: SyncSession, generation: number, list: PluginList, present: ReadonlySet<string>): Promise<void> {
    if (!this.current(s, generation)) return;
    const was = [...this.host.synced()].sort();
    const held = new Set(was);
    for (const entry of list.plugins) held.add(entry.name);
    const names = [...held].filter((name) => present.has(name)).sort();
    if (names.length === was.length && names.every((name, i) => name === was[i])) return;
    await this.host.saveSynced(names, s.epoch);
  }

  /**
   * Compare this server's list with the read before it: a plugin it held then, listed then or on the account's list, and no
   * longer has, which the merge did not take out itself, was removed here. The read becomes the one the next is compared with.
   */
  private removedHere(now: LocalList, list: PluginList): void {
    for (const name of this.basePresent) {
      if (now.present.has(name) || this.mergeRemoved.has(name) || this.pending.has(name)) continue;
      if (this.base?.has(name) || list.plugins.some((entry) => entry.name === name)) this.pending.set(name, null);
    }
    this.base = now.entries;
    this.basePresent = now.present;
  }

  /** Plugins the account's limits keep off the list: status names them with the limit, and the next change made here sends them again. */
  private keepOff(names: readonly string[], put: { limit: 'entries' | 'bytes'; max: number | null }): void {
    const check = tooLargeCheck(put);
    for (const name of names) {
      this.pending.delete(name);
      this.refused.set(name, check);
      this.tooLarge.add(name);
    }
    this.log(`plugin list: the account service refused the list (${check}); ${names.join(', ')} stay${names.length === 1 ? 's' : ''} off it`);
  }

  private settle(list: PluginList): void {
    this.list = list;
    this.learn(list);
    this.pending.clear();
    this.reconciled = true;
  }

  /** Bring this server to the account's list through the plugin manager: one failure is reported and the others go on. */
  private async apply(pm: PluginManagerSeam, target: readonly PluginEntry[], local: LocalList, s: SyncSession, generation: number): Promise<void> {
    this.mergeRemoved.clear();
    const plan = planMerge(target, local, this.at);
    for (const entry of plan.install) {
      if (!this.current(s, generation)) return;
      if (this.tried.has(entry.name)) continue;
      this.tried.add(entry.name);
      await this.install(pm, entry);
    }
    for (const { from, to } of plan.replace) {
      if (!this.current(s, generation)) return;
      if (this.tried.has(to.name)) continue;
      this.tried.add(to.name);
      await this.replace(pm, from, to);
    }
    for (const entry of plan.switch) {
      if (!this.current(s, generation)) return;
      if (this.tried.has(entry.name)) continue;
      this.tried.add(entry.name);
      const result = await pm.setBundleEnabled(entry.name, entry.enabled).catch((error: unknown) => messageOf(error));
      const why = typeof result === 'string' ? result : failure(result);
      if (why === undefined) this.failed.delete(entry.name);
      else this.fail(entry.name, `could not be switched ${entry.enabled ? 'on' : 'off'}: ${why}`);
    }
  }

  private fail(name: string, reason: string, log?: string): void {
    this.failed.set(name, reason);
    this.host.log(`plugin list: ${name} from the account ${reason}${log === undefined ? '' : ` (${log})`}`);
  }

  /**
   * One install through the plugin manager: undefined when it took, else the plugin manager's word for why not, the run's log,
   * and whether the package stayed installed (it installed and did not start: the `enable` stage, as the plugin manager's own
   * update reads it).
   */
  private async installRun(pm: PluginManagerSeam, entry: PluginEntry): Promise<{ why: string; log?: string; installed?: true } | undefined> {
    // A Git repository names its own package: read it at the commit first, so an entry whose commit declares another package is
    // skipped before it can replace that one.
    const read = entry.source === 'git' ? await this.declared(entry) : undefined;
    if (read !== undefined && 'why' in read) return { why: read.why };
    let result: ChangeResult;
    const spec = installSpec(entry);
    const options = optionsFor(entry, read?.expected);
    try {
      result = await pm.installBundle(spec, options);
      // The account's owner approved this commit once: pnpm's key for the plugin's own build at it is allowed with the install, as the
      // command layer allows it, and nothing wider (a key of any other package stays pending, as in DSH).
      const key = entry.source === 'git' && result.packageResult?.kind === 'build-blocked' ? ownBuildKey(result.pendingBuilds ?? [], entry.name, spec) : undefined;
      if (key !== undefined) result = await pm.installBundle(spec, { ...options, approvedBuilds: [key] });
    } catch (error) {
      return { why: messageOf(error) };
    }
    const why = failure(result);
    if (why !== undefined) return { why, log: result.packageResult?.logPath, ...(result.stage === 'enable' ? { installed: true as const } : {}) };
    // A Git repository names its own package: one that is not the listed name is not what the list asked for.
    if (result.bundle !== undefined && result.bundle !== entry.name) {
      this.mergeRemoved.add(result.bundle);
      await pm.removeBundle(result.bundle).catch(() => undefined);
      return { why: `unexpected-package ${result.bundle}` };
    }
    return undefined;
  }

  /**
   * What the commit of a Git entry declares: the package the plugin manager must find (when the commit gives a version), or why
   * the entry is skipped. A repository that cannot be read is skipped too: a name that was not read is not a name that was checked, and
   * the install of a commit that declares another package replaces that package (an address the reader cannot take, or a host that
   * answers it slowly, would otherwise be a way round the check). It is read again at the next sign-in or start.
   */
  private async declared(entry: PluginEntry): Promise<{ expected?: { name: string; version: string } } | { why: string }> {
    const read = entry.location === null ? { ok: false as const, why: 'the entry names no repository' } : await this.manifestOf(entry.location, entry.spec);
    if (!read.ok) return { why: `the package.json at that commit could not be read (${printable(read.why)})` };
    if (read.name !== entry.name) return { why: `the commit declares ${read.name === undefined ? 'no package name' : `the package ${printable(read.name)}`}, not ${entry.name}` };
    // The command layer refuses a DSH plugin before pnpm runs; so does the account's install, instead of leaving it to the plugin manager's `not-bundle`.
    if (read.dsh === true) return { why: 'the commit declares a DSH plugin (dsh.bundle and no agency.bundle), which agency does not install' };
    return read.version === undefined ? {} : { expected: { name: entry.name, version: read.version } };
  }

  /** What the commit declares, read once for each repository and commit between one sign-in or start and the next. */
  private manifestOf(location: string, commit: string): Promise<ManifestRead> {
    const key = `${location}#${commit}`;
    let read = this.manifests.get(key);
    if (read === undefined) {
      read = this.repo.manifestAt(location, commit).catch((error: unknown): ManifestRead => ({ ok: false, why: messageOf(error) }));
      this.manifests.set(key, read);
    }
    return read;
  }

  /** Install one entry of the account's list; a failure is kept and logged, and the entry stays on the account. */
  private async install(pm: PluginManagerSeam, entry: PluginEntry): Promise<void> {
    const failed = await this.installRun(pm, entry);
    if (failed === undefined) this.failed.delete(entry.name);
    else this.fail(entry.name, `${failed.installed ? 'did not start' : 'did not install'}: ${failed.why}`, failed.log);
  }

  /**
   * At sign-in: this server's copy of a plugin is replaced by the account's. Without hot reload the plugin manager installs
   * over the running copy (it takes effect at the next start); with it, an installed package is refused, so this server's
   * copy goes first, and comes back when the account's does not install, or installs and does not start (then it goes first,
   * as in the plugin manager's update).
   */
  private async replace(pm: PluginManagerSeam, from: PluginEntry, to: PluginEntry): Promise<void> {
    const first = await this.installRun(pm, to);
    if (first === undefined) {
      this.failed.delete(to.name);
      return;
    }
    if (first.why !== 'already-installed') {
      this.fail(to.name, `did not replace this server's copy: ${first.why}`, first.log);
      return;
    }
    this.mergeRemoved.add(from.name);
    const removed = await pm.removeBundle(from.name).catch((error: unknown) => messageOf(error));
    const why = typeof removed === 'string' ? removed : failure(removed);
    if (why !== undefined) {
      this.fail(to.name, `did not replace this server's copy: ${why}`);
      return;
    }
    const second = await this.installRun(pm, to);
    if (second === undefined) {
      this.failed.delete(to.name);
      return;
    }
    if (second.installed) await pm.removeBundle(to.name).catch(() => undefined);
    const back = await this.installRun(pm, from);
    const lost = back === undefined ? '' : `; this server's copy did not come back: ${back.why}`;
    this.fail(to.name, `did not replace this server's copy: ${second.why}${lost}`, second.log);
  }
}

/**
 * The plugin manager's install options for an entry: its on/off state; for a registry other than the default, the registry;
 * for an exact registry version, that package at that version, and for a Git commit the name and version its package.json
 * declares, so a run that installs anything else is undone.
 */
function optionsFor(entry: PluginEntry, declared?: { name: string; version: string }): InstallBundleOptions {
  const exact = entry.source === 'registry' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/.test(entry.spec);
  return {
    enabled: entry.enabled,
    ...(entry.source === 'registry' && entry.location !== null ? { registry: entry.location } : {}),
    ...(exact ? { expected: { name: entry.name, version: entry.spec } } : declared === undefined ? {} : { expected: declared }),
  };
}

/** The registries this server asks when none is named, as the plugin manager reports them; none when it cannot say. */
async function defaultRegistries(pm: PluginManagerSeam): Promise<Set<string>> {
  const out = new Set<string>();
  const configured = await pm.registries().catch(() => null);
  if (configured === null) return out;
  for (const url of [configured.registry, ...configured.fallbackRegistries, configured.resolved]) {
    if (typeof url !== 'string') continue;
    try {
      out.add(normalizeRegistry(url));
    } catch {
      /* not a registry URL: not one an install asks */
    }
  }
  return out;
}
