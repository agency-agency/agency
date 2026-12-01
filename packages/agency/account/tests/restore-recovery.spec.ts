// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/recovery-marker.test.ts.
// Changed: the donor ran a real SQLite service through its scripts/service-fixture.ts and read `routes.internalView`; here the service is the fake of helpers.ts (the in-repo rule: no suite starts the service but the runtime proof), the account, the device and the session come from signing in on it, `internalView(host)` is `host.state`, and the snapshots are made by the core's fixtures and need not be published; the rest is as written.
// Real host startup. Core's crash hook leaves its durable journal and generation pointers in the actual filesystem; this is not a process/power-loss test.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { HostPluginConfig } from '../src/config.ts';
import { newId } from '../src/contracts-ids.ts';
import { AccountHost } from '../src/host.ts';
import { createPlugin } from '../src/plugin.ts';
import { RestoreEngine } from '../src/restore.ts';
import { CREDENTIAL_KEY, SessionPayload } from '../src/state.ts';
import { applyGeneration, fixtureSnapshot, generationDir, readPointer, restorePrevious, SimulatedCrash } from './core-index.ts';
import { fakeCtx, fakeService, snapshotDir, tmpHome, until, type FakeService } from './helpers.ts';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close(); });

/** Sign a throwaway host in on `svc`: its record is a real session and device of that service. */
async function credentialOn(svc: FakeService, home: string) {
  const ctx = fakeCtx({ home, profile: 'web' });
  let host!: AccountHost;
  createPlugin({ sleep: async () => undefined, onHost: (h) => (host = h) })(ctx, { serviceUrl: svc.url, heartbeatMs: 0, hostVersion: '0.2.3' });
  const started = await host.startSignIn();
  if (!started.ok) throw new Error('fixture sign-in failed');
  svc.approve(started.userCode);
  await until(() => host.state.state === 'device-registered');
  const record = ctx.records.get(CREDENTIAL_KEY);
  await ctx.dispose();
  if (record?.kind !== 'grant') throw new Error('no record');
  return SessionPayload.parse(record.payload);
}

async function rig() {
  const home = tmpHome('web');
  cleanup.push(() => fs.rmSync(home, { recursive: true, force: true }));
  const service = await fakeService();
  cleanup.push(() => service.close());
  const signed = await credentialOn(service, home);
  const account = { id: service.accountId };
  const device = { id: signed.deviceId!, alias: signed.alias };
  const ctx = fakeCtx({ home, profile: 'web' });
  cleanup.push(() => ctx.dispose());
  const engine = new RestoreEngine({ agencyHome: home, profile: 'web', agencyCommand: 'unused-fixture-install', registryScope: '@cordis-accounts', runInstall: async () => 0, onEvent: () => undefined });
  function snapshot(greeting: string) {
    return fixtureSnapshot('clean', { accountId: account.id, greeting });
  }
  const first = snapshot('First applied preference');
  expect((await engine.check(first, account.id)).ok).toBe(true);
  expect((await engine.apply({ expectedAccountId: account.id })).ok).toBe(true);
  const next = snapshot('Recovered preference');
  expect((await engine.check(next, account.id)).ok).toBe(true);
  const staged = engine.staged!;
  const payload = { ...signed, lastSnapshotApplied: first.id };
  const heartbeats: { body: unknown; persistedSnapshot: string | null }[] = [];
  const host = new AccountHost({ config: HostPluginConfig.parse({ serviceUrl: service.url, heartbeatMs: 0 }), credentials: ctx.credentials, authorization: ctx.authorization, agencyHome: home, profile: 'web', hostVersion: '0.2.3', agency: { command: 'unused-fixture-install', args: [] }, fetch: (url, init) => {
    if (url.endsWith('/heartbeat')) {
      const record = ctx.records.get(CREDENTIAL_KEY);
      heartbeats.push({ body: JSON.parse(String(init?.body)), persistedSnapshot: record?.kind === 'grant' ? SessionPayload.parse(record.payload).lastSnapshotApplied : null });
    }
    return fetch(url, init);
  } });
  cleanup.push(() => host.dispose());
  return { home, ctx, service, account, device, engine, first, next, staged, payload, heartbeats, host };
}

it.each(['old', 'null'] as const)('startup reconciles an %s credential marker after crash roll-forward before its first heartbeat', async (marker) => {
  const r = await rig();
  r.ctx.records.set(CREDENTIAL_KEY, { kind: 'grant', payload: { ...r.payload, lastSnapshotApplied: marker === 'null' ? null : r.first.id } });
  await expect(applyGeneration(r.engine.paths.genHome, r.staged.stageDir, { injectCrash: 'after-swap' })).rejects.toBeInstanceOf(SimulatedCrash);
  await r.host.start();
  expect(await readPointer(r.engine.paths.genHome, 'active')).toBe(r.staged.generationId);
  expect(fs.readFileSync(path.join(r.engine.paths.profileDir, 'cordis.patch.yml'), 'utf8')).toContain('Recovered preference');
  expect((await r.host.restore.generationState()).pending).toBeNull();
  const record = r.ctx.records.get(CREDENTIAL_KEY);
  expect(record?.kind === 'grant' ? SessionPayload.parse(record.payload).lastSnapshotApplied : null).toBe(r.next.id);
  expect(r.host.state.lastSnapshotApplied).toBe(r.next.id);
  expect(r.heartbeats).toEqual([{ body: { lastSnapshotApplied: r.next.id }, persistedSnapshot: r.next.id }]);
  expect(r.service.devices.get(r.device.id)!.lastSnapshotApplied).toBe(r.next.id);
  await r.host.refreshPending();
  expect(r.host.state.pendingRestore).toBe(false);
});

it('reconciles an active generation even if recovery cleared its journal before the credential write', async () => {
  const r = await rig();
  r.ctx.records.set(CREDENTIAL_KEY, { kind: 'grant', payload: r.payload });
  expect((await r.engine.apply({ expectedAccountId: r.account.id })).ok).toBe(true);
  expect((await r.engine.generationState()).pending).toBeNull();
  await r.host.start();
  expect(r.host.state.lastSnapshotApplied).toBe(r.next.id);
  expect(r.heartbeats[0]).toEqual({ body: { lastSnapshotApplied: r.next.id }, persistedSnapshot: r.next.id });
});

it('reconciles a crash during rollback to the snapshot actually made active', async () => {
  const r = await rig();
  expect((await r.engine.apply({ expectedAccountId: r.account.id })).ok).toBe(true);
  r.ctx.records.set(CREDENTIAL_KEY, { kind: 'grant', payload: { ...r.payload, lastSnapshotApplied: r.next.id } });
  await expect(restorePrevious(r.engine.paths.genHome, { injectCrash: 'after-swap' })).rejects.toBeInstanceOf(SimulatedCrash);
  await r.host.start();
  expect(r.host.state.lastSnapshotApplied).toBe(r.first.id);
  expect(r.heartbeats[0]).toEqual({ body: { lastSnapshotApplied: r.first.id }, persistedSnapshot: r.first.id });
  expect(fs.readFileSync(path.join(r.engine.paths.profileDir, 'cordis.patch.yml'), 'utf8')).toContain('First applied preference');
});

it('preserves account B credential and marker when the kept active setup belongs to account A', async () => {
  const r = await rig();
  expect((await r.engine.apply({ expectedAccountId: r.account.id })).ok).toBe(true);
  const before = snapshotDir(r.engine.paths.profileDir);
  const other = await fakeService({ displayName: 'Account B Fixture' });
  cleanup.push(() => other.close());
  const payloadB = await credentialOn(other, tmpHome('web'));
  r.host.service.opts.baseUrl = other.url;
  r.ctx.records.set(CREDENTIAL_KEY, { kind: 'grant', payload: { ...r.payload, sessionToken: payloadB.sessionToken, accountId: payloadB.accountId, displayName: payloadB.displayName, deviceId: payloadB.deviceId, alias: payloadB.alias, lastSnapshotApplied: null } });
  await r.host.start();
  expect(r.host.state.account?.id).toBe(other.accountId);
  expect(r.host.state.lastSnapshotApplied).toBeNull();
  expect(r.heartbeats).toEqual([{ body: {}, persistedSnapshot: null }]);
  expect(snapshotDir(r.engine.paths.profileDir)).toEqual(before);
});

it.each(['schema', 'generation', 'account', 'snapshot', 'manifest-hash', 'manifest-account'] as const)('ignores invalid active generation %s metadata', async (kind) => {
  const r = await rig();
  expect((await r.engine.apply({ expectedAccountId: r.account.id })).ok).toBe(true);
  r.ctx.records.set(CREDENTIAL_KEY, { kind: 'grant', payload: r.payload });
  const directory = generationDir(r.engine.paths.genHome, r.staged.generationId);
  const file = path.join(directory, 'generation.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (kind === 'schema') meta.schema = 'future-generation/999';
  if (kind === 'generation') meta.generationId = newId('gen');
  if (kind === 'account') meta.accountId = newId('acct');
  if (kind === 'snapshot') meta.snapshotId = '../invalid';
  if (kind === 'manifest-hash') meta.manifestSha256 = '0'.repeat(64);
  fs.writeFileSync(file, JSON.stringify(meta));
  if (kind === 'manifest-account') {
    const manifestFile = path.join(directory, 'tree', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    manifest.accountId = newId('acct');
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  }
  await r.host.start();
  expect(r.host.state.lastSnapshotApplied).toBe(r.first.id);
  expect(r.heartbeats).toEqual([{ body: { lastSnapshotApplied: r.first.id }, persistedSnapshot: r.first.id }]);
});

it('does not resurrect a grant when sign-out races the recovered marker read', async () => {
  const r = await rig();
  expect((await r.engine.apply({ expectedAccountId: r.account.id })).ok).toBe(true);
  r.ctx.records.set(CREDENTIAL_KEY, { kind: 'grant', payload: r.payload });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let reading = false;
  const read = r.host.restore.activeSnapshotId.bind(r.host.restore);
  vi.spyOn(r.host.restore, 'activeSnapshotId').mockImplementationOnce(async (accountId) => {
    const snapshotId = await read(accountId);
    reading = true;
    await gate;
    return snapshotId;
  });
  const starting = r.host.start();
  await until(() => reading);
  await r.host.signOut('keep');
  release();
  await starting;
  expect(r.host.state.state).toBe('signed-out');
  expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
  expect(r.heartbeats).toEqual([]);
});

it('waits for an in-flight startup marker write before completing sign-out', async () => {
  const r = await rig();
  expect((await r.engine.apply({ expectedAccountId: r.account.id })).ok).toBe(true);
  r.ctx.records.set(CREDENTIAL_KEY, { kind: 'grant', payload: r.payload });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let writing = false;
  const modify = r.ctx.credentials.modifyRecord.bind(r.ctx.credentials);
  vi.spyOn(r.ctx.credentials, 'modifyRecord').mockImplementationOnce(async (key, mutate) => {
    writing = true;
    await gate;
    return modify(key, mutate);
  });
  const starting = r.host.start();
  await until(() => writing);
  let signedOut = false;
  const ending = r.host.signOut('keep').then(() => { signedOut = true; });
  await new Promise((resolve) => setImmediate(resolve));
  expect(signedOut).toBe(false);
  release();
  await Promise.all([starting, ending]);
  expect(r.host.state.state).toBe('signed-out');
  expect(r.ctx.records.has(CREDENTIAL_KEY)).toBe(false);
  expect(r.heartbeats).toEqual([]);
});
