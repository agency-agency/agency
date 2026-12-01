// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/restore-safety.test.ts.
// Changed: the contracts and the core's fixtures are the files beside this one; the engine's options are `agencyHome` and `agencyCommand`; the rest is as written.
// Bounded closeout scrutiny: preserve ready work on refusal and recover the host's
// first-adoption pointer, in addition to core's generation pointer.
import { newId } from '../src/contracts-ids.ts';
import { applyGeneration, fixtureSnapshot, readPointer, SimulatedCrash } from './core-index.ts';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RestoreEngine } from '../src/restore.ts';
import { snapshotDir, tmpHome } from './helpers.ts';

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true }); });

function rig() {
  const home = tmpHome('web');
  homes.push(home);
  const accountId = newId('acct');
  const engine = new RestoreEngine({ agencyHome: home, profile: 'web', agencyCommand: 'fixture-only', registryScope: '@cordis-accounts', runInstall: async () => 0, onEvent: () => undefined });
  return { home, accountId, engine };
}

describe('restore safety scrutiny', () => {
  it.each(['canary', 'link-dep'] as const)('a refused %s preserves an earlier ready restore and every on-disk byte', async (kind) => {
    const { home, accountId, engine } = rig();
    const clean = fixtureSnapshot('clean', { accountId, greeting: 'Ready preference' });
    expect((await engine.check(clean, accountId)).ok).toBe(true);
    const staged = engine.staged;
    const before = snapshotDir(home);
    expect((await engine.check(fixtureSnapshot(kind, { accountId }), accountId)).ok).toBe(false);
    expect(engine.staged).toBe(staged);
    expect(snapshotDir(home)).toEqual(before);
    expect((await engine.apply({ expectedAccountId: accountId })).ok).toBe(true);
    expect(fs.readFileSync(path.join(engine.paths.profileDir, 'cordis.patch.yml'), 'utf8')).toContain('Ready preference');
  });

  it.each(['before-adoption', 'local-moved', 'pointer-created'] as const)('recovers a committed first generation after a crash with %s', async (point) => {
    const { home, accountId, engine } = rig();
    fs.writeFileSync(path.join(engine.paths.profileDir, 'local-only.txt'), 'Kept machine data');
    const original = snapshotDir(engine.paths.profileDir);
    const clean = fixtureSnapshot('clean', { accountId, greeting: 'Recovered preference' });
    expect((await engine.check(clean, accountId)).ok).toBe(true);
    const staged = engine.staged!;
    // Core's active rename is the durable commit point. Simulate a kill before the
    // host boot hook, then the two filesystem boundaries inside first adoption.
    await expect(applyGeneration(engine.paths.genHome, staged.stageDir, { injectCrash: 'after-swap' })).rejects.toBeInstanceOf(SimulatedCrash);
    if (point !== 'before-adoption') {
      fs.mkdirSync(path.dirname(engine.paths.localDir), { recursive: true });
      fs.renameSync(engine.paths.profileDir, engine.paths.localDir);
    }
    if (point === 'pointer-created') fs.symlinkSync(engine.paths.pointerTarget, engine.paths.profileDir);
    const restarted = new RestoreEngine(engine.opts);
    await restarted.recoverOnStart();
    expect(await restarted.isAdopted()).toBe(true);
    expect(await readPointer(restarted.paths.genHome, 'active')).toBe(staged.generationId);
    expect(fs.readFileSync(path.join(restarted.paths.profileDir, 'cordis.patch.yml'), 'utf8')).toContain('Recovered preference');
    expect(snapshotDir(restarted.paths.localDir)).toEqual(original);
    expect((await restarted.generationState()).pending).toBeNull();
    await restarted.removeLocal();
    expect(snapshotDir(path.join(home, 'profiles/web'))).toEqual(original);
  });

  it('restores the original profile if a kill interrupts undoing first adoption after core rolled back', async () => {
    const { accountId, engine } = rig();
    const original = snapshotDir(engine.paths.profileDir);
    expect((await engine.check(fixtureSnapshot('clean', { accountId }), accountId)).ok).toBe(true);
    const staged = engine.staged!;
    const result = await applyGeneration(engine.paths.genHome, staged.stageDir, {
      boot: async () => {
        fs.mkdirSync(path.dirname(engine.paths.localDir), { recursive: true });
        fs.renameSync(engine.paths.profileDir, engine.paths.localDir);
        fs.symlinkSync(engine.paths.pointerTarget, engine.paths.profileDir);
        throw new Error('fixture boot failure');
      },
    });
    expect(result.ok).toBe(false);
    expect(await readPointer(engine.paths.genHome, 'active')).toBeNull();
    const restarted = new RestoreEngine(engine.opts);
    await restarted.recoverOnStart();
    expect(fs.lstatSync(restarted.paths.profileDir).isDirectory()).toBe(true);
    expect(snapshotDir(restarted.paths.profileDir)).toEqual(original);
    expect(fs.existsSync(restarted.paths.localDir)).toBe(false);
  });
});
