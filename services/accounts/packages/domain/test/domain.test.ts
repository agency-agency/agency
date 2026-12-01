import { describe, expect, it } from 'vitest';
import { AccountDomain, MemoryBlobStore, MemoryStore, buildSnapshotUpload, composeValidators, integrityValidator } from '../src/index.ts';
import { ADA_GOOGLE, ADA_GITHUB, BRAM_GITHUB, LINUX_REPORT, expectCode, principal, runStoreConformance } from '../src/conformance.ts';

runStoreConformance('MemoryStore', async () => ({ store: new MemoryStore(), blobs: new MemoryBlobStore() }));

describe('AccountDomain over MemoryStore', () => {
  it('concurrent unlinks leave one provider attached', async () => {
    const d = new AccountDomain({ store: new MemoryStore(), blobs: new MemoryBlobStore() });
    const { account } = await d.signIn(ADA_GOOGLE);
    const second = await d.linkProvider(account.id, ADA_GITHUB);
    const results = await Promise.allSettled([d.unlinkProvider(account.id, account.links[0].id), d.unlinkProvider(account.id, second.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('last_link');
    expect(await d.listLinks(account.id)).toHaveLength(1);
  });
  it('unlink removes auth identity before projection, refuses the last provider, and fails closed', async () => {
    const removed: string[] = [];
    const store = new MemoryStore();
    const d = new AccountDomain({ store, blobs: new MemoryBlobStore(), authLinkRemover: {
      async remove(link) {
        expect(await store.findLink(link.provider, link.subject)).toMatchObject({ id: link.id });
        removed.push(link.id);
      },
    } });
    const { account } = await d.signIn(ADA_GOOGLE);
    const link = await d.linkProvider(account.id, ADA_GITHUB);
    await d.unlinkProvider(account.id, link.id);
    expect(removed).toEqual([link.id]);
    expect(await store.findLink('github', ADA_GITHUB.subject)).toBeNull();
    await expectCode(d.unlinkProvider(account.id, account.links[0].id), 'last_link');
    const relinked = await d.linkProvider(account.id, ADA_GITHUB);
    const broken = new AccountDomain({ store, blobs: new MemoryBlobStore(), authLinkRemover: { async remove() { throw new Error('auth unavailable'); } } });
    await expect(broken.unlinkProvider(account.id, relinked.id)).rejects.toThrow('auth unavailable');
    expect(await store.findLink('github', ADA_GITHUB.subject)).toMatchObject({ id: relinked.id });
  });
  it('refuses an expired session', async () => {
    const d = new AccountDomain({ store: new MemoryStore(), blobs: new MemoryBlobStore() });
    const { account } = await d.signIn(ADA_GOOGLE);
    await expectCode(d.observeSession({ ...principal(account.id, 'browser'), expiresAt: '2000-01-01T00:00:00.000Z' }), 'unauthorized');
  });

  it('concurrent puts with the same If-Match: exactly one wins, the other is 412, no orphan blob', async () => {
    const blobs = new MemoryBlobStore();
    const d = new AccountDomain({ store: new MemoryStore(), blobs });
    const { account } = await d.signIn(ADA_GOOGLE);
    const dp = principal(account.id, 'device');
    const dev = await d.registerDevice(dp, LINUX_REPORT);
    const up = await buildSnapshotUpload({ accountId: account.id, deviceId: dev.id, parentId: null, files: { 'profiles/default/package.json': '{}' } });
    const results = await Promise.allSettled([d.putSnapshot(dp, up, ''), d.putSnapshot(dp, up, '')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason.code).toBe('precondition_failed');
    expect(blobs.size).toBe(1);
  });

  it('injected validator (core lint stand-in) runs after integrity and its rule is returned', async () => {
    const lint = {
      async validate({ files }: { files: ReadonlyMap<string, Uint8Array> }) {
        for (const [path, bytes] of files) if (new TextDecoder().decode(bytes).includes('CANARY')) return { ok: false as const, rule: 'lint.secret', path };
        return { ok: true as const };
      },
    };
    const d = new AccountDomain({ store: new MemoryStore(), blobs: new MemoryBlobStore(), validator: composeValidators(integrityValidator, lint) });
    const { account } = await d.signIn(BRAM_GITHUB);
    const dp = principal(account.id, 'device');
    const dev = await d.registerDevice(dp, LINUX_REPORT);
    const up = await buildSnapshotUpload({ accountId: account.id, deviceId: dev.id, parentId: null, files: { 'profiles/default/cordis.patch.yml': 'token: CANARY-1\n' } });
    const e = await expectCode(d.putSnapshot(dp, up, ''), 'snapshot_rejected');
    expect(e.toJSON()).toEqual({ error: 'snapshot_rejected', rule: 'lint.secret', path: 'profiles/default/cordis.patch.yml' });
  });

  it('a browser session may upload naming an own active device; a device session only as itself', async () => {
    const d = new AccountDomain({ store: new MemoryStore(), blobs: new MemoryBlobStore() });
    const { account } = await d.signIn(ADA_GOOGLE);
    const dp1 = principal(account.id, 'device');
    const dp2 = principal(account.id, 'device');
    const dev1 = await d.registerDevice(dp1, LINUX_REPORT);
    await d.registerDevice(dp2, LINUX_REPORT);
    const up = await buildSnapshotUpload({ accountId: account.id, deviceId: dev1.id, parentId: null, files: { 'profiles/default/package.json': '{}' } });
    await expectCode(d.putSnapshot(dp2, up, ''), 'forbidden');
    const s = await d.putSnapshot(principal(account.id, 'browser'), up, '');
    expect(s.createdByDeviceId).toBe(dev1.id);
    await d.revokeDevice(account.id, dev1.id);
    const up2 = await buildSnapshotUpload({ accountId: account.id, deviceId: dev1.id, parentId: s.id, files: { 'profiles/default/package.json': '{}' } });
    await expectCode(d.putSnapshot(principal(account.id, 'browser'), up2, s.id), 'device_revoked');
  });
});
