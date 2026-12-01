// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/restore.ts. (`core`, `contracts` and `host-plugin/src` are byte-equal at the service's `bf7414f`.)
// Changed: the imports of `@cordis-accounts/core` and `@cordis-accounts/contracts` point at the files beside this one (`core/<name>.ts`, `contracts-*.ts`; the donor's core index is not carried); `NPMRC_MARKER` and `HOST_PLUGIN_PACKAGE` name this plugin's own package, `@agency-agency/account`, as the donor's named its own; `dshHome`, `dshCommand` and `dshArgs` are `agencyHome`, `agencyCommand` and `agencyArgs`, `DSH_HOME` is `AGENCY_HOME` and `DSH_TELEMETRY_DISABLED` is `AGENCY_TELEMETRY_DISABLED` (the name table), and the comments name agency where they named dsh and hot reload; the rest is as written.
// Restore engine: the core generations (./core/generations.ts) + the agency plugin manager.
//
// Layout under $AGENCY_HOME (all outside the synced profile tree except the pointer itself):
//   cordis-accounts/stage/<p>/<gen>/         core `stage` output (not watched by hot reload)
//   cordis-accounts/restore/<p>/             core generations home: generations/, active, previous, journal.json
//   cordis-accounts/local/<p>/               the profile directory as it was before the first restore
//   profiles/<p> -> ../cordis-accounts/restore/<p>/active/tree/profiles/<p>
//
// apply = core applyGeneration with
//   install: write a scoped .npmrc into the new generation's profile, then run
//            `agency plugin --profile <p> install --frozen-lockfile` with AGENCY_HOME = that generation's tree,
//            and refuse if pnpm-lock.yaml changed;
//   boot:    make profiles/<p> the pointer into `active` (first time only: move the local profile aside).
// After a successful apply the core needs a restart to load the new plugin set.
import { AccountId, SnapshotId } from './contracts-ids.ts';
import { RestoreEvent } from './contracts-restore-events.ts';
import { FOLLOWING_FILES, TreeManifest } from './contracts-snapshot.ts';
import { diffTrees } from './core/diff.ts';
import {
  type HookContext,
  type InjectionPoint,
  type GenerationMeta,
  GENERATION_SCHEMA,
  INJECTION_POINTS,
  applyGeneration,
  generationDir,
  readGenerationState,
  recover,
  restorePrevious,
  stage,
} from './core/generations.ts';
import { type Tree, sha256Hex, treeFromSnapshot } from './core/tree.ts';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const NPMRC_MARKER = '# written by @agency-agency/account';
export const HOST_PLUGIN_PACKAGE = '@agency-agency/account';

function dependsOn(pkgJson: Uint8Array | undefined, name: string): boolean {
  if (!pkgJson) return false;
  try {
    const pkg = JSON.parse(Buffer.from(pkgJson).toString('utf8')) as Record<string, unknown>;
    return ['dependencies', 'optionalDependencies', 'devDependencies'].some((s) => {
      const sec = pkg[s];
      return typeof sec === 'object' && sec !== null && name in sec;
    });
  } catch {
    return false;
  }
}

export interface InstallInvocation {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}
/** Runs the install; resolves with the exit code. Tests inject a fake. */
export type InstallRunner = (inv: InstallInvocation) => Promise<number>;

export const spawnInstall: InstallRunner = (inv) =>
  new Promise((resolve) => {
    const child = spawn(inv.command, inv.args, { cwd: inv.cwd, env: { ...process.env, ...inv.env }, stdio: 'ignore' });
    child.on('error', () => resolve(127));
    child.on('exit', (code) => resolve(code ?? 1));
  });

export interface RestorePaths {
  base: string;
  profilesDir: string;
  profileDir: string;
  genHome: string;
  stageRoot: string;
  localDir: string;
  /** Symlink target of profiles/<p>, relative to profiles/. */
  pointerTarget: string;
}

export function restorePaths(agencyHome: string, profile: string): RestorePaths {
  const home = path.resolve(agencyHome);
  const base = path.join(home, 'cordis-accounts');
  const profilesDir = path.join(home, 'profiles');
  const genHome = path.join(base, 'restore', profile);
  return {
    base,
    profilesDir,
    profileDir: path.join(profilesDir, profile),
    genHome,
    stageRoot: path.join(base, 'stage', profile),
    localDir: path.join(base, 'local', profile),
    pointerTarget: path.relative(profilesDir, path.join(genHome, 'active', 'tree', 'profiles', profile)),
  };
}

export interface RestoreEngineOptions {
  agencyHome: string;
  profile: string;
  /** The agency executable and any leading args (e.g. [nodeBinary] + [agencyEntryScript]). */
  agencyCommand: string;
  agencyArgs?: string[];
  registryUrl?: string;
  registryScope: string;
  runInstall?: InstallRunner;
  onEvent: (e: RestoreEvent) => void;
  now?: () => Date;
}

export interface Staged {
  /** The account for which the snapshot was checked. Never reusable by another sign-in. */
  accountId: string;
  snapshotId: string;
  generationId: string;
  stageDir: string;
  diff: RestoreDiff;
}
export type RestoreDiff = { changed: string[]; plugins: { added: string[]; removed: string[]; changed: string[] } };

export type CheckResult = { ok: true; staged: Staged } | { ok: false; rule: string; path?: string };
export type ApplyOutcome = { ok: true; generationId: string; previousGenerationId: string | null; snapshotId: string } | { ok: false; rule: string; rolledBack: boolean };

async function lstatOrNull(p: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(p);
  } catch {
    return null;
  }
}

export class RestoreEngine {
  readonly paths: RestorePaths;
  readonly opts: RestoreEngineOptions;
  staged: Staged | null = null;
  private busy = false;
  private revision = 0;
  private idle: Promise<void> = Promise.resolve();

  constructor(opts: RestoreEngineOptions) {
    this.opts = opts;
    this.paths = restorePaths(opts.agencyHome, opts.profile);
  }

  private emit = (e: RestoreEvent) => this.opts.onEvent(e);

  /** Run one restore operation at a time. */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T | { ok: false; rule: 'restore.busy'; rolledBack: false }> {
    if (this.busy) return { ok: false, rule: 'restore.busy', rolledBack: false };
    this.busy = true;
    let done!: () => void;
    this.idle = new Promise<void>((resolve) => { done = resolve; });
    try {
      return await fn();
    } finally {
      this.busy = false;
      done();
    }
  }

  /**
   * Invalidate synchronously, then wait for any active transaction to settle before sign-out
   * completes. Applied generations and the kept local profile are deliberately preserved.
   */
  async discardStaged(): Promise<void> {
    this.revision++;
    const staged = this.staged;
    this.staged = null;
    await this.idle;
    if (staged) await fs.promises.rm(staged.stageDir, { recursive: true, force: true });
  }

  private assertCurrent(revision: number): void {
    if (revision !== this.revision) throw new Error('restore.session-changed');
  }

  /** The four following files of the live profile, as tree paths under profiles/<p>/. */
  private async liveTree(): Promise<Tree> {
    const files = new Map<string, Uint8Array>();
    for (const f of FOLLOWING_FILES) {
      try {
        files.set(`profiles/${this.opts.profile}/${f}`, await fs.promises.readFile(path.join(this.paths.profileDir, f)));
      } catch {
        /* absent */
      }
    }
    return { manifest: null, files };
  }

  private onlyProfile(tree: Tree): Tree {
    const prefix = `profiles/${this.opts.profile}/`;
    return { manifest: tree.manifest, files: new Map([...tree.files].filter(([p]) => p.startsWith(prefix))) };
  }

  /** Startup: finish or undo a transaction a crash left open. No network. */
  async recoverOnStart(): Promise<void> {
    if (!(await lstatOrNull(this.paths.genHome))) return;
    const state = await readGenerationState(this.paths.genHome);
    // Core's active rename commits the generation before the host's first-adoption hook.
    // Finish that hook while the durable journal is still present, including a kill between
    // moving the original profile aside and publishing our profile pointer. A failed repair
    // leaves the journal intact for another start instead of silently declaring recovery done.
    if (state.pending?.op === 'apply' && ['swapping', 'swapped'].includes(state.pending.phase) && state.activeGenerationId === state.pending.generationId) {
      await this.ensurePointer();
    }
    const recovered = await recover(this.paths.genHome, { onEvent: this.emit, now: this.opts.now });
    // The inverse window: core can finish rolling back the first generation before the
    // host undoes its adopted pointer. With no active generation, put the local profile back.
    if (!recovered.activeGenerationId) {
      if (await this.isAdopted()) await fs.promises.unlink(this.paths.profileDir);
      if (!(await lstatOrNull(this.paths.profileDir)) && (await lstatOrNull(this.paths.localDir))) {
        await fs.promises.rename(this.paths.localDir, this.paths.profileDir);
      }
    }
  }

  async generationState() {
    if (!(await lstatOrNull(this.paths.genHome))) return { activeGenerationId: null, previousGenerationId: null, pending: null, generations: [] as string[] };
    return readGenerationState(this.paths.genHome);
  }

  /** Durable applied marker for this account's adopted profile, including journal-free restarts. */
  async activeSnapshotId(expectedAccountId: string): Promise<string | null> {
    try {
      if (!(await this.isAdopted())) return null;
      const state = await this.generationState();
      if (!state.activeGenerationId || state.pending) return null;
      const directory = generationDir(this.paths.genHome, state.activeGenerationId);
      const meta = JSON.parse(await fs.promises.readFile(path.join(directory, 'generation.json'), 'utf8')) as Partial<GenerationMeta>;
      const manifest = TreeManifest.parse(JSON.parse(await fs.promises.readFile(path.join(directory, 'tree', 'manifest.json'), 'utf8')));
      if (meta.schema !== GENERATION_SCHEMA || meta.generationId !== state.activeGenerationId ||
          meta.accountId !== expectedAccountId || manifest.accountId !== expectedAccountId ||
          !manifest.profiles.some((profile) => profile.name === this.opts.profile) ||
          sha256Hex(Buffer.from(JSON.stringify(manifest))) !== meta.manifestSha256) return null;
      const snapshotId = SnapshotId.parse(meta.snapshotId);
      const current = await this.generationState();
      return !current.pending && current.activeGenerationId === state.activeGenerationId && await this.isAdopted() ? snapshotId : null;
    } catch {
      // Missing, foreign or damaged metadata cannot assert a different applied snapshot.
      return null;
    }
  }

  async isAdopted(): Promise<boolean> {
    const st = await lstatOrNull(this.paths.profileDir);
    if (!st?.isSymbolicLink()) return false;
    return (await fs.promises.readlink(this.paths.profileDir)) === this.paths.pointerTarget;
  }

  /**
   * Check (validate + lint, by core) and stage a snapshot. A refused snapshot touches nothing:
   * not the profile, not the generations home, not the stage root.
   */
  async check(snapshot: { id: string; manifest: unknown; files: unknown }, expectedAccountId: string): Promise<CheckResult> {
    const revision = this.revision;
    const r = await this.exclusive(() => this.checkUnlocked(snapshot, expectedAccountId, revision));
    return 'staged' in r || !('rolledBack' in r) ? (r as CheckResult) : { ok: false, rule: r.rule };
  }

  private async checkUnlocked(snapshot: { id: string; manifest: unknown; files: unknown }, expectedAccountId: string, revision: number): Promise<CheckResult> {
    const decoded = treeFromSnapshot(snapshot);
    const profileFiles = decoded.ok ? this.onlyProfile(decoded.tree) : null;
    if (decoded.ok && profileFiles && !profileFiles.files.has(`profiles/${this.opts.profile}/package.json`)) {
      this.emit(RestoreEvent.parse({ type: 'checking', snapshotId: snapshot.id, at: this.at() }));
      this.emit(RestoreEvent.parse({ type: 'failed', stage: 'checking', rule: 'restore.profile-missing', rolledBack: false, at: this.at() }));
      return { ok: false, rule: 'restore.profile-missing' };
    }
    const live = this.onlyProfile(await this.liveTree());
    const local = profileFiles ? diffTrees(live, profileFiles) : null;
    // A restore that would drop this plugin from the profile would leave the host unable to manage
    // its account after the restart: refuse it before anything is staged.
    const pkgKey = `profiles/${this.opts.profile}/package.json`;
    if (profileFiles && dependsOn(live.files.get(pkgKey), HOST_PLUGIN_PACKAGE) && !dependsOn(profileFiles.files.get(pkgKey), HOST_PLUGIN_PACKAGE)) {
      this.emit(RestoreEvent.parse({ type: 'checking', snapshotId: snapshot.id, at: this.at() }));
      this.emit(RestoreEvent.parse({ type: 'failed', stage: 'checking', rule: 'restore.host-plugin-missing', path: pkgKey, rolledBack: false, at: this.at() }));
      return { ok: false, rule: 'restore.host-plugin-missing', path: pkgKey };
    }
    if (revision !== this.revision) return { ok: false, rule: 'restore.session-changed' };
    const result = await stage(snapshot, this.paths.stageRoot, {
      expectedAccountId,
      watchedPaths: [this.paths.profilesDir, path.join(this.paths.genHome, 'active'), path.join(this.paths.genHome, 'generations')],
      now: this.opts.now,
      // The ready diff is against what this host runs now (the live profile), not an empty tree.
      onEvent: (e) => this.emit(e.type === 'ready' && local ? RestoreEvent.parse({ ...e, diff: local }) : e),
    });
    if (!result.ok) return { ok: false, rule: result.issues[0].rule, ...(result.issues[0].path ? { path: result.issues[0].path } : {}) };
    if (revision !== this.revision) {
      await fs.promises.rm(result.stageDir, { recursive: true, force: true });
      return { ok: false, rule: 'restore.session-changed' };
    }
    // A refusal must preserve even an earlier ready restore. Retire it only after its
    // replacement has validated and staged successfully (both remain outside watched paths).
    if (this.staged) await fs.promises.rm(this.staged.stageDir, { recursive: true, force: true });
    if (revision !== this.revision) {
      await fs.promises.rm(result.stageDir, { recursive: true, force: true });
      return { ok: false, rule: 'restore.session-changed' };
    }
    this.staged = { accountId: expectedAccountId, snapshotId: snapshot.id, generationId: result.generationId, stageDir: result.stageDir, diff: local ?? result.diff };
    return { ok: true, staged: this.staged };
  }

  private at(): string {
    return (this.opts.now?.() ?? new Date()).toISOString();
  }

  /**
   * What stays local stays local across a restore: every entry of the live profile that is not a
   * following file (e.g. the profile's own pnpm-workspace.yaml), except node_modules and
   * .npmrc, is carried into the new generation before the install.
   */
  private async carryLocal(profileDir: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(this.paths.profileDir, { withFileTypes: true });
    } catch {
      return;
    }
    const skip = new Set<string>([...FOLLOWING_FILES, 'node_modules', '.npmrc']);
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      await fs.promises.cp(path.join(this.paths.profileDir, e.name), path.join(profileDir, e.name), { recursive: true, verbatimSymlinks: true, errorOnExist: false, force: false });
    }
  }

  private async install(ctx: HookContext): Promise<void> {
    const profileDir = path.join(ctx.treeDir, 'profiles', this.opts.profile);
    await this.carryLocal(profileDir);
    if (this.opts.registryUrl) {
      const line = `${this.opts.registryScope}:registry=${this.opts.registryUrl}/`;
      await fs.promises.writeFile(path.join(profileDir, '.npmrc'), `${NPMRC_MARKER}\n${line}\n`, { mode: 0o644 });
    }
    const lock = path.join(profileDir, 'pnpm-lock.yaml');
    const before = await fs.promises.readFile(lock).catch(() => null);
    const code = await (this.opts.runInstall ?? spawnInstall)({
      command: this.opts.agencyCommand,
      args: [...(this.opts.agencyArgs ?? []), 'plugin', '--profile', this.opts.profile, 'install', '--frozen-lockfile'],
      cwd: ctx.treeDir,
      env: { AGENCY_HOME: ctx.treeDir, AGENCY_TELEMETRY_DISABLED: '1' },
    });
    if (code !== 0) throw new Error('install exited non-zero');
    const after = await fs.promises.readFile(lock).catch(() => null);
    if ((before === null) !== (after === null) || (before && after && !before.equals(after))) throw new Error('lockfile changed');
  }

  /** Make profiles/<p> the pointer into `active`. Returns how to undo it. */
  private async ensurePointer(): Promise<(() => Promise<void>) | null> {
    const { profileDir, profilesDir, localDir, pointerTarget } = this.paths;
    const st = await lstatOrNull(profileDir);
    if (st?.isSymbolicLink()) {
      if ((await fs.promises.readlink(profileDir)) === pointerTarget) return null;
      throw new Error('profile is a foreign symlink');
    }
    await fs.promises.mkdir(profilesDir, { recursive: true });
    await fs.promises.mkdir(path.dirname(localDir), { recursive: true });
    let movedLocal = false;
    if (st) {
      if (await lstatOrNull(localDir)) throw new Error('local profile copy already exists');
      await fs.promises.rename(profileDir, localDir);
      movedLocal = true;
    }
    const tmp = path.join(profilesDir, `.${this.opts.profile}.cordis-accounts-next`);
    try {
      await fs.promises.rm(tmp, { force: true });
      await fs.promises.symlink(pointerTarget, tmp);
      await fs.promises.rename(tmp, profileDir);
    } catch (e) {
      await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      if (movedLocal) await fs.promises.rename(localDir, profileDir).catch(() => undefined);
      throw e;
    }
    return async () => {
      await fs.promises.unlink(profileDir).catch(() => undefined);
      if (movedLocal) await fs.promises.rename(localDir, profileDir);
    };
  }

  /** Commit the staged generation. A failure rolls back (by core) and discards the staged copy. */
  async apply(opts: { expectedAccountId?: string; injectFailure?: InjectionPoint } = {}): Promise<ApplyOutcome> {
    const revision = this.revision;
    return this.exclusive(async () => {
      const staged = this.staged;
      if (!staged) return { ok: false as const, rule: 'restore.not-checked', rolledBack: false };
      const expectedAccountId = opts.expectedAccountId ?? staged.accountId;
      if (staged.accountId !== expectedAccountId) return { ok: false as const, rule: 'account.foreign', rolledBack: false };
      if (opts.injectFailure && !INJECTION_POINTS.includes(opts.injectFailure)) return { ok: false as const, rule: 'restore.bad-injection', rolledBack: false };
      await fs.promises.mkdir(this.paths.genHome, { recursive: true });
      let undoPointer: (() => Promise<void>) | null = null;
      const r = await applyGeneration(this.paths.genHome, staged.stageDir, {
        expectedAccountId,
        install: async (ctx) => {
          this.assertCurrent(revision);
          await this.install(ctx);
          this.assertCurrent(revision);
        },
        boot: async () => {
          this.assertCurrent(revision);
          undoPointer = await this.ensurePointer();
          this.assertCurrent(revision);
        },
        injectFailure: opts.injectFailure,
        onEvent: this.emit,
        now: this.opts.now,
      });
      this.staged = null;
      if (!r.ok) {
        if (undoPointer) await (undoPointer as () => Promise<void>)().catch(() => undefined);
        await fs.promises.rm(staged.stageDir, { recursive: true, force: true });
        return { ok: false as const, rule: revision !== this.revision ? 'restore.session-changed' : r.receipt.rule ?? 'apply.failed', rolledBack: r.receipt.rolledBack ?? false };
      }
      return { ok: true as const, generationId: r.generationId as string, previousGenerationId: r.previousGenerationId, snapshotId: staged.snapshotId };
    });
  }

  /** Make the previous generation active again (core restorePrevious: committing → restored). */
  async rollback(expectedAccountId: string): Promise<{ ok: true; generationId: string; snapshotId: string } | { ok: false; rule: string }> {
    const revision = this.revision;
    const r = await this.exclusive(async () => {
      if (!(await lstatOrNull(this.paths.genHome))) {
        this.emit(RestoreEvent.parse({ type: 'failed', stage: 'committing', rule: 'restore.no-previous', rolledBack: false, at: this.at() }));
        return { ok: false as const, rule: 'restore.no-previous' };
      }
      // Read the previous snapshot before committing the swap so the caller can report the
      // profile that actually became active to its credential record and service heartbeat.
      const previous = (await readGenerationState(this.paths.genHome)).previousGenerationId;
      let snapshotId: string | null = null;
      if (previous) {
        try {
          const directory = generationDir(this.paths.genHome, previous);
          const meta = JSON.parse(await fs.promises.readFile(path.join(directory, 'generation.json'), 'utf8')) as { snapshotId?: unknown; accountId?: unknown };
          snapshotId = SnapshotId.parse(meta.snapshotId);
          const accountId = AccountId.parse(meta.accountId);
          const manifest = TreeManifest.parse(JSON.parse(await fs.promises.readFile(path.join(directory, 'tree', 'manifest.json'), 'utf8')));
          if (accountId !== expectedAccountId || manifest.accountId !== expectedAccountId) {
            this.emit(RestoreEvent.parse({ type: 'failed', stage: 'committing', rule: 'account.foreign', rolledBack: false, at: this.at() }));
            return { ok: false as const, rule: 'account.foreign' };
          }
        } catch {
          this.emit(RestoreEvent.parse({ type: 'failed', stage: 'committing', rule: 'restore.previous-missing', rolledBack: false, at: this.at() }));
          return { ok: false as const, rule: 'restore.previous-missing' };
        }
      }
      if (revision !== this.revision) return { ok: false as const, rule: 'restore.session-changed' };
      const res = await restorePrevious(this.paths.genHome, { onEvent: this.emit, now: this.opts.now });
      if (!res.ok) {
        const failed = res.events.find((e) => e.type === 'failed');
        return { ok: false as const, rule: (failed && failed.type === 'failed' && failed.rule) || 'restore.failed' };
      }
      return { ok: true as const, generationId: res.generationId as string, snapshotId: snapshotId as string };
    });
    return 'rolledBack' in r ? { ok: false, rule: r.rule } : r;
  }

  /**
   * "Sign out and remove": take account-owned setup off this machine. The pointer is replaced by
   * the profile as it was before the first restore (if there was none, the profile is left absent
   * and agency re-initializes it from its shipped template on next start). Generations, the stage and
   * our .npmrc go. A profile never touched by a restore is left as it is, minus our .npmrc.
   */
  async removeLocal(): Promise<{ profileReset: boolean }> {
    const r = await this.exclusive(async () => {
      let profileReset = false;
      if (await this.isAdopted()) {
        await fs.promises.unlink(this.paths.profileDir);
        if (await lstatOrNull(this.paths.localDir)) await fs.promises.rename(this.paths.localDir, this.paths.profileDir);
        profileReset = true;
      }
      const npmrc = path.join(this.paths.profileDir, '.npmrc');
      const text = await fs.promises.readFile(npmrc, 'utf8').catch(() => null);
      if (text !== null && text.startsWith(NPMRC_MARKER)) await fs.promises.rm(npmrc, { force: true });
      await fs.promises.rm(this.paths.genHome, { recursive: true, force: true });
      await fs.promises.rm(this.paths.stageRoot, { recursive: true, force: true });
      this.staged = null;
      return { profileReset };
    });
    if ('rolledBack' in r) throw new Error('restore busy');
    return r;
  }
}
