// Store conformance suite. Variants (Kysely Postgres / SQLite / D1, R2 blobs) call
//   runStoreConformance('pglite', async () => ({ store, blobs }))
// from their own vitest files. Covers the store primitives and the domain rules on top of them,
// including the cross-user isolation matrix.
import { describe, expect, it } from 'vitest';
import type { DeviceCapabilityReport } from '@cordis-accounts/contracts';
import { AccountDomain, type Principal, type ProviderIdentity } from './domain.ts';
import { DomainError, type ErrorCode } from './errors.ts';
import { buildSnapshotUpload } from './build.ts';
import { newId, opaqueId } from './ids.ts';
import type { AccountStore, BlobStore, DomainEvent, SnapshotRecord } from './store.ts';

export interface StoreUnderTest {
  store: AccountStore;
  blobs: BlobStore;
  /** Optional teardown (close a database). */
  close?: () => Promise<void>;
}

export const LINUX_REPORT: DeviceCapabilityReport = {
  schema: 'device-capability/1',
  platform: 'linux',
  arch: 'x86_64',
  dshVersion: '0.2.2-alpha.3',
  nodeVersion: 'v24.21.0',
  capabilities: ['chat', 'web-gui', 'plugins.install', 'profile.restore', 'profile.capture', 'device-code.signin'],
  requiresDomicile: ['desktop.window-manager', 'desktop.app-window', 'desktop.global-shortcuts', 'desktop.screen-capture'],
  unavailableOnPlatform: [],
  reportedAt: '2026-11-04T22:00:00Z',
  provenance: 'measured',
};

// Synthetic people (packages/contracts/fixtures/users.json): same email, different providers.
export const ADA_GOOGLE: ProviderIdentity = { provider: 'google', subject: '100000000000000000001', displayName: 'Ada Fixture', email: 'shared-person@example.invalid' };
export const ADA_GITHUB: ProviderIdentity = { provider: 'github', subject: '4100001', displayName: 'Ada Fixture', providerLogin: 'ada-gh', email: 'shared-person@example.invalid' };
export const BRAM_GITHUB: ProviderIdentity = { provider: 'github', subject: '4100002', displayName: 'Bram Fixture', providerLogin: 'bram-gh', email: 'shared-person@example.invalid' };

export function principal(accountId: string, kind: Principal['kind'], sessionId = opaqueId('sess')): Principal {
  return { sessionId, accountId, kind, createdAt: '2026-11-04T22:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' };
}

export async function expectCode(p: Promise<unknown>, code: ErrorCode): Promise<DomainError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    expect((e as DomainError).code).toBe(code);
    return e as DomainError;
  }
  throw new Error(`expected DomainError ${code}, got success`);
}

/** Stable digest of everything an account owns, for before/after isolation checks. */
export async function accountFingerprint(store: AccountStore, accountId: string): Promise<string> {
  const sortById = <T extends { id: string }>(xs: T[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
  return JSON.stringify({
    account: await store.getAccount(accountId),
    links: sortById(await store.listLinks(accountId)),
    devices: sortById(await store.listDevices(accountId)),
    sessions: sortById(await store.listSessions(accountId)),
    snapshots: sortById(await store.listSnapshots(accountId)),
    head: await store.getHead(accountId),
  });
}

export function runStoreConformance(name: string, make: () => Promise<StoreUnderTest>): void {
  async function setup() {
    const sut = await make();
    const events: DomainEvent[] = [];
    const revoked: string[] = [];
    const domain = new AccountDomain({
      store: sut.store,
      blobs: sut.blobs,
      events: { emit: async (e) => void events.push(e) },
      sessionRevoker: { revoke: async (id) => void revoked.push(id) },
    });
    return { ...sut, domain, events, revoked };
  }

  async function withDevice(domain: AccountDomain, identity: ProviderIdentity) {
    const { account } = await domain.signIn(identity);
    const dp = principal(account.id, 'device');
    await domain.observeSession(dp);
    const device = await domain.registerDevice(dp, LINUX_REPORT);
    return { account, dp, device };
  }

  describe(`store conformance: ${name}`, () => {
    describe('primitives', () => {
      it('account round trip and missing account', async () => {
        const { store, close } = await setup();
        const id = newId('acct');
        await store.createAccount({ id, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'Ada Fixture' });
        expect(await store.getAccount(id)).toEqual({ id, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'Ada Fixture' });
        expect(await store.getAccount(newId('acct'))).toBeNull();
        await close?.();
      });

      it('insertLink refuses a (provider, subject) already linked, to any account', async () => {
        const { store, close } = await setup();
        const a = newId('acct');
        const b = newId('acct');
        for (const id of [a, b]) await store.createAccount({ id, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'X' });
        const now = '2026-11-04T22:00:00.000Z';
        const link = { id: newId('link'), accountId: a, provider: 'github' as const, subject: '4100001', linkedAt: now, lastSeenAt: now };
        expect(await store.insertLink(link)).toBe(true);
        expect(await store.insertLink({ ...link, id: newId('link'), accountId: b })).toBe(false);
        expect(await store.insertLink({ ...link, id: newId('link'), provider: 'google' })).toBe(true);
        expect((await store.findLink('github', '4100001'))?.accountId).toBe(a);
        expect(await store.listLinks(b)).toEqual([]);
        await close?.();
      });

      it('conditional head put: exactly one of two concurrent puts with the same expected head wins', async () => {
        const { store, close } = await setup();
        const acct = newId('acct');
        await store.createAccount({ id: acct, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'X' });
        const snap = (id: string, parentId: string | null): SnapshotRecord => ({
          id,
          accountId: acct,
          parentId,
          manifest: {
            format: 'accounts-tree/0',
            accountId: acct,
            dsh: { repo: 'https://github.com/deepseek-ai/deepseek-harness', commit: 'c', version: 'v' },
            profiles: [],
            inventory: [],
            auth: { signature: null, keyList: null, migration: null },
            createdAt: '2026-11-04T22:00:00.000Z',
          },
          createdByDeviceId: newId('dev'),
          createdAt: '2026-11-04T22:00:00.000Z',
          bytes: 0,
          blobKey: `${acct}/${id}`,
        });
        const s1 = newId('snap');
        expect(await store.putSnapshotIfHead(snap(s1, null), null)).toEqual({ ok: true });
        expect(await store.getHead(acct)).toBe(s1);
        const [x, y] = await Promise.all([
          store.putSnapshotIfHead(snap(newId('snap'), s1), s1),
          store.putSnapshotIfHead(snap(newId('snap'), s1), s1),
        ]);
        expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
        expect(await store.putSnapshotIfHead(snap(newId('snap'), null), null)).toEqual({ ok: false, head: await store.getHead(acct) });
        expect(await store.listSnapshots(acct)).toHaveLength(2);
        expect((await store.deleteSnapshots(acct)).sort()).toHaveLength(2);
        expect(await store.getHead(acct)).toBeNull();
        await close?.();
      });

      it('blob store keeps bytes opaque', async () => {
        const { blobs, close } = await setup();
        const bytes = new Uint8Array([0, 255, 1, 254]);
        await blobs.put('k/1', bytes);
        expect(await blobs.get('k/1')).toEqual(bytes);
        await blobs.delete('k/1');
        expect(await blobs.get('k/1')).toBeNull();
        await close?.();
      });

      it('event log filters by account and type', async () => {
        const { store, close } = await setup();
        const a = newId('acct');
        await store.appendEvent({ id: opaqueId('evt'), type: 'account.created', accountId: a, at: '2026-11-04T22:00:00.000Z', data: {} });
        await store.appendEvent({ id: opaqueId('evt'), type: 'device.revoked', accountId: a, at: '2026-11-04T22:00:01.000Z', data: { deviceId: 'dev_x' } });
        await store.appendEvent({ id: opaqueId('evt'), type: 'account.created', accountId: newId('acct'), at: '2026-11-04T22:00:02.000Z', data: {} });
        expect(await store.listEvents({ accountId: a })).toHaveLength(2);
        expect(await store.listEvents({ type: 'account.created' })).toHaveLength(2);
        expect(await store.listEvents()).toHaveLength(3);
        await close?.();
      });
    });

    describe('domain rules', () => {
      it('never matches or merges by email: same email on two providers is two accounts', async () => {
        const { domain, events, close } = await setup();
        const ada = await domain.signIn(ADA_GOOGLE);
        const bram = await domain.signIn(BRAM_GITHUB);
        expect(ada.created && bram.created).toBe(true);
        expect(ada.account.id).not.toBe(bram.account.id);
        expect(ada.account.id).toMatch(/^acct_[a-z2-7]{22}$/);
        expect(ada.account.links[0].id).toMatch(/^link_[a-z2-7]{22}$/);
        const again = await domain.signIn(ADA_GOOGLE);
        expect(again).toMatchObject({ created: false, account: { id: ada.account.id } });
        expect(events.filter((e) => e.type === 'account.created')).toHaveLength(2);
        expect(events.some((e) => e.type === 'account.linked')).toBe(false);
        expect(JSON.stringify(events)).not.toContain('@');
        await close?.();
      });

      it('refuses an email-shaped subject', async () => {
        const { domain, close } = await setup();
        await expectCode(domain.signIn({ ...ADA_GOOGLE, subject: 'shared-person@example.invalid' }), 'invalid_request');
        await close?.();
      });

      it('link, conflict, unlink, last-link refusal', async () => {
        const { domain, events, close } = await setup();
        const ada = (await domain.signIn(ADA_GOOGLE)).account;
        const bram = (await domain.signIn(BRAM_GITHUB)).account;
        const gh = await domain.linkProvider(ada.id, ADA_GITHUB);
        expect(gh.subject).toBe('4100001');
        expect(await domain.linkProvider(ada.id, ADA_GITHUB)).toEqual(gh); // idempotent
        await expectCode(domain.linkProvider(ada.id, BRAM_GITHUB), 'link_conflict');
        expect((await domain.listLinks(bram.id)).map((l) => l.subject)).toEqual(['4100002']);
        await expectCode(domain.unlinkProvider(bram.id, gh.id), 'not_found'); // foreign link
        await domain.unlinkProvider(ada.id, gh.id);
        const [google] = await domain.listLinks(ada.id);
        await expectCode(domain.unlinkProvider(ada.id, google.id), 'last_link');
        expect(events.map((e) => e.type)).toEqual(['account.created', 'account.created', 'account.linked', 'account.unlinked']);
        await close?.();
      });

      it('emails are hidden unless revealed', async () => {
        const { domain, close } = await setup();
        const ada = (await domain.signIn(ADA_GOOGLE)).account;
        expect((await domain.getAccount(ada.id)).links[0].emailAtLink).toBeUndefined();
        expect((await domain.getAccount(ada.id, { reveal: true })).links[0].emailAtLink).toBe('shared-person@example.invalid');
        await close?.();
      });

      it('device registration requires a device-kind session and is idempotent per session', async () => {
        const { domain, close } = await setup();
        const ada = (await domain.signIn(ADA_GOOGLE)).account;
        await expectCode(domain.registerDevice(principal(ada.id, 'browser'), LINUX_REPORT), 'device_session_required');
        const dp = principal(ada.id, 'device');
        const d1 = await domain.registerDevice(dp, LINUX_REPORT);
        const d2 = await domain.registerDevice(dp, LINUX_REPORT);
        expect(d1.id).toMatch(/^dev_[a-z2-7]{22}$/);
        expect(d2.id).toBe(d1.id);
        expect(d1.alias).toMatch(/^[a-z]+-[a-z]+-\d{1,3}$/);
        expect(d1.sessionId).toBe(dp.sessionId);
        await expectCode(domain.registerDevice(dp, { ...LINUX_REPORT, platform: 'windows' }), 'invalid_request');
        await close?.();
      });

      it('revoking a device revokes its session', async () => {
        const { domain, events, revoked, close } = await setup();
        const { account, dp, device } = await withDevice(domain, ADA_GOOGLE);
        await domain.revokeDevice(account.id, device.id);
        expect(revoked).toEqual([dp.sessionId]);
        await expectCode(domain.observeSession(dp), 'device_revoked');
        await expectCode(domain.heartbeat(dp, device.id), 'device_revoked');
        expect((await domain.listSessions(account.id)).map((s) => s.id)).not.toContain(dp.sessionId);
        expect(events.filter((e) => e.type === 'device.revoked')).toHaveLength(1);
        await domain.revokeDevice(account.id, device.id); // idempotent, no second event
        expect(events.filter((e) => e.type === 'device.revoked')).toHaveLength(1);
        await close?.();
      });

      it('heartbeat only from the device session itself', async () => {
        const { domain, close } = await setup();
        const { account, dp, device } = await withDevice(domain, ADA_GOOGLE);
        const hb = await domain.heartbeat(dp, device.id);
        expect(hb.lastContactAt >= device.lastContactAt).toBe(true);
        await expectCode(domain.heartbeat(principal(account.id, 'browser'), device.id), 'forbidden');
        await expectCode(domain.heartbeat(dp, device.id, { lastSnapshotApplied: newId('snap') }), 'invalid_request');
        await close?.();
      });

      it('If-Match conditional snapshot put: 412 on mismatch, head unchanged', async () => {
        const { domain, close } = await setup();
        const { account, dp, device } = await withDevice(domain, ADA_GOOGLE);
        const files = { 'profiles/default/package.json': '{"name":"p","dependencies":{}}\n' };
        const up1 = await buildSnapshotUpload({ accountId: account.id, deviceId: device.id, parentId: null, files });
        await expectCode(domain.putSnapshot(dp, up1, undefined), 'precondition_required');
        const s1 = await domain.putSnapshot(dp, up1, '');
        expect(s1.id).toMatch(/^snap_[a-z2-7]{22}$/);
        expect(await domain.getHead(account.id)).toEqual({ snapshotId: s1.id });
        await expectCode(domain.putSnapshot(dp, up1, ''), 'precondition_failed'); // stale If-Match
        const up2 = await buildSnapshotUpload({ accountId: account.id, deviceId: device.id, parentId: s1.id, files });
        await expectCode(domain.putSnapshot(dp, up2, ''), 'parent_mismatch');
        const s2 = await domain.putSnapshot(dp, up2, `"${s1.id}"`);
        expect(s2.parentId).toBe(s1.id);
        await expectCode(domain.putSnapshot(dp, up2, s1.id), 'precondition_failed');
        expect(await domain.getHead(account.id)).toEqual({ snapshotId: s2.id });
        const full = await domain.getSnapshot(account.id, s1.id);
        expect(full.files).toEqual(up1.files);
        expect(full.bytes).toBe(new TextEncoder().encode(files['profiles/default/package.json']).byteLength);
        expect((await domain.listSnapshots(account.id)).map((s) => s.id).sort()).toEqual([s1.id, s2.id].sort());
        await close?.();
      });

      it('validation on upload refuses with {rule, path} only', async () => {
        const { domain, close } = await setup();
        const { account, dp, device } = await withDevice(domain, ADA_GOOGLE);
        const up = await buildSnapshotUpload({ accountId: account.id, deviceId: device.id, parentId: null, files: { 'profiles/default/package.json': '{}' } });
        const extra = { ...up, files: { ...up.files, '.credentials.yaml': btoa('token: CANARY-SECRET') } };
        const e = await expectCode(domain.putSnapshot(dp, extra, ''), 'snapshot_rejected');
        expect(e.toJSON()).toEqual({ error: 'snapshot_rejected', rule: 'inventory.closed', path: '.credentials.yaml' });
        expect(JSON.stringify(e.toJSON())).not.toContain('CANARY');
        const tampered = { ...up, files: { 'profiles/default/package.json': btoa('{"x":1}') } };
        await expectCode(domain.putSnapshot(dp, tampered, ''), 'snapshot_rejected');
        await expectCode(domain.putSnapshot(dp, { ...up, manifest: { ...up.manifest, accountId: newId('acct') } }, ''), 'manifest_account_mismatch');
        expect(await domain.getHead(account.id)).toEqual({ snapshotId: null });
        await close?.();
      });

      it('cross-user isolation matrix: every foreign id is not found and nothing changes', async () => {
        const { domain, store, close } = await setup();
        const A = await withDevice(domain, ADA_GOOGLE);
        const B = await withDevice(domain, BRAM_GITHUB);
        const upA = await buildSnapshotUpload({ accountId: A.account.id, deviceId: A.device.id, parentId: null, files: { 'profiles/default/package.json': '{}' } });
        const snapA = await domain.putSnapshot(A.dp, upA, '');
        const before = await accountFingerprint(store, A.account.id);
        const [linkA] = await domain.listLinks(A.account.id);
        const bId = B.account.id;
        const bp = B.dp;

        await expectCode(domain.getSnapshot(bId, snapA.id), 'not_found');
        await expectCode(domain.revokeDevice(bId, A.device.id), 'not_found');
        await expectCode(domain.heartbeat(bp, A.device.id), 'not_found');
        await expectCode(domain.heartbeat(bp, B.device.id, { lastSnapshotApplied: snapA.id }), 'invalid_request');
        await expectCode(domain.unlinkProvider(bId, linkA.id), 'not_found');
        await expectCode(domain.linkProvider(bId, ADA_GOOGLE), 'link_conflict');
        // B may not upload into A's tree or name A's device
        const intoA = await buildSnapshotUpload({ accountId: A.account.id, deviceId: B.device.id, parentId: null, files: { 'profiles/default/package.json': '{}' } });
        await expectCode(domain.putSnapshot(bp, intoA, ''), 'manifest_account_mismatch');
        const withAdev = await buildSnapshotUpload({ accountId: bId, deviceId: A.device.id, parentId: null, files: { 'profiles/default/package.json': '{}' } });
        await expectCode(domain.putSnapshot(bp, withAdev, ''), 'invalid_request');
        // A session presented with the wrong account is refused
        await expectCode(domain.observeSession({ ...A.dp, accountId: bId }), 'unauthorized');

        expect((await domain.listDevices(bId)).map((d) => d.id)).toEqual([B.device.id]);
        expect(await domain.listSnapshots(bId)).toEqual([]);
        expect(await domain.getHead(bId)).toEqual({ snapshotId: null });
        await domain.deleteSnapshots(bId);
        expect(await accountFingerprint(store, A.account.id)).toBe(before);
        await close?.();
      });

      it('deletion cascade removes everything the account owns and nothing else', async () => {
        const { domain, store, blobs, events, revoked, close } = await setup();
        const A = await withDevice(domain, ADA_GOOGLE);
        const B = await withDevice(domain, BRAM_GITHUB);
        await domain.linkProvider(A.account.id, ADA_GITHUB);
        const upA = await buildSnapshotUpload({ accountId: A.account.id, deviceId: A.device.id, parentId: null, files: { 'profiles/default/package.json': '{}' } });
        const snapA = await domain.putSnapshot(A.dp, upA, '');
        const upB = await buildSnapshotUpload({ accountId: B.account.id, deviceId: B.device.id, parentId: null, files: { 'profiles/default/package.json': '{"b":1}' } });
        const snapB = await domain.putSnapshot(B.dp, upB, '');
        const bBefore = await accountFingerprint(store, B.account.id);
        const blobA = (await store.getSnapshot(snapA.id))!.blobKey;

        const r = await domain.deleteAccount(A.account.id);
        expect(r).toEqual({ devices: 1, snapshots: 1, links: 2, sessions: 1 });
        expect(await store.getAccount(A.account.id)).toBeNull();
        expect(await store.listDevices(A.account.id)).toEqual([]);
        expect(await store.listSnapshots(A.account.id)).toEqual([]);
        expect(await store.listLinks(A.account.id)).toEqual([]);
        expect(await store.listSessions(A.account.id)).toEqual([]);
        expect(await store.getHead(A.account.id)).toBeNull();
        expect(await blobs.get(blobA)).toBeNull();
        expect(revoked).toContain(A.dp.sessionId);
        expect(events.at(-1)).toMatchObject({ type: 'account.deleted', accountId: A.account.id });
        await expectCode(domain.observeSession(A.dp), 'unauthorized');
        // The google subject is free again: a new sign-in is a brand-new account.
        const fresh = await domain.signIn(ADA_GOOGLE);
        expect(fresh.created).toBe(true);
        expect(fresh.account.id).not.toBe(A.account.id);
        expect(await accountFingerprint(store, B.account.id)).toBe(bBefore);
        expect((await domain.getSnapshot(B.account.id, snapB.id)).files).toEqual(upB.files);
        await close?.();
      });
    });
  });
}
