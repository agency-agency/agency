import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it } from 'vitest';
import { Account, Device, ProfileSnapshot, ProviderLink, Session, SnapshotSummary } from '@cordis-accounts/contracts';
import { AccountDomain, MemoryBlobStore, MemoryStore, buildSnapshotUpload, opaqueId } from '@cordis-accounts/domain';
import { ADA_GITHUB, ADA_GOOGLE, BRAM_GITHUB, LINUX_REPORT } from '@cordis-accounts/domain/conformance';
import { createApp, type ResolvedSession, type SessionResolver } from '../src/index.ts';

const ORIGIN = 'http://127.0.0.1:4800';

/** Fake resolver: token -> session. Bearer header or `ca.session_token` cookie. */
class FakeSessions implements SessionResolver {
  tokens = new Map<string, Omit<ResolvedSession, 'via'>>();
  dropped = new Set<string>(); // session ids the auth layer deleted
  issue(accountId: string, kind: 'browser' | 'device'): string {
    const token = opaqueId('tok');
    this.tokens.set(token, { sessionId: opaqueId('sess'), accountId, kind, createdAt: new Date().toISOString(), expiresAt: '2099-01-01T00:00:00.000Z' });
    return token;
  }
  async resolve(req: Request): Promise<ResolvedSession | null> {
    const auth = req.headers.get('authorization');
    const bearer = auth?.match(/^Bearer (.+)$/)?.[1];
    const cookie = req.headers.get('cookie')?.match(/(?:^|;\s*)ca\.session_token=([^;]+)/)?.[1];
    const token = bearer ?? cookie;
    const s = token ? this.tokens.get(token) : undefined;
    if (!s || this.dropped.has(s.sessionId)) return null;
    return { ...s, via: bearer ? 'bearer' : 'cookie' };
  }
}

function setup(opts: { dropOnRevoke?: boolean } = {}) {
  const store = new MemoryStore();
  const blobs = new MemoryBlobStore();
  const sessions = new FakeSessions();
  const domain = new AccountDomain({
    store,
    blobs,
    sessionRevoker: { revoke: async (id) => void (opts.dropOnRevoke && sessions.dropped.add(id)) },
  });
  const app = createApp({ domain, sessions, trustedOrigins: [ORIGIN], mode: 'mock', version: '0.1.0-test' });
  const browser = (token: string, init: RequestInit = {}) => ({ ...init, headers: { cookie: `ca.session_token=${token}`, origin: ORIGIN, ...(init.headers as object) } });
  const bearer = (token: string, init: RequestInit = {}) => ({ ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as object) } });
  const json = (body: unknown, extra: Record<string, string> = {}) => ({ body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...extra } });
  return { app, domain, store, blobs, sessions, browser, bearer, json };
}

async function signedIn(t: ReturnType<typeof setup>, identity = ADA_GOOGLE) {
  const { account } = await t.domain.signIn(identity);
  const web = t.sessions.issue(account.id, 'browser');
  const dev = t.sessions.issue(account.id, 'device');
  const reg = await t.app.request('/v1/devices/register', t.bearer(dev, { method: 'POST', ...t.json(LINUX_REPORT) }));
  expect(reg.status).toBe(201);
  const device = Device.parse(await reg.json());
  return { account, web, dev, device };
}

describe('createApp /v1 over MemoryStore (app.request)', () => {
  it('public routes', async () => {
    const t = setup();
    expect(await (await t.app.request('/v1/health')).json()).toMatchObject({ ok: true, mode: 'mock', version: '0.1.0-test' });
    const caps = await (await t.app.request('/v1/capabilities/darwin')).json();
    expect(caps.never).toContain('desktop.window-manager');
    expect((await t.app.request('/v1/capabilities/windows')).status).toBe(404);
    expect((await t.app.request('/nope')).status).toBe(404);
  });

  it('sess: 401 without a credential; responses validate against contracts', async () => {
    const t = setup();
    expect((await t.app.request('/v1/me')).status).toBe(401);
    expect(await (await t.app.request('/v1/me')).json()).toEqual({ error: 'unauthorized' });
    const a = await signedIn(t);
    const me = await t.app.request('/v1/me', t.browser(a.web));
    expect(me.status).toBe(200);
    expect(me.headers.get('cache-control')).toBe('no-store');
    const acct = Account.parse(await me.json());
    expect(acct.id).toBe(a.account.id);
    expect(acct.links[0].emailAtLink).toBeUndefined();
    expect(Account.parse(await (await t.app.request('/v1/me?reveal=1', t.browser(a.web))).json()).links[0].emailAtLink).toBe('shared-person@example.invalid');
    expect(Account.parse(await (await t.app.request('/v1/me?reveal=1', t.bearer(a.dev))).json()).links[0].emailAtLink).toBeUndefined();
    ProviderLink.array().parse(await (await t.app.request('/v1/me/links', t.browser(a.web))).json());
    const sessions = Session.array().parse(await (await t.app.request('/v1/sessions', t.browser(a.web))).json());
    expect(sessions.find((s) => s.current)?.kind).toBe('browser');
    expect(sessions.find((s) => s.kind === 'device')?.deviceId).toBe(a.device.id);
  });

  it('device registration only by a device-kind Bearer session', async () => {
    const t = setup();
    const a = await signedIn(t);
    const asBrowser = await t.app.request('/v1/devices/register', t.browser(a.web, { method: 'POST', ...t.json(LINUX_REPORT) }));
    expect(asBrowser.status).toBe(403);
    expect(await asBrowser.json()).toEqual({ error: 'device_session_required' });
    const webAsBearer = await t.app.request('/v1/devices/register', t.bearer(a.web, { method: 'POST', ...t.json(LINUX_REPORT) }));
    expect(webAsBearer.status).toBe(403);
    const again = Device.parse(await (await t.app.request('/v1/devices/register', t.bearer(a.dev, { method: 'POST', ...t.json(LINUX_REPORT) }))).json());
    expect(again.id).toBe(a.device.id);
    const bad = await t.app.request('/v1/devices/register', t.bearer(a.dev, { method: 'POST', body: '{not json', headers: { 'content-type': 'application/json' } }));
    expect(bad.status).toBe(400);
  });

  it('csrf: state-changing cookie requests need the service Origin; Bearer does not', async () => {
    const t = setup();
    const a = await signedIn(t);
    const cookieOnly = { headers: { cookie: `ca.session_token=${a.web}` } };
    expect((await t.app.request(`/v1/devices/${a.device.id}/revoke`, { method: 'POST', ...cookieOnly })).status).toBe(403);
    const evil = { headers: { cookie: `ca.session_token=${a.web}`, origin: 'http://evil.example.invalid' } };
    const r = await t.app.request(`/v1/devices/${a.device.id}/revoke`, { method: 'POST', ...evil });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'csrf' });
    expect((await t.app.request('/v1/profile/snapshots', { method: 'DELETE', ...cookieOnly })).status).toBe(403);
    // GET with cookie and no Origin is fine
    expect((await t.app.request('/v1/devices', cookieOnly)).status).toBe(200);
    // Bearer state change without Origin is fine
    expect((await t.app.request(`/v1/devices/${a.device.id}/heartbeat`, t.bearer(a.dev, { method: 'POST' }))).status).toBe(200);
  });

  it('revoke device from the browser ⇒ its Bearer gets 401 device_revoked; other sessions unaffected', async () => {
    const t = setup();
    const a = await signedIn(t);
    const r = await t.app.request(`/v1/devices/${a.device.id}/revoke`, t.browser(a.web, { method: 'POST' }));
    expect(r.status).toBe(200);
    expect(Device.parse(await r.json()).revokedAt).toBeDefined();
    const hb = await t.app.request(`/v1/devices/${a.device.id}/heartbeat`, t.bearer(a.dev, { method: 'POST' }));
    expect(hb.status).toBe(401);
    expect(await hb.json()).toEqual({ error: 'device_revoked' });
    expect((await t.app.request('/v1/me', t.bearer(a.dev))).status).toBe(401);
    expect((await t.app.request('/v1/me', t.browser(a.web))).status).toBe(200);
  });

  it('revoke when the auth layer deletes the session ⇒ plain 401 unauthorized', async () => {
    const t = setup({ dropOnRevoke: true });
    const a = await signedIn(t);
    await t.app.request(`/v1/devices/${a.device.id}/revoke`, t.browser(a.web, { method: 'POST' }));
    const hb = await t.app.request(`/v1/devices/${a.device.id}/heartbeat`, t.bearer(a.dev, { method: 'POST' }));
    expect(hb.status).toBe(401);
  });

  it('snapshots: If-Match put, 412 on mismatch, 428 without If-Match, 422 {rule,path}, cross-user 404', async () => {
    const t = setup();
    const a = await signedIn(t, ADA_GOOGLE);
    const b = await signedIn(t, BRAM_GITHUB);
    const files = { 'profiles/default/package.json': '{"dependencies":{"@cordis-accounts/plugin-greeting":"0.1.0"}}\n' };
    const up = await buildSnapshotUpload({ accountId: a.account.id, deviceId: a.device.id, parentId: null, files });
    const put = (token: string, body: unknown, ifMatch?: string) =>
      t.app.request('/v1/profile/snapshots', t.bearer(token, { method: 'PUT', ...t.json(body, ifMatch === undefined ? {} : { 'if-match': ifMatch }) }));

    expect((await put(a.dev, up)).status).toBe(428);
    const r1 = await put(a.dev, up, '""');
    expect(r1.status).toBe(201);
    const s1 = SnapshotSummary.parse(await r1.json());
    expect(r1.headers.get('etag')).toBe(`"${s1.id}"`);
    const stale = await put(a.dev, up, '');
    expect(stale.status).toBe(412);
    expect(await stale.json()).toEqual({ error: 'precondition_failed', head: s1.id });
    expect(await (await t.app.request('/v1/profile/head', t.bearer(a.dev))).json()).toEqual({ snapshotId: s1.id });

    const poisoned = { ...up, parentId: s1.id, files: { ...up.files, '.env': btoa('SECRET=CANARY') } };
    const rej = await put(a.dev, poisoned, s1.id);
    expect(rej.status).toBe(422);
    const rejBody = await rej.json();
    expect(rejBody).toEqual({ error: 'snapshot_rejected', rule: 'inventory.closed', path: '.env' });
    expect(JSON.stringify(rejBody)).not.toContain('CANARY');

    const full = ProfileSnapshot.parse(await (await t.app.request(`/v1/profile/snapshots/${s1.id}`, t.browser(a.web))).json());
    expect(full.files).toEqual(up.files);
    SnapshotSummary.array().parse(await (await t.app.request('/v1/profile/snapshots', t.browser(a.web))).json());

    // cross-user: B sees nothing of A's
    const foreign = await t.app.request(`/v1/profile/snapshots/${s1.id}`, t.bearer(b.dev));
    expect(foreign.status).toBe(404);
    expect(await (await t.app.request('/v1/profile/snapshots', t.bearer(b.dev))).json()).toEqual([]);
    expect((await t.app.request(`/v1/devices/${a.device.id}/revoke`, t.browser(b.web, { method: 'POST' }))).status).toBe(404);
    expect((await t.app.request(`/v1/devices/${a.device.id}/heartbeat`, t.bearer(b.dev, { method: 'POST' }))).status).toBe(404);
    expect((await (await t.app.request('/v1/devices', t.browser(b.web))).json()).map((d: { id: string }) => d.id)).toEqual([b.device.id]);
    const intoA = await put(b.dev, { ...up, createdByDeviceId: b.device.id }, '');
    expect(intoA.status).toBe(400);
    expect(await (await t.app.request('/v1/profile/head', t.bearer(a.dev))).json()).toEqual({ snapshotId: s1.id });

    // DELETE removes all of A's snapshots only
    const upB = await buildSnapshotUpload({ accountId: b.account.id, deviceId: b.device.id, parentId: null, files });
    expect((await put(b.dev, upB, '')).status).toBe(201);
    expect(await (await t.app.request('/v1/profile/snapshots', t.browser(a.web, { method: 'DELETE' }))).json()).toEqual({ deleted: 1 });
    expect(await (await t.app.request('/v1/profile/head', t.bearer(a.dev))).json()).toEqual({ snapshotId: null });
    expect(await (await t.app.request('/v1/profile/snapshots', t.bearer(b.dev))).json()).toHaveLength(1);
  });

  it('body limit: oversized upload is 413', async () => {
    const store = new MemoryStore();
    const sessions = new FakeSessions();
    const domain = new AccountDomain({ store, blobs: new MemoryBlobStore() });
    const app = createApp({ domain, sessions, trustedOrigins: [ORIGIN], maxBodyBytes: 1024 });
    const { account } = await domain.signIn(ADA_GOOGLE);
    const dev = sessions.issue(account.id, 'device');
    const r = await app.request('/v1/profile/snapshots', {
      method: 'PUT',
      body: 'x'.repeat(4096),
      headers: { authorization: `Bearer ${dev}`, 'if-match': '""', 'content-type': 'application/json' },
    });
    expect(r.status).toBe(413);
  });

  it('unlink and account deletion via /v1/me', async () => {
    const t = setup();
    const a = await signedIn(t, ADA_GOOGLE);
    const b = await signedIn(t, BRAM_GITHUB);
    const gh = await t.domain.linkProvider(a.account.id, ADA_GITHUB);
    const [google] = (await t.domain.listLinks(a.account.id)).filter((l) => l.provider === 'google');
    expect((await t.app.request(`/v1/me/links/${gh.id}/unlink`, t.browser(b.web, { method: 'POST' }))).status).toBe(404);
    expect((await t.app.request(`/v1/me/links/${gh.id}/unlink`, t.browser(a.web, { method: 'POST' }))).status).toBe(200);
    const last = await t.app.request(`/v1/me/links/${google.id}/unlink`, t.browser(a.web, { method: 'POST' }));
    expect(last.status).toBe(409);
    expect(await last.json()).toEqual({ error: 'last_link' });

    const bMe = await (await t.app.request('/v1/me', t.browser(b.web))).text();
    const del = await t.app.request('/v1/me', t.browser(a.web, { method: 'DELETE' }));
    expect(await del.json()).toEqual({ ok: true, devices: 1, snapshots: 0, links: 1, sessions: 2 });
    expect((await t.app.request('/v1/me', t.browser(a.web))).status).toBe(401);
    expect((await t.app.request('/v1/devices', t.bearer(a.dev))).status).toBe(401);
    expect(await (await t.app.request('/v1/me', t.browser(b.web))).text()).toBe(bMe);
    expect((await t.store.listEvents({ type: 'account.deleted' })).map((e) => e.accountId)).toEqual([a.account.id]);
  });
});

describe('runtimes', () => {
  it('serves on @hono/node-server bound to 127.0.0.1:0', async () => {
    const t = setup();
    const a = await signedIn(t);
    const server = serve({ fetch: t.app.fetch, port: 0, hostname: '127.0.0.1' });
    try {
      await new Promise<void>((r) => (server.listening ? r() : server.once('listening', () => r())));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('no address');
      expect(addr.address).toBe('127.0.0.1');
      const base = `http://127.0.0.1:${addr.port}`;
      expect((await fetch(`${base}/v1/health`)).status).toBe(200);
      const me = await fetch(`${base}/v1/me`, { headers: { authorization: `Bearer ${a.dev}` } });
      expect(Account.parse(await me.json()).id).toBe(a.account.id);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('Workers shape: app.fetch(request, env, ctx) is a plain fetch handler', async () => {
    const t = setup();
    const worker = { fetch: t.app.fetch };
    const res = await worker.fetch(new Request('https://accounts.example.invalid/v1/health'), {}, { waitUntil() {}, passThroughOnException() {}, props: {} } as never);
    expect(res.status).toBe(200);
  });

  it('domain and app sources are runtime-neutral: no node:* imports, no process', () => {
    const roots = [join(import.meta.dirname, '../src'), join(import.meta.dirname, '../../domain/src')];
    for (const root of roots)
      for (const f of readdirSync(root).filter((n) => n.endsWith('.ts'))) {
        const src = readFileSync(join(root, f), 'utf8');
        expect(src, `${root}/${f}`).not.toMatch(/from\s+['"]node:|import\(['"]node:|require\(/);
        expect(src, `${root}/${f}`).not.toMatch(/\bprocess\.|\bBuffer\b|__dirname/);
      }
  });
});
