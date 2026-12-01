// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/restore-account-isolation.test.ts.
// Changed: the core's fixtures come from ./core-index.ts, the fake context is made without a web server (helpers.ts) and for the profile `web`, the plugin is given `agencyCommand` (the donor's default was found from the running dsh), the version is this build's, the stage test compares the rename target with the stage root resolved through realpath (a symlinked temp folder, as on macOS); the rest is as written.
// Account-switch regressions at the real host/restore boundary. The two account services are
// synthetic HTTP fixtures; installs are gated callbacks so race ordering is deterministic.
import { fixtureSnapshot, readPointer } from './core-index.ts';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPlugin } from '../src/plugin.ts';
import { AccountHost } from '../src/host.ts';
import { restorePaths, type InstallInvocation } from '../src/restore.ts';
import { CREDENTIAL_KEY } from '../src/state.ts';
import { ServiceError } from '../src/service-client.ts';
import { fakeCtx, fakeService, snapshotDir, tmpHome, until, type FakeService } from './helpers.ts';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

function gate() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
}

async function rig() {
  const home = tmpHome('web');
  const a = await fakeService({ displayName: 'Account A Fixture' });
  const b = await fakeService({ displayName: 'Account B Fixture' });
  const ctx = fakeCtx({ home, profile: 'web' });
  const installs: InstallInvocation[] = [];
  let installGate: ReturnType<typeof gate> | null = null;
  let host!: AccountHost;
  createPlugin({
    onHost: (value) => { host = value; },
    sleep: async (_ms, signal) => {
      await new Promise((resolve) => setTimeout(resolve, 2));
      signal.throwIfAborted();
    },
    runInstall: async (invocation) => {
      installs.push(invocation);
      await installGate?.pending;
      return 0;
    },
  })(ctx, { serviceUrl: a.url, heartbeatMs: 0, hostVersion: '0.2.3', agencyCommand: 'agency' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  cleanup.push(async () => {
    await ctx.dispose();
    await a.close();
    await b.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  async function signIn(service: FakeService) {
    host.service.opts.baseUrl = service.url;
    const started = await host.startSignIn();
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('fixture sign-in failed');
    service.approve(started.userCode);
    await until(() => host.state.state === 'device-registered');
    expect(host.state.account?.id).toBe(service.accountId);
  }
  function snapshot(service: FakeService, greeting: string) {
    const result = fixtureSnapshot('clean', { accountId: service.accountId, greeting });
    service.snapshots.set(result.id, result);
    service.head = result.id;
    return result;
  }
  return { host, ctx, home, a, b, installs, signIn, snapshot, paths: restorePaths(home, 'web'), pauseInstall: () => (installGate = gate()) };
}

describe('restore ownership across sign-out and account changes', () => {
  it('does not reactivate a captured startup credential after sign-out deletes it', async () => {
    const r = await rig();
    await r.signIn(r.a);
    const captured = r.ctx.records.get(CREDENTIAL_KEY);
    const delayed = gate();
    let reading = false;
    vi.spyOn(r.ctx.credentials, 'readRecord').mockImplementationOnce(async () => {
      reading = true;
      await delayed.pending;
      return captured;
    });
    const startingHost = new AccountHost(r.host.opts);
    cleanup.push(() => startingHost.dispose());
    const starting = startingHost.start();
    await until(() => reading);
    await startingHost.signOut('keep');
    const serviceCalls = r.a.log.length;
    delayed.release();
    await starting;
    expect(startingHost.state).toMatchObject({ state: 'signed-out', account: null, device: null });
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    expect(r.a.log).toHaveLength(serviceCalls);
  });

  it('shares concurrent sign-in starts while the device-code request is pending', async () => {
    const r = await rig();
    const delayed = gate();
    const deviceCode = r.host.service.deviceCode.bind(r.host.service);
    const requested = vi.spyOn(r.host.service, 'deviceCode').mockImplementationOnce(async (signal) => {
      await delayed.pending;
      return deviceCode(signal);
    });
    const first = r.host.startSignIn();
    const second = r.host.startSignIn();
    delayed.release();
    const replies = await Promise.all([first, second]);
    expect(replies[0]).toEqual(replies[1]);
    expect(replies[0].ok).toBe(true);
    expect(requested).toHaveBeenCalledTimes(1);
  });

  it('discards account A staging on keep; account B cannot apply it or alter the kept profile', async () => {
    const r = await rig();
    await r.signIn(r.a);
    r.snapshot(r.a, 'Account A staged preference');
    expect((await r.host.restoreCheck()).ok).toBe(true);
    const staged = r.host.restore.staged!;
    const before = snapshotDir(r.paths.profileDir);
    await r.host.signOut('keep');
    expect(r.host.restore.staged).toBeNull();
    expect(fs.existsSync(staged.stageDir)).toBe(false);
    await r.signIn(r.b);
    expect(await r.host.restoreApply()).toEqual({ ok: false, error: 'no-snapshot' });
    expect(r.installs).toHaveLength(0);
    expect(snapshotDir(r.paths.profileDir)).toEqual(before);
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: Record<string, unknown> }).payload).toMatchObject({ accountId: r.b.accountId, lastSnapshotApplied: null });
  });

  it('also binds apply to account B if a foreign staged generation is supplied below the host API', async () => {
    const r = await rig();
    const foreign = r.snapshot(r.a, 'Account A foreign preference');
    await r.signIn(r.b);
    expect((await r.host.restore.check(foreign, r.a.accountId)).ok).toBe(true);
    expect(await r.host.restoreApply()).toMatchObject({ ok: false, error: 'apply-failed', rule: 'account.foreign', rolledBack: false });
    expect(r.installs).toHaveLength(0);
    expect(await readPointer(r.paths.genHome, 'active')).toBeNull();
  });

  it('keeps A local setup but refuses A previous generations, including after B applies its own snapshot', async () => {
    const r = await rig();
    await r.signIn(r.a);
    r.snapshot(r.a, 'Account A first preference');
    expect((await r.host.restoreApply()).ok).toBe(true);
    r.snapshot(r.a, 'Account A second preference');
    const second = await r.host.restoreApply();
    expect(second.ok).toBe(true);
    const kept = snapshotDir(r.paths.profileDir);
    await r.host.signOut('keep');
    await r.signIn(r.b);
    expect(await r.host.restoreRollback()).toMatchObject({ ok: false, error: 'rollback-failed', rule: 'account.foreign' });
    expect(snapshotDir(r.paths.profileDir)).toEqual(kept);
    const own = r.snapshot(r.b, 'Account B own preference');
    const applied = await r.host.restoreApply();
    expect(applied.ok).toBe(true);
    expect(await r.host.restoreRollback()).toMatchObject({ ok: false, error: 'rollback-failed', rule: 'account.foreign' });
    expect(fs.readFileSync(path.join(r.paths.profileDir, 'cordis.patch.yml'), 'utf8')).toContain('Account B own preference');
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: Record<string, unknown> }).payload).toMatchObject({ accountId: r.b.accountId, lastSnapshotApplied: own.id });
  });

  it.each(['check', 'apply'] as const)('rejects an A snapshot fetch finishing after B signs in during %s', async (operation) => {
    const r = await rig();
    await r.signIn(r.a);
    const snapshot = r.snapshot(r.a, 'Late account A preference');
    const fetched = gate();
    const delayed = vi.spyOn(r.host.service, 'snapshot').mockImplementationOnce(async () => {
      await fetched.pending;
      return snapshot;
    });
    const result = operation === 'check' ? r.host.restoreCheck(snapshot.id) : r.host.restoreApply({ snapshotId: snapshot.id });
    await until(() => delayed.mock.calls.length === 1);
    await r.host.signOut('keep');
    await r.signIn(r.b);
    fetched.release();
    expect(await result).toEqual({ ok: false, error: 'session-changed' });
    expect(r.host.restore.staged).toBeNull();
    expect(r.installs).toHaveLength(0);
    expect(r.host.state).toMatchObject({ state: 'device-registered', account: { id: r.b.accountId }, lastSnapshotApplied: null, pendingRestore: false });
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: Record<string, unknown> }).payload.accountId).toBe(r.b.accountId);
  });

  it('waits for an invalidated in-flight stage and never exposes it to the next account', async () => {
    const r = await rig();
    await r.signIn(r.a);
    r.snapshot(r.a, 'Interrupted staging preference');
    const staged = gate();
    let entered = false;
    const rename = fs.promises.rename.bind(fs.promises);
    // The stage resolves its root through realpath, so the rename target is the resolved path: on macOS the
    // temp folder is reached through a symlink (/var/folders is /private/var/folders).
    const stageRoot = path.join(fs.realpathSync(r.home), path.relative(r.home, r.paths.stageRoot));
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).startsWith(stageRoot + path.sep) && !entered) {
        entered = true;
        await staged.pending;
      }
      await rename(from, to);
    });
    const checked = r.host.restoreCheck();
    await until(() => entered);
    const signout = r.host.signOut('keep');
    expect(await r.host.startSignIn()).toEqual({ ok: false, error: 'signout-in-progress' });
    staged.release();
    expect(await checked).toEqual({ ok: false, error: 'session-changed' });
    await signout;
    await r.signIn(r.b);
    expect(r.host.restore.staged).toBeNull();
    expect(fs.readdirSync(r.paths.stageRoot)).toEqual([]);
    expect(r.installs).toHaveLength(0);
  });

  it('rolls back an A install invalidated by sign-out before admitting B, preserving the previous setup', async () => {
    const r = await rig();
    await r.signIn(r.a);
    r.snapshot(r.a, 'Account A accepted preference');
    const first = await r.host.restoreApply();
    expect(first.ok).toBe(true);
    const before = snapshotDir(r.paths.profileDir);
    const generation = await readPointer(r.paths.genHome, 'active');
    r.snapshot(r.a, 'Account A interrupted preference');
    const installing = r.pauseInstall();
    const applying = r.host.restoreApply();
    await until(() => r.installs.length === 2);
    const signout = r.host.signOut('keep');
    expect(await r.host.startSignIn()).toEqual({ ok: false, error: 'signout-in-progress' });
    installing.release();
    expect(await applying).toEqual({ ok: false, error: 'session-changed' });
    await signout;
    expect(await readPointer(r.paths.genHome, 'active')).toBe(generation);
    expect(snapshotDir(r.paths.profileDir)).toEqual(before);
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    await r.signIn(r.b);
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: Record<string, unknown> }).payload).toMatchObject({ accountId: r.b.accountId, lastSnapshotApplied: null });
    expect(r.host.restore.staged).toBeNull();
  });

  it('does not let a late A heartbeat rejection sign B out', async () => {
    const r = await rig();
    await r.signIn(r.a);
    const delayed = gate();
    vi.spyOn(r.host.service, 'heartbeat').mockImplementationOnce(async () => {
      await delayed.pending;
      throw new ServiceError('http', 401, 'device_revoked');
    });
    const heartbeat = r.host.beat();
    await r.host.signOut('keep');
    await r.signIn(r.b);
    delayed.release();
    await heartbeat;
    expect(r.host.state).toMatchObject({ state: 'device-registered', account: { id: r.b.accountId }, lastError: null });
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: Record<string, unknown> }).payload.accountId).toBe(r.b.accountId);
  });
});
