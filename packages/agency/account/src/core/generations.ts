// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/generations.ts.
// Changed: the imports of `@cordis-accounts/contracts` point at the contracts files beside `core/` (the rest is as written).
// Generations under an explicit `home`:
//
//   <home>/generations/<gen_…>/generation.json   metadata (snapshot id, account id, staged at)
//   <home>/generations/<gen_…>/tree/             the complete accounts-tree/0 tree
//   <home>/active    -> generations/<gen_…>      symlink, replaced by one atomic rename
//   <home>/previous  -> generations/<gen_…>      symlink to the generation active before it
//   <home>/journal.json                          durable intent while a transaction is open
//
// Staging happens under a separate explicit `stageRoot` (outside watched paths) and the staged
// directory is moved into `generations/` by rename. Nothing here reads HOME or DSH_HOME.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { GenerationId, newId, SnapshotId } from '../contracts-ids.ts';
import type { RestoreEvent } from '../contracts-restore-events.ts';
import type { Issue } from './issues.ts';
import { createEmitter } from './events.ts';
import type { EventSink } from './events.ts';
import { diffTrees } from './diff.ts';
import type { TreeDiff } from './diff.ts';
import { checkTree } from './validate.ts';
import type { Tree } from './tree.ts';
import { readTreeDir, sha256Hex, treeFromSnapshot, writeTreeDir } from './tree.ts';

export const GENERATION_SCHEMA = 'accounts-generation/0' as const;

export interface GenerationMeta {
  schema: typeof GENERATION_SCHEMA;
  generationId: string;
  snapshotId: string;
  accountId: string;
  manifestSha256: string;
  stagedAt: string;
}

export const INJECTION_POINTS = [
  'before-move',
  'after-move',
  'before-install',
  'after-install',
  'before-swap',
  'after-swap',
  'before-boot',
  'after-boot',
] as const;
export type InjectionPoint = (typeof INJECTION_POINTS)[number];

/** Thrown by `injectCrash`: stops the transaction where it stands, with no rollback (a simulated kill). */
export class SimulatedCrash extends Error {
  readonly point: string;
  constructor(point: string) {
    super(`simulated crash at ${point}`);
    this.name = 'SimulatedCrash';
    this.point = point;
  }
}

type FailureStage = 'checking' | 'staging' | 'ready' | 'committing' | 'install' | 'boot';

class StepFailure extends Error {
  readonly stage: FailureStage;
  readonly rule: string;
  constructor(stage: FailureStage, rule: string) {
    super(rule);
    this.stage = stage;
    this.rule = rule;
  }
}

interface Journal {
  op: 'apply' | 'restore';
  generationId: string;
  previousGenerationId: string | null;
  phase: 'begin' | 'moved' | 'installed' | 'swapping' | 'swapped' | 'rolling-back';
  stageDir?: string;
}

const JOURNAL = 'journal.json';
const GEN_TARGET = /^generations\/(gen_[A-Za-z0-9]{16,40})$/;

// ---------------------------------------------------------------- fs helpers

async function fsyncDir(dir: string): Promise<void> {
  let fh: fs.promises.FileHandle | undefined;
  try {
    fh = await fs.promises.open(dir, 'r');
    await fh.sync();
  } catch {
    // Some platforms cannot fsync a directory; the rename is still atomic.
  } finally {
    await fh?.close();
  }
}

async function writeFileDurable(file: string, data: string): Promise<void> {
  const tmp = `${path.dirname(file)}/.${path.basename(file)}.tmp-${randomBytes(6).toString('hex')}`;
  const fh = await fs.promises.open(tmp, 'wx');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.promises.rename(tmp, file);
  await fsyncDir(path.dirname(file));
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.promises.lstat(p);
    return true;
  } catch {
    return false;
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolves as much of `p` as exists through realpath, keeping the missing tail. */
async function realish(p: string): Promise<string> {
  const abs = path.resolve(p);
  const tail: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(await fs.promises.realpath(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

// ---------------------------------------------------------------- pointers and journal

/** Reads `<home>/<name>` (active|previous). Null when absent; throws on a malformed pointer. */
export async function readPointer(home: string, name: 'active' | 'previous'): Promise<string | null> {
  let target: string;
  try {
    target = await fs.promises.readlink(path.join(home, name));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  const m = GEN_TARGET.exec(target);
  if (!m) throw new Error(`malformed ${name} pointer`);
  return m[1];
}

/** Points `<home>/<name>` at a generation with one rename of a fresh symlink (same directory). */
async function swapPointer(home: string, name: 'active' | 'previous', generationId: string | null): Promise<void> {
  const dest = path.join(home, name);
  if (generationId === null) {
    await fs.promises.rm(dest, { force: true });
  } else {
    const tmp = path.join(home, `.${name}.next-${randomBytes(6).toString('hex')}`);
    await fs.promises.symlink(`generations/${generationId}`, tmp);
    await fs.promises.rename(tmp, dest);
  }
  await fsyncDir(home);
}

async function readJournal(home: string): Promise<Journal | null> {
  try {
    return JSON.parse(await fs.promises.readFile(path.join(home, JOURNAL), 'utf8')) as Journal;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
async function writeJournal(home: string, j: Journal): Promise<void> {
  await writeFileDurable(path.join(home, JOURNAL), JSON.stringify(j) + '\n');
}
async function clearJournal(home: string): Promise<void> {
  await fs.promises.rm(path.join(home, JOURNAL), { force: true });
  await fsyncDir(home);
}

export function generationDir(home: string, generationId: string): string {
  return path.join(home, 'generations', generationId);
}

/** The tree directory of the active generation (through the `active` pointer). */
export function activeTreeDir(home: string): string {
  return path.join(home, 'active', 'tree');
}

export interface GenerationState {
  activeGenerationId: string | null;
  previousGenerationId: string | null;
  pending: { op: 'apply' | 'restore'; generationId: string; phase: string } | null;
  generations: string[];
}

/** Reads the pointers, the journal and the generation directories. No mutation. */
export async function readGenerationState(home: string): Promise<GenerationState> {
  const j = await readJournal(home);
  let generations: string[] = [];
  try {
    generations = (await fs.promises.readdir(path.join(home, 'generations'))).filter((n) => GenerationId.safeParse(n).success).sort();
  } catch {
    generations = [];
  }
  return {
    activeGenerationId: await readPointer(home, 'active'),
    previousGenerationId: await readPointer(home, 'previous'),
    pending: j ? { op: j.op, generationId: j.generationId, phase: j.phase } : null,
    generations,
  };
}

async function prune(home: string): Promise<void> {
  const keep = new Set([await readPointer(home, 'active'), await readPointer(home, 'previous')].filter(Boolean));
  const dir = path.join(home, 'generations');
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return;
  }
  for (const n of names) if (!keep.has(n)) await fs.promises.rm(path.join(dir, n), { recursive: true, force: true });
}

async function readMeta(dir: string): Promise<GenerationMeta | null> {
  try {
    const m = JSON.parse(await fs.promises.readFile(path.join(dir, 'generation.json'), 'utf8')) as GenerationMeta;
    if (m.schema !== GENERATION_SCHEMA || !GenerationId.safeParse(m.generationId).success || !SnapshotId.safeParse(m.snapshotId).success) {
      return null;
    }
    return m;
  } catch {
    return null;
  }
}

async function readActiveTree(home: string): Promise<Tree | null> {
  const active = await readPointer(home, 'active').catch(() => null);
  if (!active) return null;
  const r = await readTreeDir(path.join(generationDir(home, active), 'tree')).catch(() => null);
  return r && r.ok ? r.tree : null;
}

// ---------------------------------------------------------------- stage

export interface SnapshotLike {
  id: string;
  manifest: unknown;
  files: unknown;
}

export interface StageOptions {
  /** Generations home: when given, the `ready` diff is against its active generation. */
  home?: string;
  /** Refuse a manifest for another account (`account.foreign`). */
  expectedAccountId?: string;
  /** Directories the running host watches (e.g. `$DSH_HOME/profiles`); stageRoot may not be inside one. */
  watchedPaths?: string[];
  /** Test hook: fail while writing the staged tree. */
  injectFailure?: 'during-staging';
  onEvent?: EventSink;
  now?: () => Date;
}

export type StageResult =
  | { ok: true; generationId: string; stageDir: string; diff: TreeDiff; events: RestoreEvent[] }
  | { ok: false; issues: Issue[]; events: RestoreEvent[] };

/**
 * Checks a snapshot (validate + lint) and, only if it passes, writes it as a complete staged
 * generation `<stageRoot>/<gen_…>/` (written to a hidden `.partial` sibling, then renamed).
 * Events: checking → staging → ready, or failed{stage:'checking'|'staging'}. A refused snapshot
 * creates nothing on disk.
 */
export async function stage(snapshot: SnapshotLike, stageRoot: string, opts: StageOptions = {}): Promise<StageResult> {
  const em = createEmitter(opts.onEvent, opts.now);
  const refuse = (stage: FailureStage, issues: Issue[], rolledBack = false): StageResult => {
    em.emit({ type: 'failed', stage, rule: issues[0].rule, ...(issues[0].path ? { path: issues[0].path } : {}), rolledBack });
    return { ok: false, issues, events: em.events };
  };
  if (!SnapshotId.safeParse(snapshot?.id).success) return refuse('checking', [{ rule: 'snapshot.id-invalid' }]);
  const snapshotId = snapshot.id;
  em.emit({ type: 'checking', snapshotId });

  const root = await realish(stageRoot);
  const watched = [...(opts.watchedPaths ?? [])];
  if (opts.home) watched.push(path.join(opts.home, 'active'), path.join(opts.home, 'generations'));
  for (const w of watched) {
    if (isInside(await realish(w), root)) return refuse('checking', [{ rule: 'stage.watched-path' }]);
  }

  const decoded = treeFromSnapshot(snapshot);
  if (!decoded.ok) return refuse('checking', decoded.issues);
  const checked = checkTree(decoded.tree, { expectedAccountId: opts.expectedAccountId });
  if (!checked.ok) return refuse('checking', checked.issues);

  const generationId = newId('gen');
  em.emit({ type: 'staging', snapshotId, generationId });
  const partial = path.join(root, `.${generationId}.partial`);
  const stageDir = path.join(root, generationId);
  try {
    await fs.promises.mkdir(root, { recursive: true });
    await fs.promises.mkdir(partial);
    const meta: GenerationMeta = {
      schema: GENERATION_SCHEMA,
      generationId,
      snapshotId,
      accountId: checked.manifest.accountId,
      manifestSha256: sha256Hex(Buffer.from(JSON.stringify(checked.manifest))),
      stagedAt: (opts.now?.() ?? new Date()).toISOString(),
    };
    await writeTreeDir(path.join(partial, 'tree'), { manifest: checked.manifest, files: decoded.tree.files });
    if (opts.injectFailure === 'during-staging') throw new StepFailure('staging', 'inject.during-staging');
    await writeFileDurable(path.join(partial, 'generation.json'), JSON.stringify(meta, null, 2) + '\n');
    await fs.promises.rename(partial, stageDir);
    await fsyncDir(root);
  } catch (e) {
    const rule = e instanceof StepFailure ? e.rule : 'stage.write-failed';
    let cleaned = true;
    await fs.promises.rm(partial, { recursive: true, force: true }).catch(() => (cleaned = false));
    return refuse('staging', [{ rule }], cleaned);
  }

  const diff = diffTrees(opts.home ? await readActiveTree(opts.home) : null, decoded.tree);
  em.emit({ type: 'ready', snapshotId, generationId, diff });
  return { ok: true, generationId, stageDir, diff, events: em.events };
}

// ---------------------------------------------------------------- apply

export interface HookContext {
  home: string;
  generationId: string;
  /** `<home>/generations/<id>/tree` */
  treeDir: string;
}

export interface ApplyOptions {
  /** Fail (with rollback) at this point. */
  injectFailure?: InjectionPoint;
  /** Make the rollback itself fail, leaving the journal for `recover`. */
  injectRollbackFailure?: boolean;
  /** Throw `SimulatedCrash` at this point with no rollback, as if the process were killed. */
  injectCrash?: InjectionPoint;
  /** Runs on the new generation before the pointer swap (e.g. `dsh plugin install --frozen-lockfile`). */
  install?: (ctx: HookContext) => Promise<void>;
  /** Runs after the pointer swap; a failure swaps back. */
  boot?: (ctx: HookContext) => Promise<void>;
  /** Defaults to the account id in the staged generation's metadata. */
  expectedAccountId?: string;
  onEvent?: EventSink;
  now?: () => Date;
}

export interface ApplyReceipt {
  schema: 'accounts-apply-receipt/0';
  ok: boolean;
  generationId: string | null;
  snapshotId: string | null;
  previousGenerationId: string | null;
  activeGenerationId: string | null;
  pointerSwaps: number;
  rule?: string;
  rolledBack?: boolean;
  events: number;
}

export type ApplyResult = {
  ok: boolean;
  generationId: string | null;
  previousGenerationId: string | null;
  activeGenerationId: string | null;
  events: RestoreEvent[];
  receipt: ApplyReceipt;
};

function pointStage(p: InjectionPoint): FailureStage {
  if (p.endsWith('-install')) return 'install';
  if (p.endsWith('-boot')) return 'boot';
  return 'committing';
}

async function moveDir(from: string, to: string): Promise<void> {
  try {
    await fs.promises.rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    // Different filesystem: copy into a hidden sibling of the destination, then rename there.
    const tmp = `${path.dirname(to)}/.${path.basename(to)}.partial`;
    await fs.promises.cp(from, tmp, { recursive: true, verbatimSymlinks: true });
    await fs.promises.rename(tmp, to);
    await fs.promises.rm(from, { recursive: true, force: true });
  }
}

/**
 * Commits a staged generation: re-verifies it, moves it into `generations/`, runs `install`,
 * swaps `active` with one rename, runs `boot`, then retargets `previous` and prunes older
 * generations. Events: committing → applied, or failed{rolledBack:true}; a rollback that itself
 * fails is a distinct failed{rule:'rollback.failed', rolledBack:false} and leaves the journal.
 */
export async function applyGeneration(home: string, stageDir: string, opts: ApplyOptions = {}): Promise<ApplyResult> {
  const em = createEmitter(opts.onEvent, opts.now);
  let swaps = 0;
  const finish = async (
    ok: boolean,
    generationId: string | null,
    snapshotId: string | null,
    previousGenerationId: string | null,
    extra: { rule?: string; rolledBack?: boolean } = {},
  ): Promise<ApplyResult> => {
    const activeGenerationId = await readPointer(home, 'active').catch(() => null);
    return {
      ok,
      generationId,
      previousGenerationId,
      activeGenerationId,
      events: em.events,
      receipt: {
        schema: 'accounts-apply-receipt/0',
        ok,
        generationId,
        snapshotId,
        previousGenerationId,
        activeGenerationId,
        pointerSwaps: swaps,
        ...extra,
        events: em.events.length,
      },
    };
  };
  const refuseEarly = async (rule: string, issuePath?: string, generationId: string | null = null, snapshotId: string | null = null) => {
    em.emit({ type: 'failed', stage: 'committing', rule, ...(issuePath ? { path: issuePath } : {}), rolledBack: false });
    return finish(false, generationId, snapshotId, null, { rule, rolledBack: false });
  };

  const meta = await readMeta(stageDir);
  if (!meta || path.basename(stageDir) !== meta.generationId) return refuseEarly('stage.invalid');
  const { generationId, snapshotId } = meta;
  em.emit({ type: 'committing', generationId });

  await fs.promises.mkdir(path.join(home, 'generations'), { recursive: true });
  if (await readJournal(home)) return refuseEarly('journal.pending', undefined, generationId, snapshotId);
  const read = await readTreeDir(path.join(stageDir, 'tree'));
  if (!read.ok) return refuseEarly(read.issues[0].rule, read.issues[0].path, generationId, snapshotId);
  const checked = checkTree(read.tree, { expectedAccountId: opts.expectedAccountId ?? meta.accountId });
  if (!checked.ok) return refuseEarly(checked.issues[0].rule, checked.issues[0].path, generationId, snapshotId);
  if (sha256Hex(Buffer.from(JSON.stringify(checked.manifest))) !== meta.manifestSha256) {
    return refuseEarly('stage.manifest-changed', 'manifest.json', generationId, snapshotId);
  }
  const previousGenerationId = await readPointer(home, 'active');
  if (previousGenerationId === generationId) return refuseEarly('generation.already-active', undefined, generationId, snapshotId);
  const dest = generationDir(home, generationId);
  if (await exists(dest)) return refuseEarly('generation.exists', undefined, generationId, snapshotId);

  const ctx: HookContext = { home, generationId, treeDir: path.join(dest, 'tree') };
  const journal: Journal = { op: 'apply', generationId, previousGenerationId, phase: 'begin', stageDir: path.resolve(stageDir) };
  const point = (p: InjectionPoint) => {
    if (opts.injectCrash === p) throw new SimulatedCrash(p);
    if (opts.injectFailure === p) throw new StepFailure(pointStage(p), `inject.${p}`);
  };
  let moved = false;
  try {
    await writeJournal(home, journal);
    point('before-move');
    await moveDir(stageDir, dest);
    moved = true;
    await fsyncDir(path.join(home, 'generations'));
    await writeJournal(home, { ...journal, phase: 'moved' });
    point('after-move');

    point('before-install');
    if (opts.install) {
      try {
        await opts.install(ctx);
      } catch {
        throw new StepFailure('install', 'install.failed');
      }
    }
    point('after-install');
    await writeJournal(home, { ...journal, phase: 'installed' });

    await writeJournal(home, { ...journal, phase: 'swapping' });
    point('before-swap');
    await swapPointer(home, 'active', generationId);
    swaps++;
    await writeJournal(home, { ...journal, phase: 'swapped' });
    point('after-swap');

    point('before-boot');
    if (opts.boot) {
      try {
        await opts.boot(ctx);
      } catch {
        throw new StepFailure('boot', 'boot.failed');
      }
    }
    point('after-boot');

    await swapPointer(home, 'previous', previousGenerationId);
    await clearJournal(home);
    await prune(home);
  } catch (e) {
    if (e instanceof SimulatedCrash) throw e;
    const stage: FailureStage = e instanceof StepFailure ? e.stage : 'committing';
    const rule = e instanceof StepFailure ? e.rule : 'commit.io-error';
    try {
      await writeJournal(home, { ...journal, phase: 'rolling-back' });
      if (opts.injectRollbackFailure) throw new Error('injected rollback failure');
      if ((await readPointer(home, 'active')) !== previousGenerationId) {
        await swapPointer(home, 'active', previousGenerationId);
        swaps++;
      }
      if (moved) await moveDir(dest, stageDir).catch(() => fs.promises.rm(dest, { recursive: true, force: true }));
      await clearJournal(home);
    } catch {
      em.emit({ type: 'failed', stage, rule: 'rollback.failed', rolledBack: false });
      return finish(false, generationId, snapshotId, previousGenerationId, { rule: 'rollback.failed', rolledBack: false });
    }
    em.emit({ type: 'failed', stage, rule, rolledBack: true });
    return finish(false, generationId, snapshotId, previousGenerationId, { rule, rolledBack: true });
  }
  em.emit({ type: 'applied', generationId, previousGenerationId });
  return finish(true, generationId, snapshotId, previousGenerationId);
}

// ---------------------------------------------------------------- restore previous

export interface RestoreOptions {
  onEvent?: EventSink;
  now?: () => Date;
  /** Throw `SimulatedCrash` before or after the swap, with no cleanup. */
  injectCrash?: 'before-swap' | 'after-swap';
}

export interface RestoreResult {
  ok: boolean;
  generationId: string | null;
  previousGenerationId: string | null;
  activeGenerationId: string | null;
  events: RestoreEvent[];
}

/**
 * Makes the `previous` generation active again (one rename) and the formerly active one
 * `previous`. Events: committing → restored, or failed{stage:'committing'}.
 */
export async function restorePrevious(home: string, opts: RestoreOptions = {}): Promise<RestoreResult> {
  const em = createEmitter(opts.onEvent, opts.now);
  const fail = async (rule: string): Promise<RestoreResult> => {
    em.emit({ type: 'failed', stage: 'committing', rule, rolledBack: false });
    const active = await readPointer(home, 'active').catch(() => null);
    return { ok: false, generationId: null, previousGenerationId: null, activeGenerationId: active, events: em.events };
  };
  if (await readJournal(home)) return fail('journal.pending');
  const active = await readPointer(home, 'active');
  const prev = await readPointer(home, 'previous');
  if (!prev) return fail('restore.no-previous');
  if (!(await readMeta(generationDir(home, prev)))) return fail('restore.previous-missing');
  em.emit({ type: 'committing', generationId: prev });
  await writeJournal(home, { op: 'restore', generationId: prev, previousGenerationId: active, phase: 'swapping' });
  if (opts.injectCrash === 'before-swap') throw new SimulatedCrash('before-swap');
  await swapPointer(home, 'active', prev);
  if (opts.injectCrash === 'after-swap') throw new SimulatedCrash('after-swap');
  await swapPointer(home, 'previous', active);
  await clearJournal(home);
  em.emit({ type: 'restored', generationId: prev });
  return { ok: true, generationId: prev, previousGenerationId: active, activeGenerationId: prev, events: em.events };
}

// ---------------------------------------------------------------- recover

export interface RecoverResult {
  /** Read back from the `active` pointer after recovery. */
  activeGenerationId: string | null;
  previousGenerationId: string | null;
  action: 'none' | 'rolled-forward' | 'rolled-back';
  /** The journal found, if any (op and phase only). */
  found: { op: 'apply' | 'restore'; phase: string } | null;
  events: RestoreEvent[];
}

/**
 * Restart recovery from durable evidence (journal + pointers). The pointer swap is the commit
 * point: if the journal says the swap was under way and `active` already names the new
 * generation, the transaction is rolled forward; otherwise it is rolled back. Stray temporary
 * pointers are removed. The result reports the generation `active` actually names.
 */
export async function recover(home: string, opts: { onEvent?: EventSink; now?: () => Date } = {}): Promise<RecoverResult> {
  const em = createEmitter(opts.onEvent, opts.now);
  try {
    for (const n of await fs.promises.readdir(home)) {
      if (/^\.(active|previous)\.next-[0-9a-f]+$/.test(n) || /^\.journal\.json\.tmp-[0-9a-f]+$/.test(n)) {
        await fs.promises.rm(path.join(home, n), { force: true });
      }
    }
  } catch {
    // No home yet: nothing to recover.
  }
  const j = await readJournal(home).catch(() => null);
  let action: RecoverResult['action'] = 'none';
  if (j) {
    const active = await readPointer(home, 'active');
    if (j.op === 'apply') {
      if ((j.phase === 'swapping' || j.phase === 'swapped') && active === j.generationId) {
        await swapPointer(home, 'previous', j.previousGenerationId);
        action = 'rolled-forward';
      } else {
        if (active !== j.previousGenerationId) {
          await swapPointer(home, 'active', j.previousGenerationId);
          if (j.previousGenerationId) em.emit({ type: 'restored', generationId: j.previousGenerationId });
        }
        if (j.generationId !== j.previousGenerationId) {
          const dir = generationDir(home, j.generationId);
          if (j.stageDir && !(await exists(j.stageDir)) && (await exists(dir))) {
            await moveDir(dir, j.stageDir).catch(() => fs.promises.rm(dir, { recursive: true, force: true }));
          } else {
            await fs.promises.rm(dir, { recursive: true, force: true });
          }
        }
        action = 'rolled-back';
      }
    } else {
      if (active === j.generationId) {
        await swapPointer(home, 'previous', j.previousGenerationId);
        action = 'rolled-forward';
        em.emit({ type: 'restored', generationId: j.generationId });
      } else {
        action = 'rolled-back';
      }
    }
    await clearJournal(home);
    if (action === 'rolled-forward') await prune(home);
  }
  return {
    activeGenerationId: await readPointer(home, 'active').catch(() => null),
    previousGenerationId: await readPointer(home, 'previous').catch(() => null),
    action,
    found: j ? { op: j.op, phase: j.phase } : null,
    events: em.events,
  };
}
