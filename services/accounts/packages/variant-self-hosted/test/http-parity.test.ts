// Real loopback HTTP, identical security checks for each SQL engine. Providers and people
// are synthetic; snapshot uploads use the full accounts-tree/0 validator.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Account, Device, ProfileSnapshot, ProfileSnapshotUpload, Session } from '@cordis-accounts/contracts';
import { mockProviders } from '@cordis-accounts/auth';
import { LINUX_REPORT } from '@cordis-accounts/domain/conformance';
import { findUser, loadFixtureUsers, startMocks, type Mocks } from '@cordis-accounts/mock-providers';
import { fixtureSnapshot } from '../../core/src/fixtures.ts';
import type { DatabaseConfig } from '../src/db.ts';
import { startServer, type RunningServer } from '../src/server.ts';
import { postgresDatabase } from './postgres.ts';

class Browser {
  cookies = new Map<string, string>();
  accountId = '';
  store(response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0];
      const at = pair.indexOf('=');
      const name = pair.slice(0, at), value = pair.slice(at + 1);
      if (!value || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}
type Credential = Browser | string;
type RequestOptions = { method?: string; body?: unknown; headers?: Record<string, string> };
type Host = { token: string; device: Device; upload: ProfileSnapshotUpload; snapshot: ProfileSnapshot; serviceToken: string };

const backends: Array<DatabaseConfig['kind']> = ['sqlite', 'pglite'];
if (process.env.CA_TEST_POSTGRES_URL !== undefined) backends.push('postgres');

describe.each(backends)('%s HTTP account parity', (kind) => {
  let mocks: Mocks;
  let server: RunningServer;
  let postgres: Awaited<ReturnType<typeof postgresDatabase>> | undefined;
  const ada = new Browser(), bram = new Browser();
  let adaHost: Host, bramHost: Host;

  async function request(path: string, credential?: Credential, options: RequestOptions = {}) {
    const headers = new Headers({ origin: server.url, ...options.headers });
    if (typeof credential === 'string') headers.set('authorization', `Bearer ${credential}`);
    else if (credential) headers.set('cookie', [...credential.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    if (options.body !== undefined) headers.set('content-type', 'application/json');
    const response = await fetch(new URL(path, server.url), {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'), headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}), redirect: 'manual',
    });
    if (credential instanceof Browser) credential.store(response);
    return response;
  }
  async function json(path: string, credential: Credential, options?: RequestOptions) {
    const response = await request(path, credential, options);
    expect(response.status, `${path}: ${await response.clone().text()}`).toBeLessThan(300);
    return response.json();
  }
  async function signIn(browser: Browser, provider: 'google' | 'github', user = 'ada', linking = false) {
    const start = await json(linking ? '/api/auth/link-social' : '/api/auth/sign-in/social', browser, { body: { provider, callbackURL: '/' } }) as { url: string };
    const authorize = new URL(start.url);
    expect(authorize.origin).toBe(provider === 'google' ? mocks.google.issuer : mocks.github.url);
    authorize.searchParams.set('user', user);
    const redirect = await fetch(authorize, { redirect: 'manual' });
    const callback = new URL(redirect.headers.get('location')!);
    expect(callback.origin).toBe(server.url);
    const response = await request(callback.pathname + callback.search, browser);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).not.toContain('error=');
    const account = Account.parse(await json('/v1/me', browser));
    browser.accountId = account.id;
    return { account, callback: callback.pathname + callback.search };
  }
  async function fingerprint(accountId: string) {
    const { store, blobs, db } = server.service;
    const snapshots = await store.listSnapshots(accountId);
    const sql = db.db as any;
    const data = {
      account: await store.getAccount(accountId), links: await store.listLinks(accountId),
      devices: await store.listDevices(accountId), sessions: await store.listSessions(accountId),
      snapshots, head: await store.getHead(accountId), slots: await store.listKeySlots(accountId),
      events: await store.listEvents({ accountId }),
      blobs: await Promise.all(snapshots.map(async (s) => [s.blobKey, [...(await blobs.get(s.blobKey)) ?? []]])),
      authUser: await sql.selectFrom('user').selectAll().where('id', '=', accountId).execute(),
      authLinks: await sql.selectFrom('account').selectAll().where('userId', '=', accountId).orderBy('id').execute(),
      authSessions: await sql.selectFrom('session').selectAll().where('userId', '=', accountId).orderBy('id').execute(),
    };
    // Failed comparisons print only hashes, never credential material from database rows.
    return createHash('sha256').update(JSON.stringify(data)).digest('hex');
  }
  async function makeHost(browser: Browser, label: string): Promise<Host> {
    const code = await json('/api/auth/device/code', browser, { body: { client_id: 'cordis-host', scope: 'device' } }) as { user_code: string; device_code: string };
    await json(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, browser);
    await json('/api/auth/device/approve', browser, { body: { userCode: code.user_code } });
    const grant = await json('/api/auth/device/token', browser, { body: { client_id: 'cordis-host', device_code: code.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' } }) as { access_token: string };
    const device = Device.parse(await json('/v1/devices/register', grant.access_token, { body: LINUX_REPORT }));
    const fixture = fixtureSnapshot('clean', { accountId: browser.accountId, greeting: label });
    const upload = ProfileSnapshotUpload.parse({ parentId: null, createdByDeviceId: device.id, manifest: fixture.manifest, files: fixture.files });
    const summary = await json('/v1/profile/snapshots', grant.access_token, { method: 'PUT', body: upload, headers: { 'if-match': '""' } }) as { id: string };
    const snapshot = ProfileSnapshot.parse(await json(`/v1/profile/snapshots/${summary.id}`, grant.access_token));
    await json(`/v1/keys/sync/${label}`, browser, { method: 'PUT', body: { keyMaterial: btoa(label.repeat(16)) } });
    const issued = await json('/v1/service-tokens', browser, { body: { service: 'sync' } }) as { token: string };
    return { token: grant.access_token, device, upload, snapshot, serviceToken: issued.token };
  }

  beforeAll(async () => {
    mocks = await startMocks();
    const database: DatabaseConfig = kind === 'postgres'
      ? (postgres = await postgresDatabase('http-parity')).config
      : kind === 'sqlite' ? { kind, path: ':memory:' } : { kind };
    server = await startServer({
      port: 0, database, blobs: { kind: 'db' },
      secret: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
      providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
      services: [{ name: 'sync' }, { name: 'other' }], webhookRetryIntervalMs: 0,
    });
  }, 60_000);
  afterAll(async () => {
    try { await server?.close(); }
    finally {
      try { await postgres?.close(); }
      finally { await mocks?.stop(); }
    }
  });

  it('keeps same-email users separate, requires a session to link, and makes callback replay harmless', async () => {
    const users = loadFixtureUsers();
    expect(findUser(users, 'ada')!.email).toBe(findUser(users, 'bram')!.email);
    await signIn(ada, 'google');
    await signIn(bram, 'github', 'bram');
    expect(ada.accountId).not.toBe(bram.accountId);
    const bramBefore = await fingerprint(bram.accountId);
    expect((await request('/api/auth/link-social', undefined, { body: { provider: 'github', callbackURL: '/' } })).status).toBe(401);
    const { callback } = await signIn(ada, 'github', 'ada', true);
    const before = await fingerprint(ada.accountId);
    await request(callback, ada); // consumed state may be refused; it must not change identity
    expect(await fingerprint(ada.accountId)).toBe(before);
    expect(Account.parse(await json('/v1/me', ada)).links).toHaveLength(2);
    expect(await fingerprint(bram.accountId)).toBe(bramBefore);
  });

  it('unlinks original and alternate logins from auth as well as domain, while retaining the last login', async () => {
    const originalAccountId = ada.accountId;
    for (const provider of ['google', 'github'] as const) {
      const account = Account.parse(await json('/v1/me', ada));
      const link = account.links.find((l) => l.provider === provider)!;
      const selector = provider === 'google' ? { accountId: link.id } : { providerId: provider, accountId: link.subject };
      expect((await request('/api/auth/unlink-account', ada, { body: selector })).status).toBe(200);
      const retained = Account.parse(await json('/v1/me', ada));
      expect(retained.links).toHaveLength(1);
      const last = await request(`/v1/me/links/${retained.links[0].id}/unlink`, ada, { method: 'POST' });
      expect(last.status).toBe(409);
      expect(await last.json()).toMatchObject({ error: 'last_link' });
      const fresh = new Browser();
      await signIn(fresh, provider);
      expect(fresh.accountId).not.toBe(originalAccountId);
      expect((await server.service.store.listLinks(originalAccountId)).some((l) => l.provider === provider)).toBe(false);
      expect((await json('/v1/me', ada) as { id: string }).id).toBe(originalAccountId);
      await json('/v1/me', fresh, { method: 'DELETE' });
      await signIn(ada, provider, 'ada', true); // restore both links for the next case
    }
  });

  it('does not authenticate a selected bearer credential through a browser cookie', async () => {
    const before = await fingerprint(ada.accountId);
    // Better Auth ignores a bearer with a bad signature (or unsupported scheme spacing).
    // A browser cookie must not then become a bearer-authenticated, CSRF-exempt request.
    for (const authorization of ['Bearer invalid.signature', 'Bearer\tinvalid', 'Bearer  invalid']) {
      const response = await request('/v1/keys/sync/confused', ada, {
        method: 'PUT', body: { keyMaterial: btoa('synthetic-key'.repeat(2)) },
        headers: { authorization, origin: 'https://untrusted.example.invalid' },
      });
      expect(response.status, authorization).toBe(401);
      expect(await response.json()).toMatchObject({ error: 'unauthorized' });
    }
    const cookieOnly = await request('/v1/keys/sync/confused', ada, {
      method: 'PUT', body: { keyMaterial: btoa('synthetic-key'.repeat(2)) },
      headers: { origin: 'https://untrusted.example.invalid' },
    });
    expect(cookieOnly.status).toBe(403);
    expect(await cookieOnly.json()).toMatchObject({ error: 'csrf' });
    expect(await fingerprint(ada.accountId)).toBe(before);
  });

  it('concurrent unlink requests from independent browser sessions retain one final identity', async () => {
    const otherBrowser = new Browser();
    await signIn(otherBrowser, 'google');
    expect(otherBrowser.accountId).toBe(ada.accountId);
    const account = Account.parse(await json('/v1/me', ada));
    expect(account.links).toHaveLength(2);
    const responses = await Promise.all(account.links.map((link, i) => request('/api/auth/unlink-account', i === 0 ? ada : otherBrowser, { body: { accountId: link.id } })));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const retained = Account.parse(await json('/v1/me', ada)).links;
    expect(retained).toHaveLength(1);
    expect(await (await server.service.auth.$context).internalAdapter.findAccounts(ada.accountId)).toHaveLength(1);
    const removed = account.links.find((link) => !retained.some((r) => r.id === link.id))!;
    await signIn(ada, removed.provider, 'ada', true);
  });

  it('approves separate device credentials, stores validated snapshots with If-Match, and scopes service tokens', async () => {
    adaHost = await makeHost(ada, 'ada');
    bramHost = await makeHost(bram, 'bram');
    expect(adaHost.device.id).not.toBe(bramHost.device.id);
    expect(adaHost.snapshot.accountId).toBe(ada.accountId);
    expect(bramHost.snapshot.accountId).toBe(bram.accountId);
    const before = await fingerprint(ada.accountId);
    expect((await request('/v1/profile/snapshots', adaHost.token, { method: 'PUT', body: adaHost.upload })).status).toBe(428);
    expect((await request('/v1/profile/snapshots', adaHost.token, { method: 'PUT', body: adaHost.upload, headers: { 'if-match': '""' } })).status).toBe(412);
    expect(await fingerprint(ada.accountId)).toBe(before);
    expect(await json('/v1/service-tokens/verify', bram, { body: { service: 'sync', token: bramHost.serviceToken } })).toMatchObject({ accountId: bram.accountId, service: 'sync' });
    expect((await request('/v1/service-tokens/verify', bram, { body: { service: 'other', token: bramHost.serviceToken } })).status).toBe(401);
  });

  it('denies every supported foreign-object operation without mutating either account', async () => {
    for (const [owner, host, attacker, attackerHost, keyName] of [
      [ada, adaHost, bram, bramHost, 'ada'], [bram, bramHost, ada, adaHost, 'bram'],
    ] as const) {
      const before = [await fingerprint(owner.accountId), await fingerprint(attacker.accountId)];
      const ownerLinks = Account.parse(await json('/v1/me', owner)).links;
      const ownerSessions = Session.array().parse(await json('/v1/sessions', owner));
      const denied: Array<[string, Credential, RequestOptions, number]> = [
        [`/v1/profile/snapshots/${host.snapshot.id}`, attacker, {}, 404],
        [`/v1/devices/${host.device.id}/revoke`, attacker, { method: 'POST' }, 404],
        [`/v1/devices/${host.device.id}/heartbeat`, attackerHost.token, { body: {} }, 404],
        [`/v1/keys/sync/${keyName}`, attacker, {}, 404],
        [`/v1/keys/sync/${keyName}`, attacker, { method: 'DELETE' }, 404],
        ['/v1/profile/snapshots', attackerHost.token, { method: 'PUT', body: host.upload, headers: { 'if-match': '""' } }, 400],
        ['/v1/profile/snapshots', attackerHost.token, { method: 'PUT', body: { ...attackerHost.upload, createdByDeviceId: host.device.id }, headers: { 'if-match': '""' } }, 400],
        [`/v1/devices/${attackerHost.device.id}/heartbeat`, attackerHost.token, { body: { lastSnapshotApplied: host.snapshot.id } }, 400],
        ...ownerLinks.map((l): [string, Credential, RequestOptions, number] => [`/v1/me/links/${l.id}/unlink`, attacker, { method: 'POST' }, 404]),
        ...ownerLinks.flatMap((l): Array<[string, Credential, RequestOptions, number]> => [
          ['/api/auth/unlink-account', attacker, { body: { accountId: l.id } }, 404],
          ['/api/auth/unlink-account', attacker, { body: { providerId: l.provider, accountId: l.subject } }, 404],
        ]),
        ...ownerSessions.flatMap((s): Array<[string, Credential, RequestOptions, number]> => [
          [`/v1/sessions/${s.id}`, attacker, { method: 'DELETE' }, 404],
          [`/v1/sessions/${s.id}/revoke`, attacker, { method: 'POST' }, 404],
        ]),
      ];
      for (const [path, credential, options, status] of denied) expect((await request(path, credential, options)).status, `${options.method ?? 'GET'} ${path}`).toBe(status);
      expect(Device.array().parse(await json('/v1/devices', attacker)).every((d) => d.accountId === attacker.accountId)).toBe(true);
      expect(Session.array().parse(await json('/v1/sessions', attacker)).every((s) => s.accountId === attacker.accountId)).toBe(true);
      expect(await json('/v1/profile/head', attacker)).toEqual({ snapshotId: attackerHost.snapshot.id });
      expect((await json('/v1/profile/snapshots', attacker) as Array<{ id: string }>).map((s) => s.id)).toEqual([attackerHost.snapshot.id]);
      expect((await json('/v1/keys', attacker) as Array<{ keyName: string }>).map((s) => s.keyName)).toEqual([attacker === ada ? 'ada' : 'bram']);
      expect([await fingerprint(owner.accountId), await fingerprint(attacker.accountId)]).toEqual(before);
    }
  });

  it('both account-deletion routes remove auth, domain, blobs and slots while preserving the other user', async () => {
    const bramBefore = await fingerprint(bram.accountId);
    for (const [browser, host, path, method] of [[ada, adaHost, '/v1/me', 'DELETE'], [bram, bramHost, '/api/auth/delete-user', 'POST']] as const) {
      const deleted = await request(path, browser, { method, ...(method === 'POST' ? { body: {} } : {}) });
      expect(deleted.status, await deleted.clone().text()).toBe(200);
      const { store, blobs, auth } = server.service;
      expect(await store.getAccount(browser.accountId)).toBeNull();
      for (const rows of [await store.listLinks(browser.accountId), await store.listDevices(browser.accountId), await store.listSessions(browser.accountId), await store.listSnapshots(browser.accountId), await store.listKeySlots(browser.accountId)]) expect(rows).toEqual([]);
      expect(await store.getHead(browser.accountId)).toBeNull();
      expect(await blobs.get(`${browser.accountId}/${host.snapshot.id}`)).toBeNull();
      const context = await auth.$context;
      expect(await context.internalAdapter.findUserById(browser.accountId)).toBeNull();
      expect(await context.internalAdapter.findAccounts(browser.accountId)).toEqual([]);
      expect(await (server.service.db.db as any).selectFrom('session').select('id').where('userId', '=', browser.accountId).execute()).toEqual([]);
      expect((await request('/v1/me', browser)).status).toBe(401);
      expect((await request('/v1/me', host.token)).status).toBe(401);
      expect((await request('/v1/service-tokens/verify', undefined, { body: { service: 'sync', token: host.serviceToken } })).status).toBe(401);
      if (browser === ada) {
        expect(await fingerprint(bram.accountId)).toBe(bramBefore);
        expect(ProfileSnapshot.parse(await json(`/v1/profile/snapshots/${bramHost.snapshot.id}`, bramHost.token)).accountId).toBe(bram.accountId);
      }
    }
    expect((await request('/v1/health')).status).toBe(200);
    expect((await request('/v1/capabilities/linux')).status).toBe(200);
  });
});
