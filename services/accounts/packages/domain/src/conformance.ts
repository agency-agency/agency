// Store conformance suite. Variants (Kysely SQLite, D1) call
//   runStoreConformance('sqlite', async () => ({ store }))
// from their own vitest files. Covers the store primitives and the domain rules on top of them,
// including the cross-user isolation matrix.
import { describe, expect, it } from 'vitest';
import { PLUGIN_LIST_MAX_BYTES, PLUGIN_LIST_MAX_ENTRIES, type DeviceCapabilityReport, type PluginEntry } from '@cordis-accounts/contracts';
import { AccountDomain, type Principal, type ProviderIdentity } from './domain.ts';
import { DomainError, type ErrorCode } from './errors.ts';
import { newId, opaqueId } from './ids.ts';
import type { AccountStore, DomainEvent } from './store.ts';

export interface StoreUnderTest {
  store: AccountStore;
  /** Optional teardown (close a database). */
  close?: () => Promise<void>;
}

export const LINUX_REPORT: DeviceCapabilityReport = {
  schema: 'device-capability/1',
  platform: 'linux',
  arch: 'x86_64',
  dshVersion: '0.2.2-alpha.3',
  nodeVersion: 'v24.21.0',
  capabilities: ['plugins.install', 'device-code.signin'],
  requiresDomicile: [],
  unavailableOnPlatform: [],
  reportedAt: '2026-11-04T22:00:00Z',
  provenance: 'measured',
};

// Synthetic people (packages/contracts/fixtures/users.json). Their providers share one email, which the domain never takes.
export const ADA_GOOGLE: ProviderIdentity = { provider: 'google', subject: '100000000000000000001', displayName: 'Ada Fixture' };
export const ADA_GITHUB: ProviderIdentity = { provider: 'github', subject: '4100001', displayName: 'Ada Fixture', providerLogin: 'ada-gh' };
export const BRAM_GITHUB: ProviderIdentity = { provider: 'github', subject: '4100002', displayName: 'Bram Fixture', providerLogin: 'bram-gh' };

/** A registry plugin and a Git plugin, as a server writes them. */
export const REGISTRY_PLUGIN: PluginEntry = { name: '@cordis-accounts/chain-greeter', spec: '^1.0.0', source: 'registry', location: null, enabled: true };
export const GIT_PLUGIN: PluginEntry = { name: 'git-greeter', spec: '0123456789abcdef0123456789abcdef01234567', source: 'git', location: 'https://example.invalid/owner/git-greeter.git', enabled: false };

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
    plugins: await store.getPluginList(accountId),
  });
}

export function runStoreConformance(name: string, make: () => Promise<StoreUnderTest>): void {
  async function setup(opts: { clock?: () => Date } = {}) {
    const sut = await make();
    const events: DomainEvent[] = [];
    const revoked: string[] = [];
    const domain = new AccountDomain({
      store: sut.store,
      events: { emit: async (e) => void events.push(e) },
      sessionRevoker: { revoke: async (id) => void revoked.push(id) },
      ...(opts.clock ? { clock: opts.clock } : {}),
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

      it('updateAccount replaces the display name and avatar of an existing account only', async () => {
        const { store, close } = await setup();
        const id = newId('acct');
        await store.createAccount({ id, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'Ada Fixture', avatarUrl: 'https://example.invalid/a.png' });
        await store.updateAccount({ id, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'Ada Renamed' });
        expect(await store.getAccount(id)).toEqual({ id, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'Ada Renamed' });
        const missing = newId('acct');
        await store.updateAccount({ id: missing, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'Nobody' });
        expect(await store.getAccount(missing)).toBeNull();
        await close?.();
      });

      it('plugin list: one row per account, written only over the revision it names', async () => {
        const { store, close } = await setup();
        const a = newId('acct');
        const b = newId('acct');
        for (const id of [a, b]) await store.createAccount({ id, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'X' });
        const at = '2026-11-04T22:00:00.000Z';
        expect(await store.getPluginList(a)).toBeNull();
        expect(await store.putPluginListIfRevision({ accountId: a, revision: 1, plugins: [REGISTRY_PLUGIN], updatedAt: at }, 0)).toBe(true);
        expect(await store.putPluginListIfRevision({ accountId: a, revision: 1, plugins: [], updatedAt: at }, 0)).toBe(false);
        expect(await store.putPluginListIfRevision({ accountId: a, revision: 3, plugins: [], updatedAt: at }, 2)).toBe(false);
        expect(await store.putPluginListIfRevision({ accountId: a, revision: 2, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN], updatedAt: at }, 1)).toBe(true);
        expect(await store.getPluginList(a)).toEqual({ accountId: a, revision: 2, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN], updatedAt: at });
        expect(await store.getPluginList(b)).toBeNull();
        // No list for an account that does not exist.
        const gone = newId('acct');
        expect(await store.putPluginListIfRevision({ accountId: gone, revision: 1, plugins: [], updatedAt: at }, 0)).toBe(false);
        expect(await store.getPluginList(gone)).toBeNull();
        await store.deleteAccountCascade(a);
        expect(await store.getPluginList(a)).toBeNull();
        await close?.();
      });

      it('plugin list: of writers racing over one revision, exactly one wins, the first write included', async () => {
        const { store, close } = await setup();
        const a = newId('acct');
        await store.createAccount({ id: a, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'X' });
        const at = '2026-11-04T22:00:00.000Z';
        for (const expected of [0, 1]) {
          const won = await Promise.all(
            Array.from({ length: 12 }, (_, i) => store.putPluginListIfRevision({ accountId: a, revision: expected + 1, plugins: [{ ...REGISTRY_PLUGIN, spec: `^1.${i}.0` }], updatedAt: at }, expected)),
          );
          expect(won.filter(Boolean), `writers over revision ${expected}`).toHaveLength(1);
          expect(await store.getPluginList(a)).toEqual({ accountId: a, revision: expected + 1, plugins: [{ ...REGISTRY_PLUGIN, spec: `^1.${won.indexOf(true)}.0` }], updatedAt: at });
        }
        await close?.();
      });

      it('plugin list: a list at the size ceiling comes back unchanged', async () => {
        const { store, close } = await setup();
        const a = newId('acct');
        await store.createAccount({ id: a, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'X' });
        // Under the entry ceiling, up to the byte ceiling in UTF-8, with characters outside ASCII.
        const plugins: PluginEntry[] = [];
        const bytes = () => new TextEncoder().encode(JSON.stringify(plugins)).length;
        for (let i = 0; bytes() < PLUGIN_LIST_MAX_BYTES - 400; i++) {
          plugins.push({ ...GIT_PLUGIN, name: `git-greeter-${i}`, location: `https://example.invalid/owner/${'é'.repeat(60)}/git-greeter-${i}.git` });
        }
        expect(plugins.length).toBeLessThanOrEqual(PLUGIN_LIST_MAX_ENTRIES);
        const list = { accountId: a, revision: 1, plugins, updatedAt: '2026-11-04T22:00:00.000Z' };
        expect(await store.putPluginListIfRevision(list, 0)).toBe(true);
        expect(await store.getPluginList(a)).toEqual(list);
        await close?.();
      });

      it('insertLink: of sign-ins racing for one identity, exactly one links it', async () => {
        const { store, close } = await setup();
        const now = '2026-11-04T22:00:00.000Z';
        const ids = Array.from({ length: 8 }, () => newId('acct'));
        for (const id of ids) await store.createAccount({ id, createdAt: now, displayName: 'X' });
        const linked = await Promise.all(ids.map((accountId) => store.insertLink({ id: newId('link'), accountId, provider: 'github', subject: '4100001', linkedAt: now, lastSeenAt: now })));
        expect(linked.filter(Boolean)).toHaveLength(1);
        expect((await store.findLink('github', '4100001'))?.accountId).toBe(ids[linked.indexOf(true)]);
        await close?.();
      });

      it('lookups match provider and subject exactly, case included, and a missing row reads as null', async () => {
        const { store, close } = await setup();
        const a = newId('acct');
        const now = '2026-11-04T22:00:00.000Z';
        await store.createAccount({ id: a, createdAt: now, displayName: 'X' });
        const link = { id: newId('link'), accountId: a, provider: 'google' as const, subject: 'AbC123', linkedAt: now, lastSeenAt: now };
        expect(await store.insertLink(link)).toBe(true);
        expect(await store.findLink('google', 'AbC123')).toEqual(link);
        expect(await store.findLink('google', 'abc123')).toBeNull();
        expect(await store.findLink('github', 'AbC123')).toBeNull();
        expect(await store.insertLink({ ...link, id: newId('link'), subject: 'abc123' })).toBe(true);
        expect(await store.getDevice(newId('dev'))).toBeNull();
        expect(await store.findDeviceBySession(opaqueId('sess'))).toBeNull();
        expect(await store.getSession(opaqueId('sess'))).toBeNull();
        expect(await store.listDevices(newId('acct'))).toEqual([]);
        expect(await store.listSessions(newId('acct'))).toEqual([]);
        await close?.();
      });

      it('setSessionExpiry changes the expiry alone, keeps a revocation, and makes nothing of an unknown id', async () => {
        const { store, close } = await setup();
        const a = newId('acct');
        await store.createAccount({ id: a, createdAt: '2026-11-04T22:00:00.000Z', displayName: 'X' });
        const s = {
          id: opaqueId('sess'),
          accountId: a,
          kind: 'device' as const,
          deviceId: newId('dev'),
          createdAt: '2026-11-04T22:00:00.000Z',
          expiresAt: '2026-12-01T00:00:00.000Z',
          userAgent: 'agency/1',
          revokedAt: '2026-11-05T00:00:00.000Z',
        };
        await store.putSession(s);
        await store.setSessionExpiry(s.id, '2027-06-01T00:00:00.000Z');
        expect(await store.getSession(s.id)).toEqual({ ...s, expiresAt: '2027-06-01T00:00:00.000Z' });
        const unknown = opaqueId('sess');
        await store.setSessionExpiry(unknown, '2027-06-01T00:00:00.000Z');
        expect(await store.getSession(unknown)).toBeNull();
        expect(await store.listSessions(a)).toHaveLength(1);
        await close?.();
      });

      it('putDevice and putSession replace the row with that id; the account holds it once', async () => {
        const { store, domain, close } = await setup();
        const { account, dp, device } = await withDevice(domain, ADA_GITHUB);
        const seen = { ...device, lastContactAt: '2026-11-06T00:00:00.000Z', revokedAt: '2026-11-07T00:00:00.000Z' };
        await store.putDevice(seen);
        expect(await store.listDevices(account.id)).toEqual([seen]);
        expect(await store.getDevice(device.id)).toEqual(seen);
        expect(await store.findDeviceBySession(dp.sessionId)).toEqual(seen);
        const [session] = await store.listSessions(account.id);
        await store.putSession({ ...session, userAgent: 'agency/2' });
        expect(await store.listSessions(account.id)).toEqual([{ ...session, userAgent: 'agency/2' }]);
        await close?.();
      });

      it('putDevice and putSession never take back a revocation, and putSession never drops the bound device', async () => {
        const { store, domain, close } = await setup();
        const { account, dp, device } = await withDevice(domain, ADA_GITHUB);
        const session = (await store.getSession(dp.sessionId))!;
        const { deviceId, ...unbound } = session;
        await domain.revokeDevice(account.id, device.id);
        // Copies read before the registration or the revocation, written after it.
        await store.putSession({ ...unbound, userAgent: 'agency/2' });
        await store.putDevice({ ...device, lastContactAt: '2026-11-06T00:00:00.000Z' });
        expect(await store.getSession(dp.sessionId)).toEqual({ ...unbound, deviceId, userAgent: 'agency/2', revokedAt: expect.any(String) });
        expect(await store.getDevice(device.id)).toEqual({ ...device, lastContactAt: '2026-11-06T00:00:00.000Z', revokedAt: expect.any(String) });
        await close?.();
      });

      for (const [name, method, ends] of [
        ['revoked before its device is written', 'putDevice', false],
        ['revoked before its device is bound to it', 'putSession', false],
        ['registered while the revocation is being written', 'putSession', true],
      ] as const) {
        it(`a server's session ${name} stays revoked, and so does the server`, async () => {
          const { store, close } = await setup();
          let meanwhile: (() => Promise<unknown>) | null = null;
          // The store, but the first `method` call lets the other request run just before it writes.
          const racing = new Proxy(store, {
            get(target, key) {
              const value = Reflect.get(target, key) as unknown;
              if (typeof value !== 'function') return value;
              return async (...args: unknown[]) => {
                const act = key === method ? meanwhile : null;
                if (act) {
                  meanwhile = null;
                  await act();
                }
                return Reflect.apply(value, target, args) as unknown;
              };
            },
          });
          const domain = new AccountDomain({ store: racing });
          const { account } = await domain.signIn(ADA_GITHUB);
          const dp = principal(account.id, 'device');
          await domain.observeSession(dp);
          const register = () => domain.registerDevice(dp, LINUX_REPORT);
          const revoke = () => domain.revokeSession(account.id, dp.sessionId);
          meanwhile = ends ? register : revoke;
          if (ends) await revoke();
          else await expectCode(register(), 'device_revoked');
          expect((await store.getSession(dp.sessionId))?.revokedAt).toBeDefined();
          await expectCode(domain.observeSession(dp), 'device_revoked');
          expect((await store.listDevices(account.id)).map((d) => typeof d.revokedAt)).toEqual(['string']);
          expect(await domain.listSessions(account.id)).toEqual([]);
          await close?.();
        });
      }

      it('deleteAccountCascade of an account that does not exist removes nothing', async () => {
        const { store, domain, close } = await setup();
        const { account } = await withDevice(domain, ADA_GITHUB);
        const before = await accountFingerprint(store, account.id);
        expect(await store.deleteAccountCascade(newId('acct'))).toEqual({ links: 0, devices: 0, sessions: [] });
        expect(await accountFingerprint(store, account.id)).toBe(before);
        await close?.();
      });

      it('an empty account is deleted only while it holds no plugin entry and no signed-in device', async () => {
        const { store, close } = await setup();
        const at = '2026-11-04T22:00:00.000Z';
        const make = async () => {
          const id = newId('acct');
          await store.createAccount({ id, createdAt: at, displayName: 'X' });
          await store.insertLink({ id: newId('link'), accountId: id, provider: 'github', subject: String(Math.floor(Math.random() * 1e9)), linkedAt: at, lastSeenAt: at });
          return id;
        };
        const device = (accountId: string, revokedAt?: string) => ({
          id: newId('dev'), accountId, alias: 'linux-server-1', sessionId: opaqueId('sess'), report: LINUX_REPORT,
          registeredAt: at, lastContactAt: at, ...(revokedAt ? { revokedAt } : {}),
        });
        const withEntry = await make();
        expect(await store.putPluginListIfRevision({ accountId: withEntry, revision: 1, plugins: [REGISTRY_PLUGIN], updatedAt: at }, 0)).toBe(true);
        const withServer = await make();
        await store.putDevice(device(withServer));
        for (const id of [withEntry, withServer]) {
          const before = await accountFingerprint(store, id);
          expect(await store.deleteEmptyAccountCascade(id)).toBeNull();
          expect(await accountFingerprint(store, id)).toBe(before);
          expect(await store.getAccount(id)).not.toBeNull();
        }
        // An emptied list and a signed-out server do not hold the account.
        const emptied = await make();
        expect(await store.putPluginListIfRevision({ accountId: emptied, revision: 1, plugins: [], updatedAt: at }, 0)).toBe(true);
        await store.putDevice(device(emptied, at));
        expect(await store.deleteEmptyAccountCascade(emptied)).toEqual({ links: 1, devices: 1, sessions: [] });
        expect(await store.getAccount(emptied)).toBeNull();
        expect(await store.getPluginList(emptied)).toBeNull();
        expect(await store.listDevices(emptied)).toEqual([]);
        expect(await store.deleteEmptyAccountCascade(emptied)).toBeNull();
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

      it('each sign-in refreshes the login, display name and avatar of that identity, and stores no e-mail', async () => {
        const { domain, store, close } = await setup();
        const first = await domain.signIn(ADA_GITHUB);
        expect(first.account.links[0]).toMatchObject({ subject: '4100001', providerLogin: 'ada-gh', displayName: 'Ada Fixture' });
        expect(first.account.links[0].avatarUrl).toBeUndefined();
        const renamed = { ...ADA_GITHUB, providerLogin: 'ada-renamed', displayName: 'Ada Renamed', avatarUrl: 'https://example.invalid/ada.png' };
        const again = await domain.signIn(renamed);
        expect(again).toMatchObject({ created: false, account: { id: first.account.id, displayName: 'Ada Renamed', avatarUrl: 'https://example.invalid/ada.png' } });
        expect(again.account.links).toEqual([
          { ...first.account.links[0], providerLogin: 'ada-renamed', displayName: 'Ada Renamed', avatarUrl: 'https://example.invalid/ada.png', lastSeenAt: again.account.links[0].lastSeenAt },
        ]);
        // A refresh outside a sign-in never creates an account.
        expect(await domain.refreshIdentity({ ...ADA_GITHUB, providerLogin: 'ada-gh' })).toBe(true);
        expect((await domain.getAccount(first.account.id)).links[0].providerLogin).toBe('ada-gh');
        expect((await domain.getAccount(first.account.id)).avatarUrl).toBeUndefined();
        expect(await domain.refreshIdentity(BRAM_GITHUB)).toBe(false);
        expect(await store.findLink('github', BRAM_GITHUB.subject)).toBeNull();
        expect(await accountFingerprint(store, first.account.id)).not.toContain('@');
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

      it('a server signs itself out; its credential cannot remove another server', async () => {
        const { domain, store, close } = await setup();
        const { account, dp, device } = await withDevice(domain, ADA_GOOGLE);
        const other = principal(account.id, 'device');
        await domain.observeSession(other);
        const second = await domain.registerDevice(other, { ...LINUX_REPORT, arch: 'aarch64' });
        await expectCode(domain.signOutDevice(dp, second.id), 'browser_session_required');
        await expectCode(domain.signOutDevice(principal(account.id, 'browser'), device.id), 'browser_session_required');
        expect((await store.getDevice(second.id))?.revokedAt).toBeUndefined();
        expect((await domain.signOutDevice(dp, device.id)).revokedAt).toBeDefined();
        await expectCode(domain.observeSession(dp), 'device_revoked');
        await domain.observeSession(other); // the other server is still signed in
        await close?.();
      });

      it('a renewed session keeps its place in the session list past its first expiry', async () => {
        let now = Date.parse('2026-11-04T22:00:00.000Z');
        const { domain, close } = await setup({ clock: () => new Date(now) });
        const { account } = await domain.signIn(ADA_GOOGLE);
        const day = 86_400_000;
        const dp: Principal = { ...principal(account.id, 'device'), createdAt: new Date(now).toISOString(), expiresAt: new Date(now + day).toISOString() };
        await domain.observeSession(dp);
        const device = await domain.registerDevice(dp, LINUX_REPORT);
        // Used again on the next days: the auth layer moves its expiry on each time.
        now += day / 2;
        await domain.observeSession({ ...dp, expiresAt: new Date(now + day).toISOString() });
        now += day;
        await domain.observeSession({ ...dp, expiresAt: new Date(now + day).toISOString() });
        const listed = await domain.listSessions(account.id);
        expect(listed.map((x) => [x.id, x.deviceId, x.expiresAt])).toEqual([[dp.sessionId, device.id, new Date(now + day).toISOString()]]);
        // An older expiry never moves it back; a revocation is not undone by a later renewal.
        await domain.observeSession({ ...dp, expiresAt: new Date(now + day / 2).toISOString() });
        expect((await domain.listSessions(account.id))[0].expiresAt).toBe(new Date(now + day).toISOString());
        await domain.revokeDevice(account.id, device.id);
        await expectCode(domain.observeSession({ ...dp, expiresAt: new Date(now + 2 * day).toISOString() }), 'device_revoked');
        expect(await domain.listSessions(account.id)).toEqual([]);
        await close?.();
      });

      it('heartbeat only from the device session itself, and it writes nothing (no last-seen)', async () => {
        let now = Date.parse('2026-11-04T22:00:00.000Z');
        const { domain, store, close } = await setup({ clock: () => new Date(now) });
        const { account, dp, device } = await withDevice(domain, ADA_GOOGLE);
        now += 3_600_000;
        const hb = await domain.heartbeat(dp, device.id);
        expect(hb).toEqual(device);
        expect(await store.getDevice(device.id)).toEqual(device);
        await expectCode(domain.heartbeat(principal(account.id, 'browser'), device.id), 'forbidden');
        await close?.();
      });

      it('plugin list: the server writes over the revision it read; checks, ceiling and stale writes are refused', async () => {
        const { domain, close } = await setup();
        const { account, dp } = await withDevice(domain, ADA_GOOGLE);
        expect(await domain.getPluginList(account.id)).toEqual({ revision: 0, plugins: [] });
        const put = (ifMatch: string | null, plugins: unknown) => domain.putPluginList(dp, ifMatch, { plugins });
        expect(await put('"0"', [REGISTRY_PLUGIN])).toEqual({ written: true, list: { revision: 1, plugins: [REGISTRY_PLUGIN] } });
        expect(await put('"1"', [REGISTRY_PLUGIN, GIT_PLUGIN])).toEqual({ written: true, list: { revision: 2, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN] } });
        // A stale or unreadable If-Match writes nothing and answers the stored list.
        for (const stale of ['"1"', '"3"', 'W/"2"', '*', '2', '"02"'])
          expect(await put(stale, [])).toEqual({ written: false, list: { revision: 2, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN] } });
        await expectCode(put(null, []), 'precondition_required');
        await expectCode(domain.putPluginList(principal(account.id, 'browser'), '"2"', { plugins: [] }), 'device_session_required');
        await expectCode(domain.putPluginList(dp, '"2"', [REGISTRY_PLUGIN]), 'invalid_request');
        await expectCode(domain.putPluginList(dp, '"2"', { plugins: [], revision: 2 }), 'invalid_request');
        const refused = await expectCode(put('"2"', [REGISTRY_PLUGIN, { ...GIT_PLUGIN, spec: 'main' }]), 'plugin_rejected');
        expect(refused.detail).toEqual({ entry: 1, name: 'git-greeter', check: 'spec' });
        const many = Array.from({ length: 1001 }, (_, i) => ({ ...REGISTRY_PLUGIN, name: `plugin-${i}` }));
        expect((await expectCode(put('"2"', many), 'payload_too_large')).detail).toEqual({ limit: 'entries', max: 1000 });
        expect(await put('"2"', many.slice(0, 1000))).toMatchObject({ written: true, list: { revision: 3 } });
        expect(await put('"3"', [])).toEqual({ written: true, list: { revision: 4, plugins: [] } });
        await close?.();
      });

      it('cross-user isolation matrix: every foreign id is not found and nothing changes', async () => {
        const { domain, store, close } = await setup();
        const A = await withDevice(domain, ADA_GOOGLE);
        const B = await withDevice(domain, BRAM_GITHUB);
        await domain.putPluginList(A.dp, '"0"', { plugins: [REGISTRY_PLUGIN] });
        const before = await accountFingerprint(store, A.account.id);
        const [linkA] = await domain.listLinks(A.account.id);
        const bId = B.account.id;
        const bp = B.dp;

        await expectCode(domain.revokeDevice(bId, A.device.id), 'not_found');
        await expectCode(domain.heartbeat(bp, A.device.id), 'not_found');
        await expectCode(domain.unlinkProvider(bId, linkA.id), 'not_found');
        await expectCode(domain.linkProvider(bId, ADA_GOOGLE), 'link_conflict');
        // A session presented with the wrong account is refused
        await expectCode(domain.observeSession({ ...A.dp, accountId: bId }), 'unauthorized');
        // B's list is B's own: its first write starts at revision 0 and leaves A's list alone.
        expect(await domain.getPluginList(bId)).toEqual({ revision: 0, plugins: [] });
        expect(await domain.putPluginList(bp, '"0"', { plugins: [GIT_PLUGIN] })).toEqual({ written: true, list: { revision: 1, plugins: [GIT_PLUGIN] } });
        expect(await domain.getPluginList(A.account.id)).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN] });

        expect((await domain.listDevices(bId)).map((d) => d.id)).toEqual([B.device.id]);
        expect(await accountFingerprint(store, A.account.id)).toBe(before);
        await close?.();
      });

      it('deletion cascade removes everything the account owns and nothing else', async () => {
        const { domain, store, events, revoked, close } = await setup();
        const A = await withDevice(domain, ADA_GOOGLE);
        const B = await withDevice(domain, BRAM_GITHUB);
        await domain.linkProvider(A.account.id, ADA_GITHUB);
        await domain.putPluginList(A.dp, '"0"', { plugins: [REGISTRY_PLUGIN] });
        await domain.putPluginList(B.dp, '"0"', { plugins: [GIT_PLUGIN] });
        const bBefore = await accountFingerprint(store, B.account.id);

        const r = await domain.deleteAccount(A.account.id);
        expect(r).toEqual({ devices: 1, links: 2, sessions: 1 });
        expect(await store.getAccount(A.account.id)).toBeNull();
        expect(await store.listDevices(A.account.id)).toEqual([]);
        expect(await store.listLinks(A.account.id)).toEqual([]);
        expect(await store.listSessions(A.account.id)).toEqual([]);
        expect(await store.getPluginList(A.account.id)).toBeNull();
        expect(revoked).toContain(A.dp.sessionId);
        // account.deleted goes to the sinks; the store keeps none of the account's events, B's stay.
        expect(events.at(-1)).toMatchObject({ type: 'account.deleted', accountId: A.account.id });
        expect(await store.listEvents({ accountId: A.account.id })).toEqual([]);
        expect((await store.listEvents({ accountId: B.account.id })).length).toBeGreaterThan(0);
        await expectCode(domain.observeSession(A.dp), 'unauthorized');
        // The google subject is free again: a new sign-in is a brand-new account.
        const fresh = await domain.signIn(ADA_GOOGLE);
        expect(fresh.created).toBe(true);
        expect(fresh.account.id).not.toBe(A.account.id);
        expect(await accountFingerprint(store, B.account.id)).toBe(bBefore);
        await close?.();
      });

      it('takeover: an empty account holding the sign-in is deleted and the sign-in attached', async () => {
        const { domain, store, events, close } = await setup();
        const { account: a } = await domain.signIn(ADA_GOOGLE);
        const { account: b } = await domain.signIn(BRAM_GITHUB);
        const check = await domain.takeoverCheck(a.id, 'github', BRAM_GITHUB.subject);
        expect(check).toMatchObject({ refusal: null, identity: { provider: 'github', subject: BRAM_GITHUB.subject, accountId: b.id }, account: { id: b.id, plugins: 0, devices: 0 } });
        const link = await domain.takeOver(a.id, 'github', BRAM_GITHUB.subject);
        expect(link).toMatchObject({ accountId: a.id, provider: 'github', subject: BRAM_GITHUB.subject, providerLogin: 'bram-gh' });
        expect(await store.getAccount(b.id)).toBeNull();
        expect((await domain.listLinks(a.id)).map((l) => l.provider).sort()).toEqual(['github', 'google']);
        expect(events.filter((e) => e.type === 'account.deleted').map((e) => e.accountId)).toEqual([b.id]);
        await close?.();
      });

      it('takeover: refused when the other account holds a plugin entry or a server, and nothing changes', async () => {
        const { domain, store, close } = await setup();
        const { account: a } = await domain.signIn(ADA_GOOGLE);
        const B = await withDevice(domain, BRAM_GITHUB);
        const aBefore = await accountFingerprint(store, a.id);
        // A server only.
        let bBefore = await accountFingerprint(store, B.account.id);
        expect((await domain.takeoverCheck(a.id, 'github', BRAM_GITHUB.subject)).refusal).toBe('account_not_empty');
        let err = await expectCode(domain.takeOver(a.id, 'github', BRAM_GITHUB.subject), 'account_not_empty');
        expect(err.detail).toEqual({ plugins: 0, devices: 1 });
        expect(await accountFingerprint(store, B.account.id)).toBe(bBefore);
        // A plugin entry only (the server removed: a removed server does not count).
        await domain.putPluginList(B.dp, '"0"', { plugins: [REGISTRY_PLUGIN] });
        await domain.revokeDevice(B.account.id, B.device.id);
        bBefore = await accountFingerprint(store, B.account.id);
        err = await expectCode(domain.takeOver(a.id, 'github', BRAM_GITHUB.subject), 'account_not_empty');
        expect(err.detail).toEqual({ plugins: 1, devices: 0 });
        expect(await accountFingerprint(store, B.account.id)).toBe(bBefore);
        expect(await accountFingerprint(store, a.id)).toBe(aBefore);
        await close?.();
      });

      it('takeover: refused when this account already has that provider; nothing to take over is not_found', async () => {
        const { domain, store, close } = await setup();
        const { account: a } = await domain.signIn(ADA_GOOGLE);
        await domain.linkProvider(a.id, ADA_GITHUB);
        const { account: b } = await domain.signIn(BRAM_GITHUB);
        expect((await domain.takeoverCheck(a.id, 'github', BRAM_GITHUB.subject)).refusal).toBe('provider_already_linked');
        await expectCode(domain.takeOver(a.id, 'github', BRAM_GITHUB.subject), 'provider_already_linked');
        expect(await store.getAccount(b.id)).not.toBeNull();
        await expectCode(domain.takeoverCheck(a.id, 'github', ADA_GITHUB.subject), 'not_found'); // already this account's
        await expectCode(domain.takeoverCheck(a.id, 'google', '100000000000000000099'), 'not_found'); // nobody's
        await close?.();
      });
    });
  });
}
