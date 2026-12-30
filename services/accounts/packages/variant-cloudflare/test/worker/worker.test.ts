// The Worker as wrangler.toml builds it (main = src/dev-worker.ts), called through SELF inside workerd:
// /v1/health, Better Auth on D1, and the Durable Object device-code polling limit.
import { SELF, createExecutionContext, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { AUTH_BODY_MAX_BYTES } from '@cordis-accounts/app';
import { CONTRACTS_VERSION } from '@cordis-accounts/contracts';
import { SYNC_TABLES } from '@cordis-accounts/domain';
import { ADA_GOOGLE, BRAM_GITHUB } from '@cordis-accounts/domain/conformance';
import { accountWithSyncRows } from '@cordis-accounts/domain/sync-conformance';
import { DevicePollLimiter, deviceCodeOf } from '../../src/poll-limiter.ts';
import { CLEANUP_CHUNK, type Env } from '../../src/service.ts';
import worker from '../../src/dev-worker.ts';
import { freshDb, mockService, testEnv } from './helpers.ts';

const BASE = 'http://127.0.0.1:8787';

beforeEach(freshDb);

describe('worker routes', () => {
  it('GET /v1/health answers ok, mock mode, contracts version, no-store', async () => {
    const res = await SELF.fetch(`${BASE}/v1/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true, mode: 'mock', version: '0.1.0', contracts: CONTRACTS_VERSION });
  });

  it('has no capability, sign-in options or waitlist routes, and no OpenAPI reference page', async () => {
    for (const path of ['/v1/capabilities/linux', '/v1/signin-options']) expect((await SELF.fetch(`${BASE}${path}`)).status, path).toBe(404);
    expect((await SELF.fetch(`${BASE}/v1/waitlist`, { method: 'POST', headers: { origin: BASE }, body: '{"email":"a@example.invalid"}' })).status).toBe(404);
    expect((await SELF.fetch(`${BASE}/api/auth/reference`)).status).toBe(404);
  });

  it('/v1/me without a session is 401 unauthorized; unknown routes are JSON 404', async () => {
    const me = await SELF.fetch(`${BASE}/v1/me`);
    expect(me.status).toBe(401);
    expect(await me.json()).toMatchObject({ error: 'unauthorized' });
    const nf = await SELF.fetch(`${BASE}/v1/nope`);
    expect(nf.status).toBe(404);
    expect(await nf.json()).toMatchObject({ error: 'not_found' });
  });

  it('a request does not read the table layout (the Worker builds Better Auth per request, so its schema check would run on each)', async () => {
    const seen: string[] = [];
    const db = testEnv.DB;
    const recording = { prepare: (q: string) => (seen.push(q), db.prepare(q)), batch: (s: D1PreparedStatement[]) => db.batch(s), exec: (q: string) => db.exec(q) };
    const service = mockService({ ...(testEnv as unknown as Env), DB: recording as unknown as Env['DB'] });
    const res = await service.router.fetch(new Request(`${BASE}/v1/me`, { headers: { authorization: 'Bearer not-a-session' } }));
    expect(res.status).toBe(401);
    expect(seen.length).toBeGreaterThan(0); // the session lookup went through the recording binding
    expect(seen.filter((q) => /sqlite_master|pragma/i.test(q))).toEqual([]);
  });

  it('Better Auth runs on D1: /api/auth/ok', async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/ok`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('device code is issued for cordis-host only, and stored in D1', async () => {
    const ok = await SELF.fetch(`${BASE}/api/auth/device/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: 'cordis-host' }),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { device_code: string; user_code: string; interval: number; verification_uri: string };
    expect(body.user_code).toHaveLength(8);
    expect(body.interval).toBe(5);
    const row = await testEnv.DB.prepare('select status from "deviceCode" where "deviceCode" = ?').bind(body.device_code).first<{ status: string }>();
    expect(row?.status).toBe('pending');

    const bad = await SELF.fetch(`${BASE}/api/auth/device/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: 'someone-else' }),
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
  });
});

describe('rate limits, headers and the daily clean-up', () => {
  it('the RATE_LIMIT binding: 20 device-code requests a minute per client address, then 429; another address is counted alone', async () => {
    const ask = (ip: string) =>
      SELF.fetch(`${BASE}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify({ client_id: 'cordis-host' }) });
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await ask('192.0.2.77')).status);
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    const refused = await ask('192.0.2.77');
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await refused.json()).toEqual({ error: 'too_many_requests' });
    expect((await ask('192.0.2.78')).status).toBe(200);
    // User-code lookups and sign-in starts are counted apart from device-code requests.
    const lookup = await SELF.fetch(`${BASE}/api/auth/device?user_code=ABCDEFGH`, { headers: { 'cf-connecting-ip': '192.0.2.77' } });
    expect(lookup.status).not.toBe(429);
  });

  it('every limited route answers 429 after 20 requests a minute from one address; lookups, approvals and denials share one count', async () => {
    const post = (path: string, body: unknown) => (ip: string) =>
      SELF.fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, 'cf-connecting-ip': ip }, body: JSON.stringify(body) });
    const routes: [string, (ip: string) => Promise<Response>][] = [
      ['device code', post('/api/auth/device/code', { client_id: 'cordis-host' })],
      ['code lookup', (ip) => SELF.fetch(`${BASE}/api/auth/device?user_code=ABCDEFGH`, { headers: { 'cf-connecting-ip': ip } })],
      ['approval', post('/api/auth/device/approve', { userCode: 'ABCDEFGH' })],
      ['denial', post('/api/auth/device/deny', { userCode: 'ABCDEFGH' })],
      ['sign-in', post('/api/auth/sign-in/social', { provider: 'github', callbackURL: '/' })],
      ['generic sign-in', post('/api/auth/sign-in/oauth2', { providerId: 'github', callbackURL: '/' })],
      ['link', post('/api/auth/link-social', { provider: 'google', callbackURL: '/' })],
      ['generic link', post('/api/auth/oauth2/link', { providerId: 'google', callbackURL: '/' })],
    ];
    let n = 10;
    for (const [name, send] of routes) {
      const ip = `192.0.2.${n++}`;
      for (let i = 0; i < 20; i++) expect((await send(ip)).status, `${name} ${i}`).not.toBe(429);
      const refused = await send(ip);
      expect(refused.status, name).toBe(429);
      expect(refused.headers.get('retry-after'), name).toBe('60');
      expect(refused.headers.get('strict-transport-security'), name).toBe('max-age=31536000; includeSubDomains');
      expect(await refused.json(), name).toEqual({ error: 'too_many_requests' });
    }
    const shared = '192.0.2.99';
    for (let i = 0; i < 10; i++) expect((await routes[1][1](shared)).status).not.toBe(429);
    for (let i = 0; i < 10; i++) expect((await routes[2][1](shared)).status).not.toBe(429);
    expect((await routes[3][1](shared)).status).toBe(429);
    expect((await routes[0][1](shared)).status).not.toBe(429);
    expect((await routes[4][1](shared)).status).not.toBe(429);
  });

  it('pages, API and auth responses carry HSTS and nosniff', async () => {
    for (const path of ['/signin', '/v1/health', '/api/auth/ok', '/v1/me']) {
      const res = await SELF.fetch(`${BASE}${path}`);
      expect(res.headers.get('strict-transport-security'), path).toBe('max-age=31536000; includeSubDomains');
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
    }
  });

  it('the scheduled handler removes expired device codes and records, and revoked-token rows older than a session lives', async () => {
    const day = 86_400_000;
    const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
    await testEnv.DB.batch([
      testEnv.DB.prepare('insert into "deviceCode" (id, "deviceCode", "userCode", status, "expiresAt", "pollingInterval", "clientId") values (?, ?, ?, ?, ?, ?, ?)').bind('dc-old', 'dc-old', 'OLDCODE1', 'pending', iso(-60_000), 5000, 'cordis-host'),
      testEnv.DB.prepare('insert into "deviceCode" (id, "deviceCode", "userCode", status, "expiresAt", "pollingInterval", "clientId") values (?, ?, ?, ?, ?, ?, ?)').bind('dc-new', 'dc-new', 'NEWCODE1', 'pending', iso(600_000), 5000, 'cordis-host'),
      testEnv.DB.prepare('insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?)').bind('v-old', 'device-request:OLDCODE1', '{}', iso(-60_000), iso(-day), iso(-day)),
      testEnv.DB.prepare('insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?)').bind('v-new', 'device-request:NEWCODE1', '{}', iso(600_000), iso(0), iso(0)),
      testEnv.DB.prepare('insert into ca_revoked_tokens (token_hash, session_id, revoked_at) values (?, ?, ?)').bind('h-old', 's-old', iso(-181 * day)),
      testEnv.DB.prepare('insert into ca_revoked_tokens (token_hash, session_id, revoked_at) values (?, ?, ?)').bind('h-new', 's-new', iso(-179 * day)),
    ]);
    const ctx = createExecutionContext();
    await worker.scheduled({ cron: '0 4 * * *', scheduledTime: Date.now(), noRetry() {} } as never, testEnv as never, ctx);
    await waitOnExecutionContext(ctx);
    expect((await testEnv.DB.prepare('select id from "deviceCode"').all()).results).toEqual([{ id: 'dc-new' }]);
    expect((await testEnv.DB.prepare('select id from verification').all()).results).toEqual([{ id: 'v-new' }]);
    expect((await testEnv.DB.prepare('select token_hash from ca_revoked_tokens').all()).results).toEqual([{ token_hash: 'h-new' }]);
  });

  it('the clean-up removes more expired rows than one of its statements may, in several', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const n = CLEANUP_CHUNK + 7;
    // One statement per row would pass the queries a test may run; recursive inserts make them in one.
    await testEnv.DB.prepare(
      `with recursive k(i) as (select 1 union all select i + 1 from k where i < ${n}) insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") select 'v' || i, 'device-request:X' || i, '{}', ?, ?, ? from k`,
    ).bind(past, past, past).run();
    await mockService(testEnv as unknown as Env).cleanup();
    expect((await testEnv.DB.prepare('select count(*) n from verification').first<{ n: number }>())?.n).toBe(0);
  });

  it('the clean-up removes the agencies, skills and keys of an account that is gone, and of no other', async () => {
    const service = mockService(testEnv as unknown as Env);
    const [gone, stays] = [await accountWithSyncRows(service.domain, ADA_GOOGLE), await accountWithSyncRows(service.domain, BRAM_GITHUB)];
    // As a Worker from before these tables deletes an account.
    await testEnv.DB.prepare('delete from ca_accounts where id = ?').bind(gone).run();
    const owners = () => Promise.all(SYNC_TABLES.map(async (t) => (await testEnv.DB.prepare(`select distinct account_id from ${t}`).all<{ account_id: string }>()).results.map((r) => r.account_id).sort()));
    expect(await owners()).toEqual(SYNC_TABLES.map(() => [gone, stays].sort()));
    await service.cleanup();
    expect(await owners()).toEqual(SYNC_TABLES.map(() => [stays]));
  });

  it('a clean-up step that fails does not keep the others from running, and the run reports the failure', async () => {
    const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
    await testEnv.DB.batch([
      testEnv.DB.prepare('insert into "deviceCode" (id, "deviceCode", "userCode", status, "expiresAt", "pollingInterval", "clientId") values (?, ?, ?, ?, ?, ?, ?)').bind('dc-old', 'dc-old', 'OLDCODE1', 'pending', iso(-60_000), 5000, 'cordis-host'),
      testEnv.DB.prepare('insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?)').bind('v-old', 'device-request:OLDCODE1', '{}', iso(-60_000), iso(-60_000), iso(-60_000)),
      testEnv.DB.prepare('insert into ca_revoked_tokens (token_hash, session_id, revoked_at) values (?, ?, ?)').bind('h-old', 's-old', iso(-181 * 86_400_000)),
      // The first step now fails.
      testEnv.DB.prepare(`create trigger refuse_code_delete before delete on "deviceCode" begin select raise(abort, 'injected failure'); end`),
    ]);
    await expect(mockService(testEnv as unknown as Env).cleanup()).rejects.toThrow('clean-up failed for deviceCode');
    expect((await testEnv.DB.prepare('select count(*) n from "deviceCode"').first<{ n: number }>())?.n).toBe(1);
    expect((await testEnv.DB.prepare('select count(*) n from verification').first<{ n: number }>())?.n).toBe(0);
    expect((await testEnv.DB.prepare('select count(*) n from ca_revoked_tokens').first<{ n: number }>())?.n).toBe(0);
  });

  it('each device code issued also removes the expired codes and records, which then do not wait for the daily clean-up', async () => {
    const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
    await testEnv.DB.batch([
      testEnv.DB.prepare('insert into "deviceCode" (id, "deviceCode", "userCode", status, "expiresAt", "pollingInterval", "clientId") values (?, ?, ?, ?, ?, ?, ?)').bind('dc-old', 'dc-old', 'OLDCODE1', 'pending', iso(-60_000), 5000, 'cordis-host'),
      testEnv.DB.prepare('insert into "deviceCode" (id, "deviceCode", "userCode", status, "expiresAt", "pollingInterval", "clientId") values (?, ?, ?, ?, ?, ?, ?)').bind('dc-new', 'dc-new', 'NEWCODE1', 'pending', iso(600_000), 5000, 'cordis-host'),
      testEnv.DB.prepare('insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?)').bind('v-old', 'device-request:OLDCODE1', '{}', iso(-60_000), iso(-60_000), iso(-60_000)),
      testEnv.DB.prepare('insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?)').bind('v-new', 'device-request:NEWCODE1', '{}', iso(600_000), iso(0), iso(0)),
    ]);
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.90' }, body: JSON.stringify({ client_id: 'cordis-host' }) }),
      testEnv as never,
      ctx,
    );
    expect(res.status).toBe(200);
    await waitOnExecutionContext(ctx);
    const codes = (await testEnv.DB.prepare('select id from "deviceCode"').all<{ id: string }>()).results.map((r) => r.id);
    expect(codes).toHaveLength(2);
    expect(codes).toContain('dc-new');
    expect(codes).not.toContain('dc-old');
    const records = (await testEnv.DB.prepare('select id from verification').all<{ id: string }>()).results.map((r) => r.id);
    expect(records).toHaveLength(3); // v-new and the new code's two
    expect(records).toContain('v-new');
  });
});

describe('D1 query plans', () => {
  const plan = async (q: string) =>
    (await testEnv.DB.prepare(`EXPLAIN QUERY PLAN ${q}`).bind(...Array.from({ length: (q.match(/\?/g) ?? []).length }, () => null)).all<{ detail: string }>()).results.map((r) => r.detail).join(' | ');

  it('what anyone can reach finds its rows by an index, never by reading the whole table', async () => {
    // As Better Auth 1.7.29 and the service send them.
    for (const q of [
      // Better Auth, at each provider callback; the service, at each sign-in.
      'select "primary".* from (select * from "account" where ("account"."providerId" = ? and "account"."accountId" = ?) limit ?) as "primary"',
      'select "userId" from "account" where "providerId" = ? and "accountId" = ?',
      // Better Auth deletes the expired records whenever it reads one (each callback, each code lookup).
      'select "primary".* from (select * from "verification" where "verification"."expiresAt" < ? limit ?) as "primary"',
      'delete from "verification" where "verification"."expiresAt" < ?',
      // Each device code issued deletes some of the expired codes and records.
      'DELETE FROM "deviceCode" WHERE rowid IN (SELECT rowid FROM "deviceCode" WHERE "expiresAt" < ? LIMIT ?)',
      'DELETE FROM "verification" WHERE rowid IN (SELECT rowid FROM "verification" WHERE "expiresAt" < ? LIMIT ?)',
    ])
      expect(await plan(q), q).not.toMatch(/\bSCAN\b/);
  });

  it('deleting an account finds its revoked-token rows by session through an index', async () => {
    const q = 'delete from "ca_revoked_tokens" where "session_id" in (select "id" from "ca_sessions" where "account_id" = ?)';
    expect(await plan(q), q).not.toMatch(/\bSCAN\b/);
  });
});

describe('device-code polling limit (Durable Object)', () => {
  it('DevicePollLimiter: first poll allowed, a poll inside the interval is slow_down and widens it by 5 s', async () => {
    const stub = testEnv.DEVICE_POLL.get(testEnv.DEVICE_POLL.idFromName('unit-code'));
    await runInDurableObject(stub, async (inst: DevicePollLimiter) => {
      const t0 = 1_800_000_000_000;
      expect(await inst.poll(t0)).toEqual({ allowed: true, interval: 5 });
      expect(await inst.poll(t0 + 1_000)).toEqual({ allowed: false, interval: 10 });
      // the widened interval now applies, counted from the refused poll
      expect(await inst.poll(t0 + 1_000 + 6_000)).toEqual({ allowed: false, interval: 15 });
      expect(await inst.poll(t0 + 7_000 + 15_000)).toEqual({ allowed: true, interval: 15 });
    });
  });

  it('two device codes are limited independently', async () => {
    const a = testEnv.DEVICE_POLL.get(testEnv.DEVICE_POLL.idFromName('code-a'));
    const b = testEnv.DEVICE_POLL.get(testEnv.DEVICE_POLL.idFromName('code-b'));
    const t = 1_800_000_000_000;
    await runInDurableObject(a, async (inst: DevicePollLimiter) => expect((await inst.poll(t)).allowed).toBe(true));
    await runInDurableObject(b, async (inst: DevicePollLimiter) => expect((await inst.poll(t + 10)).allowed).toBe(true));
    await runInDurableObject(a, async (inst: DevicePollLimiter) => expect((await inst.poll(t + 20)).allowed).toBe(false));
  });

  it('a poll with a body larger than a poll carries is refused before its code is read: the limiter never counts it', async () => {
    const body = JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'an-oversized-poll', client_id: 'cordis-host', pad: 'x'.repeat(AUTH_BODY_MAX_BYTES) });
    // Were the code read first, the second poll inside the interval would be the limiter's slow_down.
    for (const nth of [1, 2, 3]) {
      const res = await SELF.fetch(`${BASE}/api/auth/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      expect(res.status, `poll ${nth}`).toBe(413);
      expect(await res.json(), `poll ${nth}`).toEqual({ error: 'payload_too_large', limit: 'bytes', max: AUTH_BODY_MAX_BYTES });
      expect(res.headers.get('cache-control'), `poll ${nth}`).toBe('no-store');
    }
  });

  it('two polls at once for one device code: one reaches Better Auth, the other is slow_down; a third at once widens the interval again', async () => {
    const code = await SELF.fetch(`${BASE}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'cordis-host' }) });
    const { device_code } = (await code.json()) as { device_code: string };
    const poll = async () => {
      const res = await SELF.fetch(`${BASE}/api/auth/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code, client_id: 'cordis-host' }) });
      return (await res.json()) as { error: string; interval?: number };
    };
    const both = await Promise.all([poll(), poll()]);
    expect(both.map((b) => b.error).sort()).toEqual(['authorization_pending', 'slow_down']);
    expect(both.find((b) => b.error === 'slow_down')?.interval).toBe(10);
    const three = await Promise.all([poll(), poll(), poll()]);
    expect(three.map((b) => b.error)).toEqual(['slow_down', 'slow_down', 'slow_down']);
    expect(three.map((b) => b.interval).sort()).toEqual([15, 20, 25]);
  });

  it('POST /api/auth/device/token: the second rapid poll for one device_code is answered slow_down by the limiter', async () => {
    const code = await SELF.fetch(`${BASE}/api/auth/device/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: 'cordis-host' }),
    });
    const { device_code } = (await code.json()) as { device_code: string };
    const poll = () =>
      SELF.fetch(`${BASE}/api/auth/device/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code, client_id: 'cordis-host' }),
      });
    const first = await poll();
    expect(first.status).toBe(400);
    expect(await first.json()).toMatchObject({ error: 'authorization_pending' }); // reached Better Auth
    const second = await poll();
    expect(second.status).toBe(400);
    expect(await second.json()).toMatchObject({ error: 'slow_down', interval: 10 }); // stopped by the DO
  });

  it('the limiter finds the device code of a poll whatever the case of its media type, as Better Auth does', async () => {
    for (const type of ['application/json', 'Application/JSON; charset=utf-8']) {
      const poll = new Request(`${BASE}/api/auth/device/token`, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify({ device_code: 'dc' }) });
      expect(await deviceCodeOf(poll), type).toBe('dc');
    }
  });

  it('a poll limiter that cannot be reached does not stop sign-ins: the poll goes on to Better Auth', async () => {
    const unreachable = { idFromName: () => ({}), get: () => ({ poll: async () => Promise.reject(new Error('Durable Object is overloaded')) }) };
    const service = mockService({ ...(testEnv as unknown as Env), DEVICE_POLL: unreachable as unknown as Env['DEVICE_POLL'] });
    const code = await SELF.fetch(`${BASE}/api/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'cordis-host' }) });
    const { device_code } = (await code.json()) as { device_code: string };
    const poll = () =>
      service.router.fetch(
        new Request(`${BASE}/api/auth/device/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code, client_id: 'cordis-host' }),
        }),
      );
    const first = await poll();
    expect(first.status).toBe(400);
    expect(await first.json()).toMatchObject({ error: 'authorization_pending' });
    // Better Auth's own check still refuses a poll that comes too early.
    expect(await (await poll()).json()).toMatchObject({ error: 'slow_down' });
  });
});
