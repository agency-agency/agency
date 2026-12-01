// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts: the "restore engine" block (405-560) and the sign-out cases (561-604), whose `restore.check`, `restore.apply` and `restore.rollback` web actions are here the host's methods and the verbs of the same names; with the fake service and context of helpers.ts.
// Changed: the web request and its server-sent events are the host's methods and `host.restoreEvents` (the donor's list of what the page was sent); the install runs `agency` where it ran `dsh` (`AGENCY_HOME` for `DSH_HOME`); the profile is `web`, as the donor's fixtures name it, and the package is `@agency-agency/account`. New: the verbs (`restore.check`, `restore.apply`, `restore.rollback`, `profile.capture`, `logout --mode`) and what each answers, capture (the donor ran it in its demo runner; here the host does, through `PUT /v1/profile/snapshots`), and two devices of one account, one capturing and the other restoring.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_KEY, NPMRC_MARKER, createPlugin, probeDsh, restorePaths, type AccountHost, type InstallInvocation } from '../src/index.ts';
import { RestoreEvent } from '../src/contracts-restore-events.ts';
import { cleanFiles, fixtureSnapshot, makeCanary, readPointer } from './core-index.ts';
import { fakeCtx, fakeService, snapshotDir, tmpHome, until, type FakeCtx, type FakeService } from './helpers.ts';

const fastSleep = (_ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, 5);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

interface Rig {
  ctx: FakeCtx;
  svc: FakeService;
  home: string;
  host: AccountHost;
  installs: InstallInvocation[];
  installExit: { code: number; mutateLock?: boolean };
}

let rigs: Rig[] = [];

async function rig(config: Record<string, unknown> = {}, opts: { svc?: FakeService } = {}): Promise<Rig> {
  const home = tmpHome('web');
  const svc = opts.svc ?? (await fakeService());
  const ctx = fakeCtx({ home, profile: 'web' });
  const installs: InstallInvocation[] = [];
  const installExit = { code: 0, mutateLock: false };
  let host!: AccountHost;
  createPlugin({
    sleep: fastSleep,
    runInstall: async (inv) => {
      installs.push(inv);
      if (installExit.mutateLock) fs.appendFileSync(path.join(inv.env.AGENCY_HOME!, 'profiles', 'web', 'pnpm-lock.yaml'), '# drift\n');
      fs.mkdirSync(path.join(inv.env.AGENCY_HOME!, 'profiles', 'web', 'node_modules', '@cordis-accounts', 'plugin-greeting'), { recursive: true });
      return installExit.code;
    },
    onHost: (h) => (host = h),
  })(ctx, { serviceUrl: svc.url, registryUrl: 'http://127.0.0.1:9/registry', heartbeatMs: 0, hostVersion: '0.2.3', allowTestHooks: true, agencyCommand: 'agency', ...config });
  const r: Rig = { ctx, svc, home, host, installs, installExit };
  rigs.push(r);
  await new Promise((res) => setTimeout(res, 20));
  return r;
}

async function signIn(r: Rig): Promise<void> {
  const started = await r.host.startSignIn();
  expect(started.ok).toBe(true);
  if (!started.ok) throw new Error('fixture sign-in failed');
  r.svc.approve(started.userCode);
  await until(() => r.host.state.state === 'device-registered');
}

function snapshotFor(r: Rig, kind: Parameters<typeof fixtureSnapshot>[0] = 'clean', extra: Record<string, unknown> = {}) {
  const snap = fixtureSnapshot(kind, { accountId: r.svc.accountId, ...extra });
  r.svc.snapshots.set(snap.id, { ...snap, accountId: r.svc.accountId, parentId: null, createdByDeviceId: 'dev_aaaaaaaaaaaaaaaaaaaaaa', createdAt: '2026-11-04T22:00:00Z', bytes: 1 });
  r.svc.head = snap.id;
  return snap;
}

/** The profile's four following files, as the fixture's clean tree has them, written under the home. */
function writeProfile(home: string, opts: Parameters<typeof cleanFiles>[0] = {}): void {
  for (const [rel, bytes] of cleanFiles(opts)) {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
}

afterEach(async () => {
  for (const r of rigs) {
    await r.ctx.dispose();
    r.host.dispose();
    await r.svc.close().catch(() => undefined);
    fs.rmSync(r.home, { recursive: true, force: true });
  }
  rigs = [];
  vi.restoreAllMocks();
});

describe('restore engine', () => {
  it('check gives the ready diff against the live profile; apply runs the frozen install and swaps the pointer once', async () => {
    const r = await rig();
    await signIn(r);
    const paths = restorePaths(r.home, 'web');
    fs.writeFileSync(path.join(paths.profileDir, 'cordis.yml'), '# local root config\n');
    fs.writeFileSync(path.join(paths.profileDir, 'pnpm-workspace.yaml'), 'nodeLinker: hoisted\n');
    const snap = snapshotFor(r);
    const check = await r.host.restoreCheck();
    expect(check).toMatchObject({ ok: true, snapshotId: snap.id });
    if (!check.ok) return;
    expect(check.diff.plugins.added).toEqual(['@cordis-accounts/plugin-greeting@0.1.0']);
    expect(r.host.state.pendingRestore).toBe(true);
    const renames = vi.spyOn(fs.promises, 'rename');
    const apply = await r.host.restoreApply();
    expect(apply).toMatchObject({ ok: true, snapshotId: snap.id, restartRequired: true, previousGenerationId: null });
    if (!apply.ok) return;
    // One rename onto `active` (core's commit point) plus the one-time move of the local profile and pointer.
    expect(renames.mock.calls.filter(([, to]) => String(to) === path.join(paths.genHome, 'active')).length).toBe(1);

    expect(r.installs).toHaveLength(1);
    const inv = r.installs[0]!;
    expect(inv.command).toBe('agency');
    expect(inv.args).toEqual(['plugin', '--profile', 'web', 'install', '--frozen-lockfile']);
    expect(inv.env.AGENCY_HOME).toBe(path.join(paths.genHome, 'generations', apply.generationId, 'tree'));
    expect(inv.env.AGENCY_TELEMETRY_DISABLED).toBe('1');

    expect(fs.lstatSync(paths.profileDir).isSymbolicLink()).toBe(true);
    const pkg = JSON.parse(fs.readFileSync(path.join(paths.profileDir, 'package.json'), 'utf8'));
    expect(Object.keys(pkg.dependencies)).toContain('@cordis-accounts/plugin-greeting');
    const lock = fs.readFileSync(path.join(paths.profileDir, 'pnpm-lock.yaml'));
    expect(lock.equals(Buffer.from((snap.files as Record<string, string>)['profiles/web/pnpm-lock.yaml']!, 'base64'))).toBe(true);
    expect(fs.readFileSync(path.join(paths.profileDir, '.npmrc'), 'utf8')).toBe(`${NPMRC_MARKER}\n@cordis-accounts:registry=http://127.0.0.1:9/registry/\n`);
    expect(fs.existsSync(path.join(paths.localDir, 'package.json'))).toBe(true);
    // What stays local is carried into the new generation.
    expect(fs.readFileSync(path.join(paths.profileDir, 'cordis.yml'), 'utf8')).toBe('# local root config\n');
    expect(fs.readFileSync(path.join(paths.profileDir, 'pnpm-workspace.yaml'), 'utf8')).toBe('nodeLinker: hoisted\n');
    expect(await readPointer(paths.genHome, 'active')).toBe(apply.generationId);
    // The heartbeat reports the applied snapshot; the record remembers it.
    expect([...r.svc.devices.values()][0]!.lastSnapshotApplied).toBe(snap.id);
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: { lastSnapshotApplied: string } }).payload.lastSnapshotApplied).toBe(snap.id);

    expect(r.host.restoreEvents.map((e) => e.type)).toEqual(['checking', 'staging', 'ready', 'committing', 'applied']);
    for (const e of r.host.restoreEvents) expect(RestoreEvent.safeParse(e).success).toBe(true);
    expect(r.host.state).toMatchObject({ restartRequired: true, pendingRestore: false, lastSnapshotApplied: snap.id });
  });

  for (const kind of ['canary', 'link-dep'] as const) {
    it(`a poisoned snapshot (${kind}) is refused at checking with {rule,path} before any file changes`, async () => {
      const r = await rig();
      await signIn(r);
      const canary = makeCanary();
      snapshotFor(r, kind, { canary });
      const before = snapshotDir(r.home);
      const res = await r.host.restoreCheck();
      expect(res).toMatchObject({ ok: false, error: 'refused', rule: kind === 'canary' ? 'leak.sk-key' : 'deps.link' });
      const applied = await r.host.restoreApply();
      expect(applied).toMatchObject({ ok: false, error: 'refused' });
      const failed = r.host.restoreEvents.find((e) => e.type === 'failed')!;
      expect(failed).toMatchObject({ stage: 'checking', rolledBack: false });
      expect(snapshotDir(r.home)).toEqual(before);
      expect(r.installs).toHaveLength(0);
      expect(JSON.stringify([...r.host.restoreEvents, res, applied])).not.toContain(canary);
    });
  }

  it('an injected failure after install rolls back; the previous generation stays active; rollback restores', async () => {
    const r = await rig();
    await signIn(r);
    const paths = restorePaths(r.home, 'web');
    const originalSnapshot = snapshotFor(r);
    const first = await r.host.restoreApply();
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const gen1 = first.generationId;
    snapshotFor(r, 'clean', { greeting: 'Second greeting' });
    const failed = await r.host.restoreApply({ injectFailure: 'after-install' });
    expect(failed).toMatchObject({ ok: false, rule: 'inject.after-install', rolledBack: true });
    expect(await readPointer(paths.genHome, 'active')).toBe(gen1);
    expect(fs.readFileSync(path.join(paths.profileDir, 'cordis.patch.yml'), 'utf8')).not.toContain('Second greeting');

    const second = await r.host.restoreApply();
    expect(second.ok).toBe(true);
    expect(fs.readFileSync(path.join(paths.profileDir, 'cordis.patch.yml'), 'utf8')).toContain('Second greeting');
    const back = await r.host.restoreRollback();
    expect(back).toMatchObject({ ok: true, generationId: gen1, snapshotId: originalSnapshot.id });
    expect(r.host.restoreEvents.some((e) => e.type === 'restored')).toBe(true);
    expect(await readPointer(paths.genHome, 'active')).toBe(gen1);
    expect(fs.readFileSync(path.join(paths.profileDir, 'cordis.patch.yml'), 'utf8')).not.toContain('Second greeting');
    expect(r.host.state.lastSnapshotApplied).toBe(originalSnapshot.id);
    expect((r.ctx.records.get(CREDENTIAL_KEY) as { payload: { lastSnapshotApplied: string } }).payload.lastSnapshotApplied).toBe(originalSnapshot.id);
    expect([...r.svc.devices.values()][0]!.lastSnapshotApplied).toBe(originalSnapshot.id);
  });

  it('a failing install (non-zero exit or a changed lockfile) is failed{stage:install, rolledBack:true}; the local profile is untouched', async () => {
    const r = await rig();
    await signIn(r);
    const paths = restorePaths(r.home, 'web');
    snapshotFor(r);
    const before = snapshotDir(paths.profileDir);
    r.installExit.code = 1;
    expect(await r.host.restoreApply()).toMatchObject({ ok: false, rule: 'install.failed', rolledBack: true });
    r.installExit.code = 0;
    r.installExit.mutateLock = true;
    expect(await r.host.restoreApply()).toMatchObject({ ok: false, rule: 'install.failed', rolledBack: true });
    expect(r.host.restoreEvents.find((e) => e.type === 'failed')).toMatchObject({ stage: 'install', rolledBack: true });
    expect(fs.lstatSync(paths.profileDir).isSymbolicLink()).toBe(false);
    expect(snapshotDir(paths.profileDir)).toEqual(before);
  });

  it('refuses a snapshot whose profile would drop this host plugin (restore.host-plugin-missing)', async () => {
    const r = await rig();
    await signIn(r);
    const paths = restorePaths(r.home, 'web');
    fs.writeFileSync(path.join(paths.profileDir, 'package.json'), JSON.stringify({ name: 'cordis-profile-web', private: true, dependencies: { '@agency-agency/account': '0.1.0' } }));
    snapshotFor(r);
    const before = snapshotDir(r.home);
    expect(await r.host.restoreCheck()).toMatchObject({ ok: false, error: 'refused', rule: 'restore.host-plugin-missing', path: 'profiles/web/package.json' });
    expect(snapshotDir(r.home)).toEqual(before);
  });

  it('refuses injectFailure unless allowTestHooks, and restore calls when signed out', async () => {
    const r = await rig({ allowTestHooks: false });
    expect(await r.host.restoreApply()).toEqual({ ok: false, error: 'not-signed-in' });
    await signIn(r);
    snapshotFor(r);
    expect(await r.host.restoreApply({ injectFailure: 'after-install' })).toEqual({ ok: false, error: 'test-hooks-disabled' });
  });
});

describe('the restore and capture verbs', () => {
  it('signed out, each refuses with not-signed-in as forbidden and the service is asked nothing', async () => {
    const r = await rig();
    for (const verb of ['restore.check', 'restore.apply', 'restore.rollback', 'profile.capture']) {
      const done = await r.ctx.call(verb);
      expect(done.error, verb).toMatchObject({ code: 'forbidden', message: 'not-signed-in' });
    }
    expect(r.svc.log).toEqual([]);
  });

  it('with nothing saved on the account, check says no-snapshot as not_found', async () => {
    const r = await rig();
    await signIn(r);
    expect((await r.ctx.call('restore.check')).error).toMatchObject({ code: 'not_found', message: 'no-snapshot' });
  });

  it('check, apply and rollback answer the donor\'s results, and apply names the restart', async () => {
    const r = await rig();
    await signIn(r);
    const first = snapshotFor(r);
    const check = await r.ctx.call('restore.check');
    expect(check.result).toMatchObject({ ok: true, snapshotId: first.id, diff: { plugins: { added: ['@cordis-accounts/plugin-greeting@0.1.0'] } } });
    const apply = await r.ctx.call('restore.apply', { snapshotId: first.id });
    expect(apply.result).toMatchObject({ ok: true, snapshotId: first.id, restartRequired: true, previousGenerationId: null });
    snapshotFor(r, 'clean', { greeting: 'Second greeting' });
    expect((await r.ctx.call('restore.apply')).result).toMatchObject({ ok: true, restartRequired: true });
    const back = await r.ctx.call('restore.rollback');
    expect(back.result).toMatchObject({ ok: true, snapshotId: first.id, restartRequired: true });
    expect((await r.ctx.call('status')).result).toMatchObject({ state: 'device-registered', restartRequired: true, pendingRestore: false, lastSnapshotApplied: first.id });
  });

  it('a refused snapshot is a conflict that names the rule and the path; an apply that fails is a conflict too', async () => {
    const r = await rig();
    await signIn(r);
    snapshotFor(r, 'link-dep');
    const refused = await r.ctx.call('restore.check');
    expect(refused.error).toMatchObject({ code: 'conflict' });
    expect(String((refused.error as Error).message)).toMatch(/^refused: deps\.link profiles\/web\/package\.json$/);
    snapshotFor(r);
    r.installExit.code = 1;
    expect((await r.ctx.call('restore.apply')).error).toMatchObject({ code: 'conflict', message: 'apply-failed: install.failed' });
  });

  it('logout --mode takes keep or remove, and nothing else', async () => {
    const r = await rig();
    await signIn(r);
    expect((await r.ctx.call('logout', { mode: 'both' })).error).toMatchObject({ code: 'invalid_params' });
    expect(r.host.state.state).toBe('device-registered');
    const done = await r.ctx.call('logout', { mode: 'keep' });
    expect([done.error, done.result]).toEqual([undefined, undefined]);
    expect(r.host.state.state).toBe('signed-out');
  });

  it('logout --mode remove answers what it did', async () => {
    const r = await rig();
    await signIn(r);
    snapshotFor(r);
    await r.host.restoreApply();
    const done = await r.ctx.call('logout', { mode: 'remove' });
    expect(done.result).toEqual({ serviceRevoked: true, profileReset: true });
  });
});

describe('capture', () => {
  it('saves the four following files as the account\'s newest snapshot, with the head as its parent', async () => {
    const r = await rig();
    await signIn(r);
    writeProfile(r.home, { greeting: 'First capture' });
    const first = await r.ctx.call('profile.capture');
    expect(first.error).toBeUndefined();
    expect(first.result).toMatchObject({ ok: true, parentId: null });
    const id = (first.result as { snapshotId: string }).snapshotId;
    expect(r.svc.head).toBe(id);
    const saved = r.svc.snapshots.get(id) as { manifest: { accountId: string; dsh: { repo: string; commit: string; version: string }; profiles: { name: string }[] }; createdByDeviceId: string; parentId: string | null };
    expect(saved.manifest.accountId).toBe(r.svc.accountId);
    expect(saved.manifest.dsh).toEqual({ repo: 'https://github.com/deepseek-ai/deepseek-harness', commit: '841f76d3c51966375ebed9b25512ebce4ac02079', version: '0.2.3' });
    expect(saved.manifest.profiles.map((p) => p.name)).toEqual(['web']);
    expect(saved.createdByDeviceId).toBe([...r.svc.devices.values()][0]!.id);
    expect(saved.parentId).toBeNull();
    const put = r.svc.log.find((l) => l.method === 'PUT')!;
    expect(put.path).toBe('/v1/profile/snapshots');
    expect(put.auth).toBe((r.ctx.records.get(CREDENTIAL_KEY) as { payload: { sessionToken: string } }).payload.sessionToken);
    // A second capture has the first as its parent. A capture applies nothing.
    writeProfile(r.home, { greeting: 'Second capture' });
    const second = await r.ctx.call('profile.capture');
    expect(second.result).toMatchObject({ ok: true, parentId: id });
    expect(r.host.state).toMatchObject({ lastSnapshotApplied: null, restartRequired: false });
  });

  it('a head that moved between the read and the save is a stale-head conflict, and the head stays as it was', async () => {
    const r = await rig();
    await signIn(r);
    writeProfile(r.home);
    const real = r.host.service.head.bind(r.host.service);
    vi.spyOn(r.host.service, 'head').mockImplementationOnce(async (token) => {
      const head = await real(token);
      r.svc.head = 'snap_zzzzzzzzzzzzzzzzzzzzzz';
      return head;
    });
    expect((await r.ctx.call('profile.capture')).error).toMatchObject({ code: 'conflict', message: 'stale-head' });
    expect(r.svc.head).toBe('snap_zzzzzzzzzzzzzzzzzzzzzz');
  });

  it('a profile with a plugin installed from a folder is refused locally, and nothing is sent', async () => {
    const r = await rig();
    await signIn(r);
    writeProfile(r.home, { deps: { '@cordis-accounts/plugin-greeting': 'link:../../../plugin-greeting' } });
    const done = await r.ctx.call('profile.capture');
    expect(done.error).toMatchObject({ code: 'conflict' });
    expect(String((done.error as Error).message)).toMatch(/^refused: deps\.link/);
    expect(r.svc.log.some((l) => l.method === 'PUT')).toBe(false);
  });

  it('a profile with no package.json is refused as capture.profile-missing', async () => {
    const r = await rig();
    await signIn(r);
    fs.rmSync(path.join(r.home, 'profiles', 'web', 'package.json'));
    expect((await r.ctx.call('profile.capture')).error).toMatchObject({ code: 'conflict', message: 'refused: capture.profile-missing' });
  });

  it('a restored profile is captured from its generation, where profiles/<p> is a symlink', async () => {
    const r = await rig();
    await signIn(r);
    snapshotFor(r, 'clean', { greeting: 'Restored preference' });
    expect((await r.host.restoreApply()).ok).toBe(true);
    const paths = restorePaths(r.home, 'web');
    expect(fs.lstatSync(paths.profileDir).isSymbolicLink()).toBe(true);
    const done = await r.ctx.call('profile.capture');
    expect(done.result).toMatchObject({ ok: true, files: expect.arrayContaining(['profiles/web/package.json']) });
  });
});

describe('two devices of one account', () => {
  it('the second device restores the plugin set the first device captured', async () => {
    const svc = await fakeService();
    const a = await rig({}, { svc });
    const b = await rig({}, { svc });
    await signIn(a);
    await signIn(b);
    // A's profile has a plugin; B's has none.
    writeProfile(a.home, { greeting: 'From device A' });
    const own = snapshotDir(path.join(b.home, 'profiles', 'web'));
    const saved = await a.ctx.call('profile.capture');
    expect(saved.error).toBeUndefined();
    const id = (saved.result as { snapshotId: string }).snapshotId;

    const check = await b.ctx.call('restore.check');
    expect(check.result).toMatchObject({ ok: true, snapshotId: id, diff: { plugins: { added: ['@cordis-accounts/plugin-greeting@0.1.0'] } } });
    expect((await b.ctx.call('restore.apply')).result).toMatchObject({ ok: true, snapshotId: id, restartRequired: true });
    const bProfile = path.join(b.home, 'profiles', 'web');
    expect(fs.readFileSync(path.join(bProfile, 'package.json'), 'utf8')).toBe(fs.readFileSync(path.join(a.home, 'profiles', 'web', 'package.json'), 'utf8'));
    expect(fs.readFileSync(path.join(bProfile, 'cordis.patch.yml'), 'utf8')).toContain('From device A');
    expect(b.installs).toHaveLength(1);
    // The device that captured has applied nothing; the one that restored reports it.
    expect([...svc.devices.values()].map((d) => d.lastSnapshotApplied).sort()).toEqual([id, undefined].sort());
    // And B can go back to its own profile.
    expect((await b.ctx.call('logout', { mode: 'remove' })).result).toEqual({ serviceRevoked: true, profileReset: true });
    expect(snapshotDir(bProfile)).toEqual(own);
  });
});

describe('sign-out', () => {
  it('keep: revokes the device at the service, deletes the record, leaves the profile', async () => {
    const r = await rig();
    await signIn(r);
    snapshotFor(r);
    await r.host.restoreApply();
    const paths = restorePaths(r.home, 'web');
    const before = snapshotDir(paths.genHome);
    const res = await r.host.signOut('keep');
    expect(res).toMatchObject({ ok: true, serviceRevoked: true, profileReset: false });
    expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
    expect([...r.svc.devices.values()][0]!.revoked).toBe(true);
    expect(r.svc.log.some((l) => /\/revoke$/.test(l.path))).toBe(true);
    expect(snapshotDir(paths.genHome)).toEqual(before);
    expect(fs.lstatSync(paths.profileDir).isSymbolicLink()).toBe(true);
    expect(r.host.state).toMatchObject({ state: 'signed-out', lastError: null });
  });

  it('remove: also puts the pre-account profile back and removes generations and our .npmrc', async () => {
    const r = await rig();
    const paths = restorePaths(r.home, 'web');
    const original = snapshotDir(paths.profileDir);
    await signIn(r);
    snapshotFor(r);
    await r.host.restoreApply();
    expect(fs.existsSync(path.join(paths.profileDir, '.npmrc'))).toBe(true);
    const res = await r.host.signOut('remove');
    expect(res).toMatchObject({ ok: true, serviceRevoked: true, profileReset: true });
    expect(fs.lstatSync(paths.profileDir).isDirectory()).toBe(true);
    expect(snapshotDir(paths.profileDir)).toEqual(original);
    expect(fs.existsSync(paths.genHome)).toBe(false);
    expect(fs.existsSync(path.join(paths.profileDir, '.npmrc'))).toBe(false);
    expect(r.ctx.records.size).toBe(0);
  });

  it('local sign-out still succeeds when the service is down', async () => {
    const r = await rig();
    await signIn(r);
    await r.svc.close();
    expect(await r.host.signOut('keep')).toMatchObject({ ok: true, serviceRevoked: false });
    expect(r.ctx.records.size).toBe(0);
  });
});

describe('the running agency', () => {
  const launcher = fileURLToPath(new URL('../../../../apps/cli/src/bin.ts', import.meta.url));

  it('is found from the launcher\'s entry script by the package it belongs to, and nothing else is taken for it', () => {
    expect(probeDsh(launcher)).toMatchObject({ entry: fs.realpathSync(launcher), version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
    expect(probeDsh(fileURLToPath(import.meta.url))).toBeNull();
    expect(probeDsh(undefined)).toBeNull();
    expect(probeDsh('/nonexistent/launcher.js')).toBeNull();
  });

  it('is what the install runs: this Node binary and the launcher, with `agency` on PATH as the fallback', async () => {
    const r = await rig({ agencyCommand: undefined }, {});
    r.host.dispose();
    const find = async (argv1: string | undefined) => {
      const ctx = fakeCtx({ home: r.home, profile: 'web' });
      let host!: AccountHost;
      createPlugin({ ...(argv1 === undefined ? {} : { argv1 }), onHost: (h) => (host = h) })(ctx, { serviceUrl: r.svc.url, heartbeatMs: 0, hostVersion: '0.2.3' });
      host.dispose();
      await ctx.dispose();
      return host.opts.agency;
    };
    expect(await find(launcher)).toEqual({ command: process.execPath, args: [fs.realpathSync(launcher)] });
    expect(await find('/nonexistent/launcher.js')).toEqual({ command: 'agency', args: [] });
  });
});
