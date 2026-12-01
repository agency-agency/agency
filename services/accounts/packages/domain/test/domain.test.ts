import { describe, expect, it } from 'vitest';
import { AccountDomain, MemoryStore } from '../src/index.ts';
import { ADA_GOOGLE, ADA_GITHUB, expectCode, principal, runStoreConformance } from '../src/conformance.ts';

runStoreConformance('MemoryStore', async () => ({ store: new MemoryStore() }));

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
  it('refuses an expired session', async () => {
    const d = new AccountDomain({ store: new MemoryStore() });
    const { account } = await d.signIn(ADA_GOOGLE);
    await expectCode(d.observeSession({ ...principal(account.id, 'browser'), expiresAt: '2000-01-01T00:00:00.000Z' }), 'unauthorized');
  });
});
