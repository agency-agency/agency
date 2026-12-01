// Donor: cordis-accounts@8072e55 (origin/main) packages/core/test/generations.test.ts.
// Changed: the guard, the helpers and the imports are the files beside this one (`core-guard.ts`, `core-helpers.ts`, `core-index.ts`, `../src/contracts-*.ts`); the rest is as written.
import './core-guard.ts';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newId } from '../src/contracts-ids.ts';
import { RestoreEvent } from '../src/contracts-restore-events.ts';
import {
  applyGeneration,
  fixtureSnapshot,
  GREETING_PLUGIN,
  INJECTION_POINTS,
  NEGATIVE_FIXTURES,
  readGenerationState,
  readPointer,
  readTreeDir,
  recover,
  restorePrevious,
  SimulatedCrash,
  stage,
} from './core-index.ts';
import type { InjectionPoint, NegativeFixture } from './core-index.ts';
import { hashDir, tmp } from './core-helpers.ts';

const acct = newId('acct');

async function setup() {
  const root = await tmp('gen');
  const home = path.join(root, 'home');
  const stageRoot = path.join(root, 'stage');
  await fs.promises.mkdir(home);
  return { root, home, stageRoot };
}

/** Stage + apply a clean snapshot; returns the generation id. */
async function applyClean(home: string, stageRoot: string, greeting: string) {
  const s = await stage(fixtureSnapshot('clean', { accountId: acct, greeting }), stageRoot, { home, expectedAccountId: acct });
  if (!s.ok) throw new Error('stage failed');
  const a = await applyGeneration(home, s.stageDir);
  if (!a.ok) throw new Error('apply failed');
  return a.generationId!;
}

async function activeGreeting(home: string): Promise<string> {
  return fs.promises.readFile(path.join(home, 'active', 'tree', 'profiles/web/cordis.patch.yml'), 'utf8');
}

const types = (evs: RestoreEvent[]) => evs.map((e) => e.type);
function expectContractEvents(evs: RestoreEvent[]) {
  for (const e of evs) expect(RestoreEvent.safeParse(e).success).toBe(true);
}

afterEach(() => vi.restoreAllMocks());

describe('stage', () => {
  it('emits checking → staging → ready with the plugin diff and writes a complete staged generation', async () => {
    const { home, stageRoot } = await setup();
    const seen: RestoreEvent[] = [];
    const snap = fixtureSnapshot('clean', { accountId: acct });
    const s = await stage(snap, stageRoot, { home, expectedAccountId: acct, onEvent: (e) => seen.push(e) });
    expect(s.ok).toBe(true);
    if (!s.ok) return;
    expect(types(seen)).toEqual(['checking', 'staging', 'ready']);
    expect(seen).toEqual(s.events);
    expectContractEvents(seen);
    const ready = seen[2] as Extract<RestoreEvent, { type: 'ready' }>;
    expect(ready.snapshotId).toBe(snap.id);
    expect(ready.generationId).toMatch(/^gen_/);
    expect(ready.diff.plugins.added).toEqual([`${GREETING_PLUGIN}@0.1.0`]);
    expect(await fs.promises.readdir(stageRoot)).toEqual([s.generationId]);
    const tree = await readTreeDir(path.join(s.stageDir, 'tree'));
    expect(tree.ok).toBe(true);
    expect(await fs.promises.readdir(home)).toEqual([]);
  });

  for (const [kind, rule] of Object.entries(NEGATIVE_FIXTURES) as Array<[NegativeFixture, string]>) {
    it(`refuses ${kind} before any mutation`, async () => {
      const { home, stageRoot } = await setup();
      await applyClean(home, stageRoot, 'kept');
      const before = await hashDir(home);
      const stageBefore = await hashDir(stageRoot);
      const s = await stage(fixtureSnapshot(kind, { accountId: acct }), stageRoot, { home, expectedAccountId: acct });
      expect(s.ok).toBe(false);
      if (s.ok) return;
      expect(types(s.events)).toEqual(['checking', 'failed']);
      const f = s.events[1] as Extract<RestoreEvent, { type: 'failed' }>;
      expect(f).toMatchObject({ stage: 'checking', rolledBack: false });
      expect(s.issues.map((i) => i.rule)).toContain(rule);
      expect(Object.keys(f).sort()).toEqual(expect.arrayContaining(['at', 'rolledBack', 'rule', 'stage', 'type']));
      expectContractEvents(s.events);
      expect(await hashDir(home)).toBe(before);
      expect(await hashDir(stageRoot)).toBe(stageBefore);
      expect(await activeGreeting(home)).toContain('kept');
    });
  }

  it('refuses a stage root inside a watched path', async () => {
    const { root, home } = await setup();
    const watched = path.join(root, 'dsh-home', 'profiles');
    await fs.promises.mkdir(watched, { recursive: true });
    const s = await stage(fixtureSnapshot('clean', { accountId: acct }), path.join(watched, 'stage'), { home, watchedPaths: [watched] });
    expect(s.ok).toBe(false);
    if (!s.ok) expect(s.issues).toEqual([{ rule: 'stage.watched-path' }]);
    expect(await fs.promises.readdir(watched)).toEqual([]);
    const s2 = await stage(fixtureSnapshot('clean', { accountId: acct }), path.join(home, 'generations', 'x'), { home });
    expect(s2.ok).toBe(false);
  });

  it('a staging write failure leaves no partial directory', async () => {
    const { home, stageRoot } = await setup();
    const s = await stage(fixtureSnapshot('clean', { accountId: acct }), stageRoot, { home, injectFailure: 'during-staging' });
    expect(s.ok).toBe(false);
    expect(s.events.at(-1)).toMatchObject({ type: 'failed', stage: 'staging', rule: 'inject.during-staging', rolledBack: true });
    expect(await fs.promises.readdir(stageRoot)).toEqual([]);
  });
});

describe('applyGeneration', () => {
  it('commits with exactly one pointer swap and retains the previous generation', async () => {
    const { home, stageRoot } = await setup();
    const g1 = await applyClean(home, stageRoot, 'first');
    const s = await stage(fixtureSnapshot('clean', { accountId: acct, greeting: 'second' }), stageRoot, { home });
    if (!s.ok) throw new Error('stage');
    expect(s.diff).toEqual({ changed: ['profiles/web/cordis.patch.yml'], plugins: { added: [], removed: [], changed: [] } });
    const rename = vi.spyOn(fs.promises, 'rename');
    const a = await applyGeneration(home, s.stageDir);
    const activeSwaps = rename.mock.calls.filter(([, to]) => path.resolve(String(to)) === path.join(home, 'active'));
    expect(activeSwaps).toHaveLength(1);
    expect(a.ok).toBe(true);
    expect(types(a.events)).toEqual(['committing', 'applied']);
    expect(a.events[1]).toMatchObject({ generationId: s.generationId, previousGenerationId: g1 });
    expectContractEvents(a.events);
    expect(a.receipt).toMatchObject({ ok: true, pointerSwaps: 1, activeGenerationId: s.generationId, previousGenerationId: g1 });
    expect(await readPointer(home, 'active')).toBe(s.generationId);
    expect(await readPointer(home, 'previous')).toBe(g1);
    expect(await activeGreeting(home)).toContain('second');
    expect((await fs.promises.lstat(path.join(home, 'active'))).isSymbolicLink()).toBe(true);
    const st = await readGenerationState(home);
    expect(st.generations.sort()).toEqual([g1, s.generationId].sort());
    expect(st.pending).toBeNull();
    expect(await fs.promises.readdir(stageRoot)).toEqual([]);
  });

  it('prunes generations older than previous', async () => {
    const { home, stageRoot } = await setup();
    await applyClean(home, stageRoot, 'a');
    const g2 = await applyClean(home, stageRoot, 'b');
    const g3 = await applyClean(home, stageRoot, 'c');
    expect((await readGenerationState(home)).generations.sort()).toEqual([g2, g3].sort());
  });

  for (const point of INJECTION_POINTS) {
    it(`an injected failure at ${point} keeps the old generation active`, async () => {
      const { home, stageRoot } = await setup();
      const g1 = await applyClean(home, stageRoot, 'old');
      const before = await hashDir(home);
      const s = await stage(fixtureSnapshot('clean', { accountId: acct, greeting: 'new' }), stageRoot, { home });
      if (!s.ok) throw new Error('stage');
      const a = await applyGeneration(home, s.stageDir, { injectFailure: point });
      expect(a.ok).toBe(false);
      const stageName = point.endsWith('install') ? 'install' : point.endsWith('boot') ? 'boot' : 'committing';
      expect(types(a.events)).toEqual(['committing', 'failed']);
      expect(a.events[1]).toMatchObject({ type: 'failed', stage: stageName, rule: `inject.${point}`, rolledBack: true });
      expectContractEvents(a.events);
      expect(await readPointer(home, 'active')).toBe(g1);
      expect(await activeGreeting(home)).toContain('old');
      expect(await hashDir(home)).toBe(before);
      // The staged generation is handed back so the host can retry.
      expect(await fs.promises.readdir(stageRoot)).toEqual([s.generationId]);
    });
  }

  it('install and boot hook failures roll back (install runs before the swap, boot after)', async () => {
    const { home, stageRoot } = await setup();
    const g1 = await applyClean(home, stageRoot, 'old');
    const s = await stage(fixtureSnapshot('clean', { accountId: acct, greeting: 'new' }), stageRoot, { home });
    if (!s.ok) throw new Error('stage');
    const seenActive: Array<string | null> = [];
    const install = vi.fn(async () => void seenActive.push(await readPointer(home, 'active')));
    const boot = vi.fn(async () => {
      seenActive.push(await readPointer(home, 'active'));
      throw new Error('boot exploded with details that must not leak');
    });
    const a = await applyGeneration(home, s.stageDir, { install, boot });
    expect(install).toHaveBeenCalledOnce();
    expect(seenActive).toEqual([g1, s.generationId]);
    expect(a.events.at(-1)).toEqual({ type: 'failed', stage: 'boot', rule: 'boot.failed', rolledBack: true, at: expect.any(String) });
    expect(JSON.stringify(a)).not.toContain('exploded');
    expect(await readPointer(home, 'active')).toBe(g1);
    expect(a.receipt.pointerSwaps).toBe(2);
  });

  it('a failed rollback is a distinct event and recover finishes it', async () => {
    const { home, stageRoot } = await setup();
    const g1 = await applyClean(home, stageRoot, 'old');
    const s = await stage(fixtureSnapshot('clean', { accountId: acct, greeting: 'new' }), stageRoot, { home });
    if (!s.ok) throw new Error('stage');
    const a = await applyGeneration(home, s.stageDir, { injectFailure: 'after-swap', injectRollbackFailure: true });
    expect(a.events.at(-1)).toMatchObject({ type: 'failed', stage: 'committing', rule: 'rollback.failed', rolledBack: false });
    expectContractEvents(a.events);
    expect((await readGenerationState(home)).pending).toMatchObject({ op: 'apply', phase: 'rolling-back' });
    // Further applies wait for recovery.
    const blocked = await applyGeneration(home, s.stageDir);
    expect(blocked.events.at(-1)).toMatchObject({ rule: expect.stringMatching(/journal\.pending|stage\.invalid/) });
    const r = await recover(home);
    expect(r).toMatchObject({ action: 'rolled-back', activeGenerationId: g1, found: { op: 'apply', phase: 'rolling-back' } });
    expect(await readPointer(home, 'active')).toBe(g1);
    expect((await readGenerationState(home)).pending).toBeNull();
  });

  it('refuses a staged directory that was tampered with after staging', async () => {
    const { home, stageRoot } = await setup();
    const s = await stage(fixtureSnapshot('clean', { accountId: acct }), stageRoot, { home });
    if (!s.ok) throw new Error('stage');
    await fs.promises.appendFile(path.join(s.stageDir, 'tree', 'profiles/web/cordis.patch.yml'), '# tampered\n');
    const a = await applyGeneration(home, s.stageDir);
    expect(a.events.at(-1)).toMatchObject({ type: 'failed', stage: 'committing', rule: expect.stringMatching(/^inventory\.(bytes|sha256)-mismatch$/), rolledBack: false });
    expect(await readPointer(home, 'active')).toBeNull();
  });
});

describe('recover', () => {
  for (const point of INJECTION_POINTS) {
    it(`after a simulated crash at ${point} reports the actual active generation`, async () => {
      const { home, stageRoot } = await setup();
      const g1 = await applyClean(home, stageRoot, 'old');
      const s = await stage(fixtureSnapshot('clean', { accountId: acct, greeting: 'new' }), stageRoot, { home });
      if (!s.ok) throw new Error('stage');
      await expect(applyGeneration(home, s.stageDir, { injectCrash: point as InjectionPoint })).rejects.toBeInstanceOf(SimulatedCrash);
      const onDisk = await readPointer(home, 'active');
      const r = await recover(home);
      expectContractEvents(r.events);
      expect(r.found?.op).toBe('apply');
      expect(r.activeGenerationId).toBe(await readPointer(home, 'active'));
      const swapped = ['after-swap', 'before-boot', 'after-boot'].includes(point);
      expect(onDisk).toBe(swapped ? s.generationId : g1);
      if (swapped) {
        expect(r).toMatchObject({ action: 'rolled-forward', activeGenerationId: s.generationId, previousGenerationId: g1 });
      } else {
        expect(r).toMatchObject({ action: 'rolled-back', activeGenerationId: g1 });
        expect((await readGenerationState(home)).generations).toEqual([g1]);
      }
      expect((await readGenerationState(home)).pending).toBeNull();
      expect((await fs.promises.readdir(home)).filter((n) => n.startsWith('.'))).toEqual([]);
      // A second recover is a no-op.
      expect((await recover(home)).action).toBe('none');
    });
  }

  it('reports nothing on a fresh home and removes stray temporary pointers', async () => {
    const { home } = await setup();
    await fs.promises.symlink('generations/gen_aaaaaaaaaaaaaaaaaaaaaa', path.join(home, '.active.next-abcdef'));
    expect(await recover(home)).toMatchObject({ action: 'none', activeGenerationId: null, found: null });
    expect(await fs.promises.readdir(home)).toEqual([]);
  });
});

describe('restorePrevious', () => {
  it('swaps back to the previous generation and emits committing → restored', async () => {
    const { home, stageRoot } = await setup();
    const g1 = await applyClean(home, stageRoot, 'first');
    const g2 = await applyClean(home, stageRoot, 'second');
    const r = await restorePrevious(home);
    expect(types(r.events)).toEqual(['committing', 'restored']);
    expectContractEvents(r.events);
    expect(r).toMatchObject({ ok: true, generationId: g1, activeGenerationId: g1, previousGenerationId: g2 });
    expect(await activeGreeting(home)).toContain('first');
    expect(await readPointer(home, 'previous')).toBe(g2);
  });

  it('refuses when there is no previous generation', async () => {
    const { home, stageRoot } = await setup();
    await applyClean(home, stageRoot, 'only');
    const r = await restorePrevious(home);
    expect(r.ok).toBe(false);
    expect(r.events).toEqual([{ type: 'failed', stage: 'committing', rule: 'restore.no-previous', rolledBack: false, at: expect.any(String) }]);
  });

  it('recover after a crash mid-restore reports the actual active generation', async () => {
    for (const point of ['before-swap', 'after-swap'] as const) {
      const { home, stageRoot } = await setup();
      const g1 = await applyClean(home, stageRoot, 'first');
      const g2 = await applyClean(home, stageRoot, 'second');
      await expect(restorePrevious(home, { injectCrash: point })).rejects.toBeInstanceOf(SimulatedCrash);
      const r = await recover(home);
      expect(r.activeGenerationId).toBe(point === 'after-swap' ? g1 : g2);
      expect(r.activeGenerationId).toBe(await readPointer(home, 'active'));
    }
  });
});
