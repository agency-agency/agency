// The self-hosted server booted on 127.0.0.1:0 (node:sqlite here, and a PGlite boot below), driven
// over real HTTP against the local mock providers: health, sign-in through mock Google, the same id
// in Better Auth and the domain, the device flow, session list/revoke, and account deletion firing
// the per-service deletion webhook to a local receiver. Nothing leaves loopback.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Account, Device, Session } from '@cordis-accounts/contracts';
import { mockProviders } from '@cordis-accounts/auth';
import { LINUX_REPORT } from '@cordis-accounts/domain/conformance';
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
let receiver: Server;
let receiverUrl = '';
const hits: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
let blobDir = '';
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
  expect(done.headers.get('location') ?? '').not.toContain('error');
}

beforeAll(async () => {
  mocks = await startMocks();
  receiver = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    hits.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(204).end();
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', () => r()));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hooks/account-deleted`;
  blobDir = mkdtempSync(join(tmpdir(), 'ca-v1-srv-'));
  srv = await startServer({
    host: '127.0.0.1',
    port: 0,
    database: { kind: 'sqlite', path: ':memory:' },
    blobs: { kind: 'fs', dir: blobDir },
    secret: secret(),
    providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
    services: [{ name: 'sync', deletionWebhookUrl: receiverUrl }],
    webhookRetryIntervalMs: 0,
  });
}, 60_000);

afterAll(async () => {
  await srv?.close();
  await mocks?.stop();
  await new Promise((r) => receiver?.close(r));
  if (blobDir) rmSync(blobDir, { recursive: true, force: true });
});

describe('self-hosted server on 127.0.0.1:0 (node:sqlite, fs blobs)', () => {
  it('binds loopback on an OS-assigned port and answers /v1/health', async () => {
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(srv.port).toBeGreaterThan(0);
    const res = await call('/v1/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, mode: 'mock', version: '0.1.0' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await (await call('/api/auth/ok')).json()).toEqual({ ok: true });
    expect(await (await call('/v1/variant')).json()).toEqual({ variant: 'self-hosted', database: 'sqlite', blobs: 'fs', webhookServices: ['sync'] });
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
    const code = (await (await call('/api/auth/device/code', { body: { client_id: 'cordis-host', scope: 'device' }, origin: false })).json()) as { device_code: string; user_code: string };
    const claim = await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, { jar: ada });
    expect(claim.status, await claim.clone().text()).toBe(200);
    const approve = await call('/api/auth/device/approve', { body: { userCode: code.user_code }, jar: ada });
    expect(approve.status, await approve.clone().text()).toBe(200);
    const tok = await call('/api/auth/device/token', {
      body: { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'cordis-host' },
      origin: false,
    });
    expect(tok.status, await tok.clone().text()).toBe(200);
    deviceToken = ((await tok.json()) as { access_token: string }).access_token;
    const reg = await call('/v1/devices/register', { body: LINUX_REPORT, bearer: deviceToken, origin: false });
    expect(reg.status, await reg.clone().text()).toBe(201);
    device = Device.parse(await reg.json());
    expect(device.accountId).toBe(adaId);
    // A browser session may not register a device.
    expect((await call('/v1/devices/register', { body: LINUX_REPORT, jar: ada })).status).toBe(403);
  });

  it('session list shows the browser and the device session; heartbeat works from the device', async () => {
    const list = Session.array().parse(await (await call('/v1/sessions', { jar: ada })).json());
    expect(list.map((s) => s.kind).sort()).toEqual(['browser', 'device']);
    expect(list.find((s) => s.kind === 'browser')!.current).toBe(true);
    expect(list.find((s) => s.kind === 'device')!.deviceId).toBe(device.id);
    const hb = await call(`/v1/devices/${device.id}/heartbeat`, { body: {}, bearer: deviceToken, origin: false });
    expect(hb.status).toBe(200);
  });

  it('snapshot put stores the blob on the filesystem', async () => {
    const { buildSnapshotUpload } = await import('@cordis-accounts/domain');
    const up = await buildSnapshotUpload({ accountId: adaId, deviceId: device.id, parentId: null, files: { 'profiles/default/package.json': '{"name":"p"}\n' } });
    const put = await call('/v1/profile/snapshots', { method: 'PUT', body: up, bearer: deviceToken, origin: false, headers: { 'if-match': '""' } });
    expect(put.status, await put.clone().text()).toBe(201);
    expect(readdirSync(join(blobDir, adaId))).toHaveLength(1);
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

  it('delete-user cascades through the domain and fires the signed deletion webhook to the local receiver', async () => {
    const del = await call('/api/auth/delete-user', { body: {}, jar: ada });
    expect(del.status, await del.clone().text()).toBe(200);
    await srv.service.services.deliverDue();
    expect(hits).toHaveLength(1);
    const h = hits[0];
    expect(await srv.service.services.verifyWebhookToken(String(h.headers.authorization).replace(/^Bearer /, ''), 'sync')).toMatchObject({ accountId: adaId, event: 'account.deleted' });
    expect(JSON.parse(h.body)).toMatchObject({ type: 'account.deleted', accountId: adaId, service: 'sync' });
    const rec = await srv.service.services.listDeliveries({ accountId: adaId });
    expect(rec.map((r) => [r.service, r.state, r.attempts.length, r.attempts.at(-1)?.status])).toEqual([['sync', 'delivered', 1, 204]]);
    expect(await srv.service.store.getAccount(adaId)).toBeNull();
    expect(readdirSync(join(blobDir, adaId))).toHaveLength(0);
    expect((await call('/v1/me', { jar: ada })).status).toBe(401);
  });

  it('DELETE /v1/me removes the domain account and the Better Auth user, and fires the webhook', async () => {
    const bramId = Account.parse(await (await call('/v1/me', { jar: bram })).json()).id;
    const res = await call('/v1/me', { method: 'DELETE', jar: bram });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, links: 1 });
    const ctx = await srv.service.auth.$context;
    expect(await ctx.internalAdapter.findUserById(bramId)).toBeNull();
    expect((await call('/api/auth/get-session', { jar: bram })).status).toBe(200); // null body: no session
    expect((await call('/v1/me', { jar: bram })).status).toBe(401);
    await srv.service.services.deliverDue();
    expect(hits.map((h) => JSON.parse(h.body).accountId)).toContain(bramId);
  });

  it('every request this test made went to loopback', () => {
    for (const h of seen) expect(h).toMatch(/^127\.0\.0\.1:\d+$/);
  });
});

describe('self-hosted server boot on PGlite (Postgres) with database blobs', () => {
  it('boots on 127.0.0.1:0, creates the Better Auth and ca_* tables, answers /v1/health', async () => {
    const s = await startServer({
      port: 0,
      database: { kind: 'pglite' },
      blobs: { kind: 'db' },
      secret: secret(),
      providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
      webhookRetryIntervalMs: 0,
    });
    try {
      expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const res = await fetch(`${s.url}/v1/health`);
      expect(await res.json()).toMatchObject({ ok: true, mode: 'mock' });
      const v = (await (await fetch(`${s.url}/v1/variant`)).json()) as { database: string };
      expect(v.database).toBe('pglite');
      const { sql } = await import('kysely');
      const tables = await sql<{ table_name: string }>`select table_name from information_schema.tables where table_schema = 'public' order by table_name`.execute(s.service.db.db);
      const names = tables.rows.map((r) => r.table_name);
      for (const t of ['user', 'session', 'account', 'verification', 'deviceCode', 'ca_account', 'ca_link', 'ca_snapshot', 'ca_service_delivery']) expect(names).toContain(t);
    } finally {
      await s.close();
    }
  }, 60_000);
});
