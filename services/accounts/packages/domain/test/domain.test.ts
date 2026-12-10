import { describe, expect, it } from 'vitest';
import { AccountDomain, MemoryStore } from '../src/index.ts';
import { ADA_GOOGLE, ADA_GITHUB, LINUX_REPORT, REGISTRY_PLUGIN, expectCode, principal, runStoreConformance } from '../src/conformance.ts';
import { newId } from '../src/ids.ts';
import { runSyncConformance } from '../src/sync-conformance.ts';
import { memorySqlSyncStore } from './node-sqlite-sync.ts';

runStoreConformance('MemoryStore', async () => ({ store: new MemoryStore() }));
runSyncConformance('MemoryStore + node:sqlite', async () => {
  const { sync, db } = memorySqlSyncStore();
  return { store: new MemoryStore(), sync, close: async () => db.close() };
});

describe('AccountDomain over MemoryStore', () => {
  it('concurrent unlinks leave one provider attached', async () => {
    const d = new AccountDomain({ store: new MemoryStore() });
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
    const d = new AccountDomain({ store, authLinkRemover: {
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
    const broken = new AccountDomain({ store, authLinkRemover: { async remove() { throw new Error('auth unavailable'); } } });
    await expect(broken.unlinkProvider(account.id, relinked.id)).rejects.toThrow('auth unavailable');
    expect(await store.findLink('github', ADA_GITHUB.subject)).toMatchObject({ id: relinked.id });
  });
  it('deletion removes the auth layer rows first, so a deletion that fails half way leaves the account to delete again', async () => {
    let failCascade = false;
    class FlakyStore extends MemoryStore {
      override async deleteAccountCascade(id: string) {
        if (failCascade) {
          failCascade = false;
          throw new Error('store unavailable');
        }
        return super.deleteAccountCascade(id);
      }
    }
    const store = new FlakyStore();
    const calls: string[] = [];
    const revoked: string[] = [];
    let failAuth = true;
    const d = new AccountDomain({
      store,
      sessionRevoker: { revoke: async (id) => void revoked.push(id) },
      authAccounts: {
        async remove(accountId, owned) {
          calls.push(`${owned.links.length} links, ${owned.sessions.length} sessions, account ${(await store.getAccount(accountId)) ? 'there' : 'gone'}`);
          if (failAuth) {
            failAuth = false;
            throw new Error('auth unavailable');
          }
        },
        async add() {},
      },
    });
    const { account } = await d.signIn(ADA_GOOGLE);
    await d.observeSession(principal(account.id, 'browser'));
    // The auth layer fails: nothing of the account went.
    await expect(d.deleteAccount(account.id)).rejects.toThrow('auth unavailable');
    expect(await store.listSessions(account.id)).toHaveLength(1);
    // The domain's rows fail after the auth layer's went: the account is still there to delete.
    failCascade = true;
    await expect(d.deleteAccount(account.id)).rejects.toThrow('store unavailable');
    expect(await store.getAccount(account.id)).not.toBeNull();
    expect(await d.deleteAccount(account.id)).toEqual({ devices: 0, links: 1, sessions: 1 });
    expect(await store.getAccount(account.id)).toBeNull();
    expect(calls).toEqual(Array(3).fill('1 links, 1 sessions, account there'));
    // The auth layer removes every session itself: no session is revoked one by one.
    expect(revoked).toEqual([]);
  });
  it('a takeover deletes the other account only if it is still empty then: a server that registered or wrote meanwhile keeps it', async () => {
    /** A store in which the other account's server acts just after the takeover check looked at that account's devices. */
    class RacingStore extends MemoryStore {
      meanwhile: (() => Promise<void>) | null = null;
      override async listDevices(accountId: string) {
        const out = await super.listDevices(accountId);
        const act = this.meanwhile;
        this.meanwhile = null;
        await act?.();
        return out;
      }
    }
    for (const what of ['registers', 'writes the list'] as const) {
      const store = new RacingStore();
      const d = new AccountDomain({ store });
      const { account: mine } = await d.signIn(ADA_GOOGLE);
      const { account: other } = await d.signIn(ADA_GITHUB);
      const at = '2026-11-04T22:00:00.000Z';
      store.meanwhile = async () => {
        if (what === 'registers') await store.putDevice({ id: newId('dev'), accountId: other.id, alias: 'linux-server-1', sessionId: 'sess_x', report: LINUX_REPORT, registeredAt: at, lastContactAt: at });
        else await store.putPluginListIfRevision({ accountId: other.id, revision: 1, plugins: [REGISTRY_PLUGIN], updatedAt: at }, 0);
      };
      const refused = await expectCode(d.takeOver(mine.id, 'github', ADA_GITHUB.subject), 'account_not_empty');
      expect(refused.detail, what).toEqual(what === 'registers' ? { plugins: 0, devices: 1 } : { plugins: 1, devices: 0 });
      expect(await store.getAccount(other.id), what).not.toBeNull();
      expect(await store.findLink('github', ADA_GITHUB.subject), what).toMatchObject({ accountId: other.id });
      expect((await d.listLinks(mine.id)).map((l) => l.provider), what).toEqual(['google']);
    }
  });
  it('refuses an expired session', async () => {
    const d = new AccountDomain({ store: new MemoryStore() });
    const { account } = await d.signIn(ADA_GOOGLE);
    await expectCode(d.observeSession({ ...principal(account.id, 'browser'), expiresAt: '2000-01-01T00:00:00.000Z' }), 'unauthorized');
  });
});
