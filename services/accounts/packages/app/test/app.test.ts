import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it } from 'vitest';
import { Account, Device, PLUGIN_LIST_MAX_BYTES, PluginList, ProviderLink, Session } from '@cordis-accounts/contracts';
import { AccountDomain, MemoryStore, opaqueId } from '@cordis-accounts/domain';
import { ADA_GITHUB, ADA_GOOGLE, BRAM_GITHUB, GIT_PLUGIN, LINUX_REPORT, REGISTRY_PLUGIN } from '@cordis-accounts/domain/conformance';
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
  const sessions = new FakeSessions();
  const domain = new AccountDomain({
    store,
    sessionRevoker: { revoke: async (id) => void (opts.dropOnRevoke && sessions.dropped.add(id)) },
  });
  const app = createApp({ domain, sessions, trustedOrigins: [ORIGIN], mode: 'mock', version: '0.1.0-test' });
  const browser = (token: string, init: RequestInit = {}) => ({ ...init, headers: { cookie: `ca.session_token=${token}`, origin: ORIGIN, ...(init.headers as object) } });
  const bearer = (token: string, init: RequestInit = {}) => ({ ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as object) } });
  const json = (body: unknown, extra: Record<string, string> = {}) => ({ body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...extra } });
  return { app, domain, store, sessions, browser, bearer, json };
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
    expect((await t.app.request('/v1/capabilities/darwin')).status).toBe(404);
    expect((await t.app.request('/v1/signin-options')).status).toBe(404);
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
    // No e-mail is stored, so none can be revealed: `?reveal=1` changes nothing.
    expect(JSON.stringify(acct)).not.toContain('@');
    expect(await (await t.app.request('/v1/me?reveal=1', t.browser(a.web))).json()).toEqual(acct);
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
    expect((await t.app.request('/v1/me', { method: 'DELETE', ...cookieOnly })).status).toBe(403);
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

  it('cross-user: a foreign device id is 404 and the listing shows only its own', async () => {
    const t = setup();
    const a = await signedIn(t, ADA_GOOGLE);
    const b = await signedIn(t, BRAM_GITHUB);
    expect((await t.app.request(`/v1/devices/${a.device.id}/revoke`, t.browser(b.web, { method: 'POST' }))).status).toBe(404);
    expect((await t.app.request(`/v1/devices/${a.device.id}/heartbeat`, t.bearer(b.dev, { method: 'POST' }))).status).toBe(404);
    expect((await (await t.app.request('/v1/devices', t.browser(b.web))).json()).map((d: { id: string }) => d.id)).toEqual([b.device.id]);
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
    expect(await del.json()).toEqual({ ok: true, devices: 1, links: 1, sessions: 2 });
    expect((await t.app.request('/v1/me', t.browser(a.web))).status).toBe(401);
    expect((await t.app.request('/v1/devices', t.bearer(a.dev))).status).toBe(401);
    expect(await (await t.app.request('/v1/me', t.browser(b.web))).text()).toBe(bMe);
    expect((await t.store.listEvents({ type: 'account.deleted' })).map((e) => e.accountId)).toEqual([a.account.id]);
  });
});

describe('GET and PUT /v1/plugins', () => {
  const put = (t: ReturnType<typeof setup>, token: string, plugins: unknown, ifMatch?: string) =>
    t.app.request('/v1/plugins', t.bearer(token, { method: 'PUT', ...t.json({ plugins }, ifMatch === undefined ? {} : { 'if-match': ifMatch }) }));
  const get = (t: ReturnType<typeof setup>, init: RequestInit) => t.app.request('/v1/plugins', init);

  it('200: revision 0 and no entries before the first write; each write answers the next revision and its ETag', async () => {
    const t = setup();
    const a = await signedIn(t);
    for (const init of [t.bearer(a.dev), t.browser(a.web)]) {
      const r = await get(t, init);
      expect(r.status).toBe(200);
      expect(r.headers.get('etag')).toBe('"0"');
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(await r.json()).toEqual({ revision: 0, plugins: [] });
    }
    const first = await put(t, a.dev, [REGISTRY_PLUGIN, GIT_PLUGIN], '"0"');
    expect(first.status).toBe(200);
    expect(first.headers.get('etag')).toBe('"1"');
    expect(PluginList.parse(await first.json())).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN] });
    const second = await put(t, a.dev, [GIT_PLUGIN], '"1"');
    expect([second.status, second.headers.get('etag')]).toEqual([200, '"2"']);
    const read = await get(t, t.browser(a.web));
    expect([read.status, read.headers.get('etag')]).toEqual([200, '"2"']);
    expect(await read.json()).toEqual({ revision: 2, plugins: [GIT_PLUGIN] });
  });

  it('412: a stale If-Match writes nothing and answers the current document with its ETag', async () => {
    const t = setup();
    const a = await signedIn(t);
    expect((await put(t, a.dev, [REGISTRY_PLUGIN], '"0"')).status).toBe(200);
    for (const stale of ['"0"', '"2"', 'W/"1"', '*', '1']) {
      const r = await put(t, a.dev, [GIT_PLUGIN], stale);
      expect(r.status, stale).toBe(412);
      expect(r.headers.get('etag')).toBe('"1"');
      expect(await r.json()).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN] });
    }
    expect(await (await get(t, t.bearer(a.dev))).json()).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN] });
  });

  it('428: a write without If-Match is refused and writes nothing', async () => {
    const t = setup();
    const a = await signedIn(t);
    const r = await put(t, a.dev, [REGISTRY_PLUGIN]);
    expect(r.status).toBe(428);
    expect(await r.json()).toEqual({ error: 'precondition_required' });
    expect(await (await get(t, t.bearer(a.dev))).json()).toEqual({ revision: 0, plugins: [] });
  });

  it('422: names the entry and the check it failed, never echoes a location or spec, and writes nothing', async () => {
    const t = setup();
    const a = await signedIn(t);
    const cases: Array<[unknown[], { entry: number; name: string | null; check: string }]> = [
      [[REGISTRY_PLUGIN, { ...GIT_PLUGIN, installedAt: '2026-11-04' }], { entry: 1, name: 'git-greeter', check: 'shape' }],
      [[{ ...REGISTRY_PLUGIN, name: 'Not A Name' }], { entry: 0, name: null, check: 'name' }],
      [[REGISTRY_PLUGIN, GIT_PLUGIN, { ...REGISTRY_PLUGIN, spec: '2.0.0' }], { entry: 2, name: '@cordis-accounts/chain-greeter', check: 'duplicate' }],
      [[{ ...REGISTRY_PLUGIN, spec: 'latest' }], { entry: 0, name: '@cordis-accounts/chain-greeter', check: 'spec' }],
      [[{ ...GIT_PLUGIN, location: null }], { entry: 0, name: 'git-greeter', check: 'location' }],
      [[{ ...REGISTRY_PLUGIN, location: 'https://user:secret-in-url@example.invalid/registry/' }], { entry: 0, name: '@cordis-accounts/chain-greeter', check: 'credentials' }],
      [[{ ...GIT_PLUGIN, location: 'https://example.invalid/owner/git-greeter.git?token=secret-in-url' }], { entry: 0, name: 'git-greeter', check: 'credentials' }],
    ];
    for (const [plugins, refusal] of cases) {
      const r = await put(t, a.dev, plugins, '"0"');
      expect(r.status, refusal.check).toBe(422);
      const text = await r.text();
      expect(JSON.parse(text)).toEqual({ error: 'plugin_rejected', ...refusal });
      expect(text).not.toContain('secret-in-url');
    }
    expect((await put(t, a.dev, 'not a list', '"0"')).status).toBe(400);
    expect((await t.app.request('/v1/plugins', t.bearer(a.dev, { method: 'PUT', body: '{not json', headers: { 'if-match': '"0"' } }))).status).toBe(400);
    expect(await (await get(t, t.bearer(a.dev))).json()).toEqual({ revision: 0, plugins: [] });
  });

  it('auth: reading needs a session; writing needs the server\'s own credential', async () => {
    const t = setup();
    const a = await signedIn(t);
    expect((await get(t, {})).status).toBe(401);
    const anonymous = await t.app.request('/v1/plugins', { method: 'PUT', ...t.json({ plugins: [] }, { 'if-match': '"0"' }) });
    expect(anonymous.status).toBe(401);
    for (const [init, status] of [
      [t.browser(a.web, { method: 'PUT', ...t.json({ plugins: [] }, { 'if-match': '"0"', origin: ORIGIN }) }), 403],
      [t.bearer(a.web, { method: 'PUT', ...t.json({ plugins: [] }, { 'if-match': '"0"' }) }), 403],
    ] as const) {
      const r = await t.app.request('/v1/plugins', init);
      expect(r.status).toBe(status);
      expect(await r.json()).toEqual({ error: 'device_session_required' });
    }
    expect(await (await get(t, t.bearer(a.dev))).json()).toEqual({ revision: 0, plugins: [] });
  });

  it('isolation: each account has its own list and revision', async () => {
    const t = setup();
    const a = await signedIn(t, ADA_GOOGLE);
    const b = await signedIn(t, BRAM_GITHUB);
    expect((await put(t, a.dev, [REGISTRY_PLUGIN], '"0"')).status).toBe(200);
    expect(await (await get(t, t.bearer(b.dev))).json()).toEqual({ revision: 0, plugins: [] });
    expect(await (await get(t, t.browser(b.web))).json()).toEqual({ revision: 0, plugins: [] });
    // B's credential writes B's list, whatever revision A is at.
    expect((await put(t, b.dev, [GIT_PLUGIN], '"1"')).status).toBe(412);
    expect((await put(t, b.dev, [GIT_PLUGIN], '"0"')).status).toBe(200);
    expect(await (await get(t, t.bearer(a.dev))).json()).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN] });
    expect(await (await get(t, t.bearer(b.dev))).json()).toEqual({ revision: 1, plugins: [GIT_PLUGIN] });
  });

  it('ceiling: more than 1000 entries or a body over 256 KiB is refused with 413', async () => {
    const t = setup();
    const a = await signedIn(t);
    const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ ...REGISTRY_PLUGIN, name: `plugin-${i}` }));
    const many = await put(t, a.dev, entries(1001), '"0"');
    expect(many.status).toBe(413);
    expect(await many.json()).toEqual({ error: 'payload_too_large', limit: 'entries', max: 1000 });
    expect((await put(t, a.dev, entries(1000), '"0"')).status).toBe(200);
    // Exactly 256 KiB is taken; one byte more is not. JSON whitespace pads the body.
    const body = (bytes: number) => {
      const text = JSON.stringify({ plugins: [] });
      return text + ' '.repeat(bytes - text.length);
    };
    const send = (text: string, ifMatch: string) => t.app.request('/v1/plugins', t.bearer(a.dev, { method: 'PUT', body: text, headers: { 'content-type': 'application/json', 'if-match': ifMatch } }));
    const over = await send(body(PLUGIN_LIST_MAX_BYTES + 1), '"1"');
    expect(over.status).toBe(413);
    expect(await over.json()).toEqual({ error: 'payload_too_large', limit: 'bytes', max: 262_144 });
    expect((await send(body(PLUGIN_LIST_MAX_BYTES), '"1"')).status).toBe(200);
    expect(await (await get(t, t.bearer(a.dev))).json()).toEqual({ revision: 2, plugins: [] });
  });

  it('deleting the account deletes its list', async () => {
    const t = setup();
    const a = await signedIn(t);
    expect((await put(t, a.dev, [REGISTRY_PLUGIN], '"0"')).status).toBe(200);
    expect((await t.app.request('/v1/me', t.browser(a.web, { method: 'DELETE' }))).status).toBe(200);
    expect(await t.store.getPluginList(a.account.id)).toBeNull();
    expect((await get(t, t.bearer(a.dev))).status).toBe(401);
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
