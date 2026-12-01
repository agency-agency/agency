// Real loopback HTTP security checks over node:sqlite. Providers and people are synthetic.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Account, Device, Session } from '@cordis-accounts/contracts';
import { mockProviders } from '@cordis-accounts/auth';
import { LINUX_REPORT } from '@cordis-accounts/domain/conformance';
import { findUser, loadFixtureUsers, startMocks, type Mocks } from '@cordis-accounts/mock-providers';
import { startServer, type RunningServer } from '../src/server.ts';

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
type Host = { token: string; device: Device };

describe('HTTP account security', () => {
  let mocks: Mocks;
  let server: RunningServer;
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
    const { store, db } = server.service;
    const sql = db.db as any;
    const data = {
      account: await store.getAccount(accountId), links: await store.listLinks(accountId),
      devices: await store.listDevices(accountId), sessions: await store.listSessions(accountId),
      events: await store.listEvents({ accountId }),
      authUser: await sql.selectFrom('user').selectAll().where('id', '=', accountId).execute(),
      authLinks: await sql.selectFrom('account').selectAll().where('userId', '=', accountId).orderBy('id').execute(),
      authSessions: await sql.selectFrom('session').selectAll().where('userId', '=', accountId).orderBy('id').execute(),
    };
    // Failed comparisons print only hashes, never credential material from database rows.
    return createHash('sha256').update(JSON.stringify(data)).digest('hex');
  }
  async function makeHost(browser: Browser): Promise<Host> {
    const code = await json('/api/auth/device/code', browser, { body: { client_id: 'cordis-host', scope: 'device' } }) as { user_code: string; device_code: string };
    await json(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, browser);
    await json('/api/auth/device/approve', browser, { body: { userCode: code.user_code } });
    const grant = await json('/api/auth/device/token', browser, { body: { client_id: 'cordis-host', device_code: code.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' } }) as { access_token: string };
    const device = Device.parse(await json('/v1/devices/register', grant.access_token, { body: LINUX_REPORT }));
    return { token: grant.access_token, device };
  }

  beforeAll(async () => {
    mocks = await startMocks();
    server = await startServer({
      port: 0, database: { path: ':memory:' },
      secret: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),
      providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
    });
  }, 60_000);
  afterAll(async () => {
    try { await server?.close(); }
    finally { await mocks?.stop(); }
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
      const response = await request('/v1/sessions/revoke-others', ada, {
        method: 'POST', body: {},
        headers: { authorization, origin: 'https://untrusted.example.invalid' },
      });
      expect(response.status, authorization).toBe(401);
      expect(await response.json()).toMatchObject({ error: 'unauthorized' });
    }
    const cookieOnly = await request('/v1/sessions/revoke-others', ada, {
      method: 'POST', body: {},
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

  it('approves separate device credentials', async () => {
    adaHost = await makeHost(ada);
    bramHost = await makeHost(bram);
    expect(adaHost.device.id).not.toBe(bramHost.device.id);
    expect(adaHost.device.accountId).toBe(ada.accountId);
    expect(bramHost.device.accountId).toBe(bram.accountId);
  });

  it('denies every supported foreign-object operation without mutating either account', async () => {
    for (const [owner, host, attacker, attackerHost] of [
      [ada, adaHost, bram, bramHost], [bram, bramHost, ada, adaHost],
    ] as const) {
      const before = [await fingerprint(owner.accountId), await fingerprint(attacker.accountId)];
      const ownerLinks = Account.parse(await json('/v1/me', owner)).links;
      const ownerSessions = Session.array().parse(await json('/v1/sessions', owner));
      const denied: Array<[string, Credential, RequestOptions, number]> = [
        [`/v1/devices/${host.device.id}/revoke`, attacker, { method: 'POST' }, 404],
        [`/v1/devices/${host.device.id}/heartbeat`, attackerHost.token, { body: {} }, 404],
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
      expect([await fingerprint(owner.accountId), await fingerprint(attacker.accountId)]).toEqual(before);
    }
  });

  it('one deletion route: delete-user is not served; DELETE /v1/me removes every auth and domain row while preserving the other user', async () => {
    const bramBefore = await fingerprint(bram.accountId);
    expect((await request('/api/auth/delete-user', bram, { body: {} })).status).toBe(404);
    expect(await fingerprint(bram.accountId)).toBe(bramBefore);
    for (const [browser, host] of [[ada, adaHost], [bram, bramHost]] as const) {
      const sql = server.service.db.db as any;
      const sessionIds = (await server.service.store.listSessions(browser.accountId)).map((s) => s.id);
      // A code this person opened but did not approve: bound to them, its details kept until it is used or lapses.
      const opened = await json('/api/auth/device/code', browser, { body: { client_id: 'cordis-host', hostname: 'later-box' } }) as { user_code: string };
      await json(`/api/auth/device?user_code=${opened.user_code}`, browser);
      const codes = (await sql.selectFrom('deviceCode').select('userCode').where('userId', '=', browser.accountId).execute()).map((r: { userCode: string }) => `device-request:${r.userCode}`);
      expect(codes).toContain(`device-request:${opened.user_code}`);
      const deleted = await request('/v1/me', browser, { method: 'DELETE' });
      expect(deleted.status, await deleted.clone().text()).toBe(200);
      const { store, auth } = server.service;
      expect(await store.getAccount(browser.accountId)).toBeNull();
      for (const rows of [await store.listLinks(browser.accountId), await store.listDevices(browser.accountId), await store.listSessions(browser.accountId), await store.listEvents({ accountId: browser.accountId })]) expect(rows).toEqual([]);
      const context = await auth.$context;
      expect(await context.internalAdapter.findUserById(browser.accountId)).toBeNull();
      expect(await context.internalAdapter.findAccounts(browser.accountId)).toEqual([]);
      for (const table of ['session', 'deviceCode']) expect(await sql.selectFrom(table).select('id').where('userId', '=', browser.accountId).execute(), table).toEqual([]);
      expect(await sql.selectFrom('verification').select('id').where('identifier', 'in', [...codes, `takeover:${browser.accountId}`]).execute()).toEqual([]);
      expect(await sql.selectFrom('ca_revoked_token').select('session_id').where('session_id', 'in', sessionIds).execute()).toEqual([]);
      expect((await request('/v1/me', browser)).status).toBe(401);
      expect((await request('/v1/me', host.token)).status).toBe(401);
      if (browser === ada) {
        expect(await fingerprint(bram.accountId)).toBe(bramBefore);
        expect((await request('/v1/me', bramHost.token)).status).toBe(200);
      }
    }
    expect((await request('/v1/health')).status).toBe(200);
  });
});
