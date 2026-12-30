// The self-hosted server booted on 127.0.0.1:0 (node:sqlite), driven over real HTTP against the
// local mock providers: health, sign-in through mock Google, the same id in Better Auth and the
// domain, the device flow and its request details, what a server's credential may do, session
// renewal, list/revoke, taking over an empty account, the clean-up, and account deletion.
// Nothing leaves loopback.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { Account, Device, Session, TakeoverOffer } from '@cordis-accounts/contracts';
import { MemoryRateLimiter } from '@cordis-accounts/app';
import { mockProviders } from '@cordis-accounts/auth';
import { SYNC_TABLES } from '@cordis-accounts/domain';
import { LINUX_REPORT } from '@cordis-accounts/domain/conformance';
import { accountWithSyncRows } from '@cordis-accounts/domain/sync-conformance';
import { findUser, loadFixtureUsers, startMocks, type Mocks } from '@cordis-accounts/mock-providers';
import { startServer, type RunningServer } from '../src/server.ts';

const secret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

class Jar {
  cookies = new Map<string, string>();
  store(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (value === '' || /max-age=0/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

let mocks: Mocks;
let srv: RunningServer;
const seen = new Set<string>();

async function call(path: string, init: { method?: string; body?: unknown; jar?: Jar; bearer?: string; origin?: boolean; headers?: Record<string, string> } = {}) {
  const headers = new Headers(init.headers);
  if (init.origin !== false) headers.set('origin', srv.url);
  if (init.jar?.cookies.size) headers.set('cookie', init.jar.header());
  if (init.bearer) headers.set('authorization', `Bearer ${init.bearer}`);
  let body: string | undefined;
  if (init.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.body);
  }
  const res = await fetch(new URL(path, srv.url), { method: init.method ?? (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
  init.jar?.store(res);
  seen.add(new URL(path, srv.url).host);
  return res;
}

async function signInGoogle(jar: Jar, user: string) {
  await signInWith(jar, 'google', user);
}

async function signInWith(jar: Jar, provider: 'google' | 'github', user: string, path = '/api/auth/sign-in/social') {
  const done = await providerRoundTrip(jar, provider, user, path);
  expect(done.headers.get('location') ?? '').not.toContain('error');
}

/** Starts a sign-in or link, lets the mock provider answer as `user`, and returns the service's final redirect. */
async function providerRoundTrip(jar: Jar, provider: 'google' | 'github', user: string, path = '/api/auth/sign-in/social') {
  const start = await call(path, { body: { provider, callbackURL: '/' }, jar });
  expect(start.status, await start.clone().text()).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const authorize = new URL(url);
  expect(authorize.origin).toBe(provider === 'google' ? mocks.google.issuer : mocks.github.url); // the local mock, never a real provider
  authorize.searchParams.set('user', user);
  const back = await fetch(authorize, { redirect: 'manual' });
  expect(back.status).toBe(302);
  const cb = new URL(back.headers.get('location')!);
  expect(cb.origin).toBe(srv.url);
  const done = await call(cb.pathname + cb.search, { jar, origin: false });
  expect(done.status).toBe(302);
  return done;
}

/** A device sign-in approved by `jar`, and the server registered with its credential. */
async function makeHost(jar: Jar, hostname?: string) {
  const code = (await (await call('/api/auth/device/code', { body: { client_id: 'cordis-host', scope: 'device', ...(hostname ? { hostname } : {}) }, origin: false })).json()) as { device_code: string; user_code: string };
  expect((await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, { jar })).status).toBe(200);
  expect((await call('/api/auth/device/approve', { body: { userCode: code.user_code }, jar })).status).toBe(200);
  const tok = await call('/api/auth/device/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'cordis-host' }, origin: false });
  const token = ((await tok.json()) as { access_token: string }).access_token;
  const device = Device.parse(await (await call('/v1/devices/register', { body: LINUX_REPORT, bearer: token, origin: false })).json());
  return { token, device, userCode: code.user_code };
}

beforeAll(async () => {
  mocks = await startMocks();
  srv = await startServer({
    host: '127.0.0.1',
    port: 0,
    database: { path: ':memory:' },
    secret: secret(),
    providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
  });
}, 60_000);

afterAll(async () => {
  await srv?.close();
  await mocks?.stop();
});

describe('self-hosted server on 127.0.0.1:0 (node:sqlite)', () => {
  it('binds loopback on an OS-assigned port and answers /v1/health', async () => {
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(srv.port).toBeGreaterThan(0);
    const res = await call('/v1/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, mode: 'mock', version: '0.1.0' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await (await call('/api/auth/ok')).json()).toEqual({ ok: true });
    expect(await (await call('/v1/variant')).json()).toEqual({ variant: 'self-hosted', database: 'sqlite' });
  });

  const ada = new Jar();
  let adaId = '';
  let deviceToken = '';
  let device: Device;

  it('ada signs in through mock Google; the Better Auth user id is the domain account id', async () => {
    await signInGoogle(ada, 'ada');
    const s = (await (await call('/api/auth/get-session', { jar: ada })).json()) as { user: { id: string }; session: { id: string } };
    adaId = s.user.id;
    const me = Account.parse(await (await call('/v1/me', { jar: ada })).json());
    expect(me.id).toBe(adaId);
    expect(me.links).toHaveLength(1);
    expect(me.links[0]).toMatchObject({ provider: 'google', subject: findUser(loadFixtureUsers(), 'ada')!.google!.sub });
    expect(me.links[0].id).toMatch(/^link_/);
    expect(JSON.stringify(me)).not.toContain('@');
    // Unauthenticated and cookie-without-origin writes are refused.
    expect((await call('/v1/me')).status).toBe(401);
    expect((await call('/v1/sessions/x/revoke', { method: 'POST', jar: ada, origin: false })).status).toBe(403);
  });

  it('device flow: code, approve as ada, token, then register with the device Bearer', async () => {
    const asked = await call('/api/auth/device/code', { body: { client_id: 'cordis-host', scope: 'device', hostname: 'build-box' }, origin: false });
    const code = (await asked.json()) as { device_code: string; user_code: string; expires_in: number; verification_uri_complete: string };
    expect(code.expires_in).toBe(900);
    // One style of link: it carries the code.
    expect(new URL(code.verification_uri_complete).searchParams.get('user_code')).toBe(code.user_code);
    const before = await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`);
    expect(await before.json()).not.toHaveProperty('request'); // nobody signed in: no details
    const claim = await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, { jar: ada });
    expect(claim.status, await claim.clone().text()).toBe(200);
    // The approver sees the host name the server sent, the socket address it came from, and when.
    const shown = (await claim.json()) as { client_id: string; request: { hostname: string; ip: string; location: null; requestedAt: string } };
    expect(shown).toMatchObject({ client_id: 'cordis-host', request: { hostname: 'build-box', ip: '127.0.0.1', location: null } });
    expect(Date.now() - Date.parse(shown.request.requestedAt)).toBeLessThan(60_000);
    const approve = await call('/api/auth/device/approve', { body: { userCode: code.user_code }, jar: ada });
    expect(approve.status, await approve.clone().text()).toBe(200);
    const tok = await call('/api/auth/device/token', {
      body: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'cordis-host' },
      origin: false,
    });
    expect(tok.status, await tok.clone().text()).toBe(200);
    deviceToken = ((await tok.json()) as { access_token: string }).access_token;
    // The request's details went with the credential.
    expect((await sql`select 1 from verification where identifier like 'device-%'`.execute(srv.service.db.db)).rows).toEqual([]);
    const reg = await call('/v1/devices/register', { body: LINUX_REPORT, bearer: deviceToken, origin: false });
    expect(reg.status, await reg.clone().text()).toBe(201);
    device = Device.parse(await reg.json());
    expect(device.accountId).toBe(adaId);
    // A browser session may not register a device.
    expect((await call('/v1/devices/register', { body: LINUX_REPORT, jar: ada })).status).toBe(403);
  });

  it("the server's credential cannot approve another device, link a sign-in, delete the account or revoke sessions", async () => {
    const other = (await (await call('/api/auth/device/code', { body: { client_id: 'cordis-host' }, origin: false })).json()) as { user_code: string };
    const tries: Array<[string, string, unknown?]> = [
      ['GET', `/api/auth/device?user_code=${other.user_code}`],
      ['POST', '/api/auth/device/approve', { userCode: other.user_code }],
      ['POST', '/api/auth/device/deny', { userCode: other.user_code }],
      ['POST', '/api/auth/link-social', { provider: 'github', callbackURL: '/' }],
      ['POST', '/api/auth/revoke-other-sessions', {}],
      ['POST', '/api/auth/unlink-account', { providerId: 'google' }],
      ['DELETE', '/v1/me'],
    ];
    for (const [method, path, body] of tries) {
      const r = await call(path, { method, ...(body === undefined ? {} : { body }), bearer: deviceToken, origin: false });
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(await r.json()).toEqual({ error: 'browser_session_required' });
    }
    const row = await sql<{ status: string; userId: string | null }>`select status, userId from deviceCode where userCode = ${other.user_code}`.execute(srv.service.db.db);
    expect(row.rows).toEqual([{ status: 'pending', userId: null }]);
    expect(await srv.service.store.getAccount(adaId)).not.toBeNull();
    // Reading its own session still works.
    expect((await call('/api/auth/get-session', { bearer: deviceToken, origin: false })).status).toBe(200);
  });

  it('a used server credential renews itself, and the session list keeps it past its first expiry date', async () => {
    const db = srv.service.db.db;
    const [{ id }] = (await sql<{ id: string }>`select id from session where token = ${deviceToken.split('.')[0]}`.execute(db)).rows;
    // As if last renewed 179 days ago, a day before the 180-day lapse: the next use renews it.
    const old = new Date(Date.now() + 86_400_000 - 3_600_000);
    await sql`update session set expiresAt = ${old.toISOString()} where id = ${id}`.execute(db);
    await srv.service.store.setSessionExpiry(id, old.toISOString());
    expect((await call('/v1/me', { bearer: deviceToken, origin: false })).status).toBe(200);
    const renewed = Date.parse((await sql<{ expiresAt: string }>`select expiresAt from session where id = ${id}`.execute(db)).rows[0].expiresAt);
    expect(Math.round((renewed - Date.now()) / 86_400_000)).toBe(180);
    const listed = Session.array().parse(await (await call('/v1/sessions', { jar: ada })).json()).find((x) => x.id === id)!;
    expect(Date.parse(listed.expiresAt)).toBe(renewed);
  });

  it('session list shows the browser and the device session; heartbeat works from the device', async () => {
    const list = Session.array().parse(await (await call('/v1/sessions', { jar: ada })).json());
    expect(list.map((s) => s.kind).sort()).toEqual(['browser', 'device']);
    expect(list.find((s) => s.kind === 'browser')!.current).toBe(true);
    expect(list.find((s) => s.kind === 'device')!.deviceId).toBe(device.id);
    const hb = await call(`/v1/devices/${device.id}/heartbeat`, { body: {}, bearer: deviceToken, origin: false });
    expect(hb.status).toBe(200);
  });

  it('revoking the device session via /v1/sessions/:id/revoke revokes the device; its Bearer then hears device_revoked', async () => {
    const list = Session.array().parse(await (await call('/v1/sessions', { jar: ada })).json());
    const ds = list.find((s) => s.kind === 'device')!;
    const r = await call(`/v1/sessions/${ds.id}/revoke`, { method: 'POST', jar: ada });
    expect(r.status, await r.clone().text()).toBe(200);
    const hb = await call(`/v1/devices/${device.id}/heartbeat`, { body: {}, bearer: deviceToken, origin: false });
    expect(hb.status).toBe(401);
    expect(await hb.json()).toEqual({ error: 'device_revoked' });
    const devices = Device.array().parse(await (await call('/v1/devices', { jar: ada })).json());
    expect(devices[0].revokedAt).toBeTruthy();
    expect(Session.array().parse(await (await call('/v1/sessions', { jar: ada })).json()).map((s) => s.kind)).toEqual(['browser']);
    // A foreign or unknown session id is not_found.
    expect((await call('/v1/sessions/nope/revoke', { method: 'POST', jar: ada })).status).toBe(404);
  });

  const bram = new Jar();
  it('bram cannot see or revoke ada’s sessions', async () => {
    await signInGoogle(bram, 'bram');
    const adaBrowser = Session.array().parse(await (await call('/v1/sessions', { jar: ada })).json())[0];
    expect((await call(`/v1/sessions/${adaBrowser.id}/revoke`, { method: 'POST', jar: bram })).status).toBe(404);
    const mine = Session.array().parse(await (await call('/v1/sessions', { jar: bram })).json());
    expect(mine.map((s) => s.id)).not.toContain(adaBrowser.id);
  });

  it('POST /v1/me/links/:id/unlink deletes the Better Auth account row too: the unlinked provider no longer signs in to the account', async () => {
    const ctx = await srv.service.auth.$context;
    const baRows = async () => ((await ctx.internalAdapter.findAccounts(adaId)) as Array<{ id: string; providerId: string }>).map((a) => `${a.providerId}:${a.id}`).sort();
    await signInWith(ada, 'github', 'ada', '/api/auth/link-social');
    const me = Account.parse(await (await call('/v1/me', { jar: ada })).json());
    expect(me.links.map((l) => l.provider).sort()).toEqual(['github', 'google']);
    const gh = me.links.find((l) => l.provider === 'github')!;
    const google = me.links.find((l) => l.provider === 'google')!;
    expect(await baRows()).toEqual([`github:${gh.id}`, `google:${google.id}`]);
    // Before unlink, signing in with GitHub reaches ada's account.
    const before = new Jar();
    await signInWith(before, 'github', 'ada');
    expect(Account.parse(await (await call('/v1/me', { jar: before })).json()).id).toBe(adaId);

    // Cookie writes without a trusted origin, and foreign ids, are refused.
    expect((await call(`/v1/me/links/${gh.id}/unlink`, { method: 'POST', jar: ada, origin: false })).status).toBe(403);
    expect((await call(`/v1/me/links/${gh.id}/unlink`, { method: 'POST', jar: bram })).status).toBe(404);
    expect(await baRows()).toHaveLength(2);

    const un = await call(`/v1/me/links/${gh.id}/unlink`, { method: 'POST', jar: ada });
    expect(un.status, await un.clone().text()).toBe(200);
    expect(await un.json()).toEqual({ ok: true });
    // The Better Auth row is gone, and the account.delete.after mirror hook removed the domain link
    // and emitted exactly one account.unlinked.
    expect(await baRows()).toEqual([`google:${google.id}`]);
    expect((await srv.service.store.listLinks(adaId)).map((l) => l.id)).toEqual([google.id]);
    const unlinked = await srv.service.store.listEvents({ accountId: adaId, type: 'account.unlinked' });
    expect(unlinked.map((e) => e.data)).toEqual([{ provider: 'github', linkId: gh.id }]);
    // The last link is refused, and its Better Auth row stays.
    const last = await call(`/v1/me/links/${google.id}/unlink`, { method: 'POST', jar: ada });
    expect(last.status).toBe(409);
    expect(await last.json()).toMatchObject({ error: 'last_link' });
    expect(await baRows()).toEqual([`google:${google.id}`]);

    // After unlink, signing in with ada's GitHub identity no longer reaches ada's account.
    const after = new Jar();
    await signInWith(after, 'github', 'ada');
    const other = Account.parse(await (await call('/v1/me', { jar: after })).json());
    expect(other.id).not.toBe(adaId);
    expect(await baRows()).toEqual([`google:${google.id}`]);
    expect(Account.parse(await (await call('/v1/me', { jar: ada })).json()).links.map((l) => l.provider)).toEqual(['google']);
  });

  it("Better Auth's delete-user is not served; DELETE /v1/me removes every row of the account", async () => {
    expect((await call('/api/auth/delete-user', { body: {}, jar: ada })).status).toBe(404);
    expect(await srv.service.store.getAccount(adaId)).not.toBeNull();
    const db = srv.service.db.db;
    // A code ada opened but did not approve yet: bound to her, its details kept.
    const pending = (await (await call('/api/auth/device/code', { body: { client_id: 'cordis-host', hostname: 'later-box' }, origin: false })).json()) as { user_code: string };
    expect((await call(`/api/auth/device?user_code=${pending.user_code}`, { jar: ada })).status).toBe(200);
    const codes = (await sql<{ userCode: string }>`select userCode from deviceCode where userId = ${adaId}`.execute(db)).rows.map((r) => `device-request:${r.userCode}`);
    expect(codes).toContain(`device-request:${pending.user_code}`);
    expect((await sql`select 1 from verification where identifier = ${`device-request:${pending.user_code}`}`.execute(db)).rows).toHaveLength(1);
    const codeRecord = sql`select identifier from verification where identifier like 'device-code:%' and value = ${pending.user_code}`;
    expect((await codeRecord.execute(db)).rows).toHaveLength(1);
    const sessionIds = (await srv.service.store.listSessions(adaId)).map((x) => x.id);
    const del = await call('/v1/me', { method: 'DELETE', jar: ada });
    expect(del.status, await del.clone().text()).toBe(200);
    expect(await del.json()).toEqual({ ok: true, devices: 1, links: 1, sessions: sessionIds.length });
    expect(await srv.service.store.getAccount(adaId)).toBeNull();
    expect(await srv.service.store.listEvents({ accountId: adaId })).toEqual([]);
    const left = async (q: ReturnType<typeof sql>) => (await q.execute(db)).rows;
    expect(await left(sql`select id from user where id = ${adaId}`)).toEqual([]);
    for (const t of ['account', 'session', 'deviceCode']) expect(await left(sql`select 1 from ${sql.table(t)} where userId = ${adaId}`), t).toEqual([]);
    expect(await left(sql`select identifier from verification where identifier in (${sql.join([...codes, `takeover:${adaId}`])})`)).toEqual([]);
    expect(await left(codeRecord)).toEqual([]);
    expect(await left(sql`select session_id from ca_revoked_token where session_id in (${sql.join(sessionIds)})`)).toEqual([]);
    expect((await call('/v1/me', { jar: ada })).status).toBe(401);
  });

  it('DELETE /v1/me removes the domain account and the Better Auth user', async () => {
    const bramId = Account.parse(await (await call('/v1/me', { jar: bram })).json()).id;
    const res = await call('/v1/me', { method: 'DELETE', jar: bram });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, links: 1 });
    const ctx = await srv.service.auth.$context;
    expect(await ctx.internalAdapter.findUserById(bramId)).toBeNull();
    expect((await call('/api/auth/get-session', { jar: bram })).status).toBe(200); // null body: no session
    expect((await call('/v1/me', { jar: bram })).status).toBe(401);
  });

  it('pages, API and auth responses carry HSTS', async () => {
    for (const path of ['/signin', '/v1/health', '/api/auth/ok']) {
      expect((await call(path)).headers.get('strict-transport-security'), path).toBe('max-age=31536000; includeSubDomains');
    }
  });

  it('stores no provider access, refresh or ID token', async () => {
    const rows = (await sql<Record<string, unknown>>`select accessToken, refreshToken, idToken from account`.execute(srv.service.db.db)).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).toEqual({ accessToken: null, refreshToken: null, idToken: null });
  });

  it('the daily clean-up removes expired device codes and records and revoked-token rows older than a session lives', async () => {
    const db = srv.service.db.db;
    const day = 86_400_000;
    const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
    await sql`insert into deviceCode (id, deviceCode, userCode, status, expiresAt, pollingInterval, clientId) values
      ('dc-old', 'dc-old', 'OLDCODE1', 'pending', ${iso(-60_000)}, 5000, 'cordis-host'),
      ('dc-new', 'dc-new', 'NEWCODE1', 'pending', ${iso(600_000)}, 5000, 'cordis-host')`.execute(db);
    await sql`insert into verification (id, identifier, value, expiresAt, createdAt, updatedAt) values
      ('v-old', 'device-request:OLDCODE1', '{}', ${iso(-60_000)}, ${iso(-day)}, ${iso(-day)}),
      ('v-new', 'device-request:NEWCODE1', '{}', ${iso(600_000)}, ${iso(0)}, ${iso(0)})`.execute(db);
    await sql`insert into ca_revoked_token (token_hash, session_id, revoked_at) values
      ('h-old', 's-old', ${iso(-181 * day)}), ('h-new', 's-new', ${iso(-179 * day)})`.execute(db);
    await srv.service.cleanup();
    expect((await sql<{ id: string }>`select id from deviceCode where id in ('dc-old', 'dc-new')`.execute(db)).rows).toEqual([{ id: 'dc-new' }]);
    expect((await sql<{ id: string }>`select id from verification where id in ('v-old', 'v-new')`.execute(db)).rows).toEqual([{ id: 'v-new' }]);
    expect((await sql<{ token_hash: string }>`select token_hash from ca_revoked_token where token_hash in ('h-old', 'h-new')`.execute(db)).rows).toEqual([{ token_hash: 'h-new' }]);
  });

  it('the daily clean-up removes the agencies, skills and keys of an account that is gone, and of no other', async () => {
    const { domain, db: { db } } = srv.service;
    const [gone, stays] = [await accountWithSyncRows(domain, { provider: 'github', subject: '990001', displayName: 'Gone Fixture' }), await accountWithSyncRows(domain, { provider: 'github', subject: '990002', displayName: 'Stays Fixture' })];
    // As a service from before these tables deletes an account.
    await sql`delete from ca_account where id = ${gone}`.execute(db);
    const owners = () => Promise.all(SYNC_TABLES.map(async (t) => (await sql<{ id: string }>`select distinct account_id as id from ${sql.table(t)} where account_id in (${gone}, ${stays})`.execute(db)).rows.map((r) => r.id).sort()));
    expect(await owners()).toEqual(SYNC_TABLES.map(() => [gone, stays].sort()));
    await srv.service.cleanup();
    expect(await owners()).toEqual(SYNC_TABLES.map(() => [stays]));
  });

  it('every request this test made went to loopback', () => {
    for (const h of seen) expect(h).toMatch(/^127\.0\.0\.1:\d+$/);
  });
});

describe('taking over an empty account (self-hosted)', () => {
  it('a link that proves a sign-in held by an empty account offers it; confirming deletes that account and attaches the sign-in', async () => {
    const holder = new Jar();
    await signInWith(holder, 'github', 'bram');
    const holderId = Account.parse(await (await call('/v1/me', { jar: holder })).json()).id;
    const me = new Jar();
    await signInWith(me, 'google', 'ada');
    const meId = Account.parse(await (await call('/v1/me', { jar: me })).json()).id;
    const refused = await providerRoundTrip(me, 'github', 'bram', '/api/auth/link-social');
    expect(refused.headers.get('location')).toContain('error=account_already_linked_to_different_user');
    const offer = TakeoverOffer.parse(await (await call('/v1/me/takeover', { jar: me })).json());
    expect(offer).toMatchObject({ refusal: null, identity: { provider: 'github', subject: '4100002' }, account: { id: holderId, plugins: 0, devices: 0 } });
    const done = await call('/v1/me/takeover', { method: 'POST', jar: me });
    expect(done.status, await done.clone().text()).toBe(200);
    const ctx = await srv.service.auth.$context;
    expect(await ctx.internalAdapter.findUserById(holderId)).toBeNull();
    expect((await call('/v1/me', { jar: holder })).status).toBe(401);
    expect(Account.parse(await (await call('/v1/me', { jar: me })).json()).links.map((l) => l.provider).sort()).toEqual(['github', 'google']);
    // Bram's GitHub sign-in now reaches this account.
    const again = new Jar();
    await signInWith(again, 'github', 'bram');
    expect(Account.parse(await (await call('/v1/me', { jar: again })).json()).id).toBe(meId);
    await call('/v1/me', { method: 'DELETE', jar: me });
  });

  it('refused with a plain reason when the account holding the sign-in has a server; nothing changes', async () => {
    const holder = new Jar();
    await signInWith(holder, 'github', 'ada');
    const holderId = Account.parse(await (await call('/v1/me', { jar: holder })).json()).id;
    await makeHost(holder);
    const me = new Jar();
    await signInWith(me, 'google', 'bram');
    await providerRoundTrip(me, 'github', 'ada', '/api/auth/link-social');
    expect(TakeoverOffer.parse(await (await call('/v1/me/takeover', { jar: me })).json()).refusal).toBe('account_not_empty');
    const r = await call('/v1/me/takeover', { method: 'POST', jar: me });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'account_not_empty', plugins: 0, devices: 1 });
    expect(Account.parse(await (await call('/v1/me', { jar: holder })).json()).id).toBe(holderId);
    expect(Account.parse(await (await call('/v1/me', { jar: me })).json()).links.map((l) => l.provider)).toEqual(['google']);
  });
});

describe('rate limits (self-hosted, with the in-memory limiter)', () => {
  it('limits device-code requests per socket address', async () => {
    const limited = await startServer({
      host: '127.0.0.1',
      port: 0,
      database: { path: ':memory:' },
      secret: secret(),
      providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
      rateLimiter: new MemoryRateLimiter({ limit: 2, periodSeconds: 60 }),
    });
    try {
      const ask = () => fetch(`${limited.url}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"client_id":"cordis-host"}' });
      expect([(await ask()).status, (await ask()).status]).toEqual([200, 200]);
      const third = await ask();
      expect(third.status).toBe(429);
      expect(await third.json()).toEqual({ error: 'too_many_requests' });
    } finally {
      await limited.close();
    }
  });
});

describe('GitHub sign-in without the e-mail permission (self-hosted)', () => {
  const FIXTURE_EMAIL = findUser(loadFixtureUsers(), 'bram')!.email;
  /** Every row of the tables that could hold an identity's details, as one string. */
  const storedRows = async () => {
    const { sql } = await import('kysely');
    const out: unknown[] = [];
    for (const t of ['user', 'account', 'ca_account', 'ca_link', 'ca_event']) out.push((await sql`select * from ${sql.table(t)}`.execute(srv.service.db.db)).rows);
    return JSON.stringify(out);
  };

  it('the mock refuses /user/emails; sign-in keys on the numeric id and stores the login, name and avatar, never an e-mail', async () => {
    mocks.github.handle.setFail('emails_forbidden');
    try {
      const jar = new Jar();
      await signInWith(jar, 'github', 'bram');
      const me = Account.parse(await (await call('/v1/me', { jar })).json());
      const avatar = `${mocks.github.url}/avatars/4100002.svg`;
      expect(me).toMatchObject({ displayName: 'Bram Fixture', avatarUrl: avatar });
      expect(me.links).toHaveLength(1);
      expect(me.links[0]).toMatchObject({ provider: 'github', subject: '4100002', providerLogin: 'bram-gh', displayName: 'Bram Fixture', avatarUrl: avatar });
      expect(await storedRows()).not.toContain(FIXTURE_EMAIL);

      // A rename on GitHub: the next sign-in finds the same account and refreshes what it shows.
      mocks.github.handle.setProfile('bram', { login: 'bram-renamed', name: 'Bram Renamed', avatarUrl: 'https://example.invalid/bram.png' });
      const again = new Jar();
      await signInWith(again, 'github', 'bram');
      const renamed = Account.parse(await (await call('/v1/me', { jar: again })).json());
      expect(renamed.id).toBe(me.id);
      expect(renamed).toMatchObject({ displayName: 'Bram Renamed', avatarUrl: 'https://example.invalid/bram.png' });
      expect(renamed.links).toEqual([{ ...me.links[0], providerLogin: 'bram-renamed', displayName: 'Bram Renamed', avatarUrl: 'https://example.invalid/bram.png', lastSeenAt: renamed.links[0].lastSeenAt }]);
      const rows = await storedRows();
      expect(rows).not.toContain(FIXTURE_EMAIL);
      expect(rows).not.toContain('bram-gh');
    } finally {
      mocks.github.handle.setFail(null);
      mocks.github.handle.setProfile('bram', null);
    }
  });
});

describe('self-hosted server boot', () => {
  it('creates exactly the Better Auth, ca_* and account_* tables in use, from two migrations, and has no route for the cut features', async () => {
    const { sql } = await import('kysely');
    const { CA_TABLES, SCHEMA_VERSION } = await import('../src/schema.ts');
    const tables = await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`.execute(srv.service.db.db);
    const names = tables.rows.map((r) => r.name);
    expect(names).toEqual(['account', 'account_agencies', 'account_agency_keys', 'account_key_vault', 'account_keys', 'account_skill_files', 'account_skills', 'account_sync',
      'ca_account', 'ca_device', 'ca_event', 'ca_link', 'ca_migration', 'ca_plugin_list', 'ca_revoked_token', 'ca_session', 'deviceCode', 'session', 'user', 'verification']);
    expect([...CA_TABLES].sort()).toEqual(names.filter((n) => n.startsWith('ca_') && n !== 'ca_migration'));
    expect(SCHEMA_VERSION).toBe(2);
    const linkColumns = await sql<{ name: string }>`select name from pragma_table_info('ca_link') order by cid`.execute(srv.service.db.db);
    expect(linkColumns.rows.map((r) => r.name)).not.toContain('email_at_link');
    for (const path of ['/v1/profile/head', '/v1/services', '/v1/signin-options', '/api/auth/reference']) expect((await call(path)).status, path).toBe(404);
    // Keys came back as ciphertext-only sync: the route exists and asks for a server's credential.
    expect((await call('/v1/keys')).status).toBe(401);
  });
});
