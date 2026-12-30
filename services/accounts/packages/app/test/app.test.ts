import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it } from 'vitest';
import { Account, AgencyList, Device, KeyList, PLUGIN_LIST_MAX_BYTES, PluginList, ProviderLink, Session, Skill, SkillList, TakeoverOffer } from '@cordis-accounts/contracts';
import { AccountDomain, MemoryStore, SYNC_SMALL_BODY_MAX_BYTES, opaqueId, type DomainEvent } from '@cordis-accounts/domain';
import { ADA_GITHUB, ADA_GOOGLE, BRAM_GITHUB, GIT_PLUGIN, LINUX_REPORT, REGISTRY_PLUGIN } from '@cordis-accounts/domain/conformance';
import { keyBody, skillBody, vaultBody } from '@cordis-accounts/domain/sync-conformance';
import { memorySqlSyncStore } from '@cordis-accounts/domain/node-sqlite';
import {
  AUTH_BODY_MAX_BYTES,
  BEARER_AUTH_PATHS,
  MemoryRateLimiter,
  UNREGISTERED_DEVICE_ROUTES,
  createApp,
  createAuthRoutes,
  hostnameOf,
  noneMatch,
  rateLimitAddress,
  recordTakeoverOffer,
  type ResolvedSession,
  type SessionResolver,
  type Verifications,
} from '../src/index.ts';

const ORIGIN = 'http://127.0.0.1:4800';

/** Fake resolver: token -> session. Bearer header or `ca.session_token` cookie. */
class FakeSessions implements SessionResolver {
  tokens = new Map<string, Omit<ResolvedSession, 'via'>>();
  dropped = new Set<string>(); // session ids the auth layer deleted
  issue(accountId: string, kind: 'browser' | 'device', signedInSecondsAgo = 0): string {
    const token = opaqueId('tok');
    const createdAt = new Date(Date.now() - signedInSecondsAgo * 1000).toISOString();
    this.tokens.set(token, { sessionId: opaqueId('sess'), accountId, kind, createdAt, expiresAt: '2099-01-01T00:00:00.000Z' });
    return token;
  }
  session(token: string) {
    return this.tokens.get(token)!;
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

/** Better Auth's verification rows, in memory. */
class MemoryVerifications implements Verifications {
  rows = new Map<string, { value: string; expiresAt: Date }>();
  async put(identifier: string, value: string, expiresAt: Date) {
    this.rows.set(identifier, { value, expiresAt });
  }
  async find(identifier: string) {
    const v = this.rows.get(identifier);
    return v && v.expiresAt.getTime() > Date.now() ? v : null;
  }
  async consume(identifier: string) {
    const v = await this.find(identifier);
    this.rows.delete(identifier);
    return v;
  }
  async remove(identifier: string) {
    this.rows.delete(identifier);
  }
}

function setup(opts: { dropOnRevoke?: boolean } = {}) {
  const store = new MemoryStore();
  const sessions = new FakeSessions();
  const events: DomainEvent[] = [];
  const domain = new AccountDomain({
    store,
    events: { emit: async (e) => void events.push(e) },
    sessionRevoker: { revoke: async (id) => void (opts.dropOnRevoke && sessions.dropped.add(id)) },
    sync: memorySqlSyncStore().sync,
  });
  const verifications = new MemoryVerifications();
  const app = createApp({ domain, sessions, trustedOrigins: [ORIGIN], mode: 'mock', version: '0.1.0-test', verifications });
  const browser = (token: string, init: RequestInit = {}) => ({ ...init, headers: { cookie: `ca.session_token=${token}`, origin: ORIGIN, ...(init.headers as object) } });
  const bearer = (token: string, init: RequestInit = {}) => ({ ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as object) } });
  const json = (body: unknown, extra: Record<string, string> = {}) => ({ body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...extra } });
  return { app, domain, store, sessions, events, verifications, browser, bearer, json };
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

  it('a device report or a revoke-others body larger than those routes read is refused, and nothing changes', async () => {
    const t = setup();
    const a = await signedIn(t);
    const tooLarge = { error: 'payload_too_large', limit: 'bytes', max: SYNC_SMALL_BODY_MAX_BYTES };
    const pad = 'x'.repeat(SYNC_SMALL_BODY_MAX_BYTES);
    const report = await t.app.request('/v1/devices/register', t.bearer(a.dev, { method: 'POST', ...t.json({ ...LINUX_REPORT, dshVersion: pad }) }));
    expect([report.status, await report.json()]).toEqual([413, tooLarge]);
    const others = await t.app.request('/v1/sessions/revoke-others', { method: 'POST', body: JSON.stringify({ pad }), headers: { ...t.browser(a.web).headers, 'content-type': 'application/json' } });
    expect([others.status, await others.json()]).toEqual([413, tooLarge]);
    expect((await t.store.listDevices(a.account.id)).map((d) => d.report)).toEqual([LINUX_REPORT]);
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
    // Nothing of the account stays: not even its events. account.deleted went to the event sinks.
    expect(await t.store.listEvents({ accountId: a.account.id })).toEqual([]);
    expect(t.events.filter((e) => e.type === 'account.deleted').map((e) => e.accountId)).toEqual([a.account.id]);
  });

  it('API responses carry HSTS and nosniff', async () => {
    const t = setup();
    for (const path of ['/v1/health', '/v1/me', '/v1/nope']) {
      const r = await t.app.request(path);
      expect(r.headers.get('strict-transport-security'), path).toBe('max-age=31536000; includeSubDomains');
      expect(r.headers.get('x-content-type-options'), path).toBe('nosniff');
    }
  });
});

describe("a server's credential", () => {
  it('cannot delete the account, link or unlink a sign-in, remove another server or end another session, or take over', async () => {
    const t = setup();
    const a = await signedIn(t);
    await t.domain.linkProvider(a.account.id, ADA_GITHUB);
    const [gh] = (await t.domain.listLinks(a.account.id)).filter((l) => l.provider === 'github');
    const dev2 = t.sessions.issue(a.account.id, 'device');
    const second = Device.parse(await (await t.app.request('/v1/devices/register', t.bearer(dev2, { method: 'POST', ...t.json({ ...LINUX_REPORT, arch: 'aarch64' }) }))).json());
    const webSession = t.sessions.session(a.web).sessionId;
    await t.app.request('/v1/me', t.browser(a.web)); // the browser session is in the list
    await recordTakeoverOffer(t.verifications, a.account.id, BRAM_GITHUB);
    const before = JSON.stringify([await t.domain.getAccount(a.account.id), await t.domain.listDevices(a.account.id), await t.domain.listSessions(a.account.id)]);

    const forbidden: Array<[string, string, unknown?]> = [
      ['DELETE', '/v1/me'],
      ['POST', `/v1/me/links/${gh.id}/unlink`],
      ['POST', '/api/auth/unlink-account', { accountId: gh.id }],
      ['POST', `/v1/devices/${second.id}/revoke`],
      ['DELETE', `/v1/sessions/${t.sessions.session(dev2).sessionId}`],
      ['POST', `/v1/sessions/${webSession}/revoke`],
      ['POST', '/v1/sessions/revoke-others', { includeDevices: true }],
      ['POST', '/v1/me/takeover'],
      ['GET', '/v1/me/takeover'],
      ['DELETE', '/v1/me/takeover'],
    ];
    for (const [method, path, body] of forbidden) {
      const r = await t.app.request(path, t.bearer(a.dev, { method, ...(body === undefined ? {} : t.json(body)) }));
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(await r.json(), `${method} ${path}`).toEqual({ error: 'browser_session_required' });
    }
    // A browser session's token presented as a bearer is no browser either.
    const asBearer = await t.app.request('/v1/me', t.bearer(a.web, { method: 'DELETE' }));
    expect([asBearer.status, await asBearer.json()]).toEqual([403, { error: 'browser_session_required' }]);
    expect(JSON.stringify([await t.domain.getAccount(a.account.id), await t.domain.listDevices(a.account.id), await t.domain.listSessions(a.account.id)])).toBe(before);
    expect(t.verifications.rows.has(`takeover:${a.account.id}`)).toBe(true);
  });

  it('can read the account, read and write the plugin list, heartbeat, and sign itself out', async () => {
    const t = setup();
    const a = await signedIn(t);
    for (const path of ['/v1/me', '/v1/me/links', '/v1/devices', '/v1/sessions', '/v1/plugins']) expect((await t.app.request(path, t.bearer(a.dev))).status, path).toBe(200);
    expect((await t.app.request('/v1/plugins', t.bearer(a.dev, { method: 'PUT', ...t.json({ plugins: [REGISTRY_PLUGIN] }, { 'if-match': '"0"' }) }))).status).toBe(200);
    expect((await t.app.request(`/v1/devices/${a.device.id}/heartbeat`, t.bearer(a.dev, { method: 'POST' }))).status).toBe(200);
    const out = await t.app.request(`/v1/devices/${a.device.id}/revoke`, t.bearer(a.dev, { method: 'POST' }));
    expect(out.status).toBe(200);
    expect(Device.parse(await out.json()).revokedAt).toBeDefined();
    // From then on it is refused with the signed-out answer.
    const after = await t.app.request('/v1/me', t.bearer(a.dev));
    expect([after.status, await after.json()]).toEqual([401, { error: 'device_revoked' }]);
  });

  it('before it registers, it may only read whose account it joined and register: it is not on the account page yet', async () => {
    const t = setup();
    const a = await signedIn(t);
    const fresh = t.sessions.issue(a.account.id, 'device');
    expect([...UNREGISTERED_DEVICE_ROUTES].sort()).toEqual(['GET /v1/me', 'POST /v1/devices/register']);
    const refused: Array<[string, string, unknown?, Record<string, string>?]> = [
      ['GET', '/v1/plugins'],
      ['PUT', '/v1/plugins', { plugins: [REGISTRY_PLUGIN] }, { 'if-match': '"0"' }],
      ['GET', '/v1/me/links'],
      ['GET', '/v1/devices'],
      ['GET', '/v1/sessions'],
      ['POST', `/v1/devices/${a.device.id}/heartbeat`, {}],
    ];
    for (const [method, path, body, extra] of refused) {
      const r = await t.app.request(path, t.bearer(fresh, { method, ...(body === undefined ? {} : t.json(body, extra)) }));
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(await r.json(), `${method} ${path}`).toEqual({ error: 'forbidden', reason: 'device_not_registered' });
    }
    expect(await t.store.getPluginList(a.account.id)).toBeNull();
    expect(Account.parse(await (await t.app.request('/v1/me', t.bearer(fresh))).json()).id).toBe(a.account.id);
    const reg = await t.app.request('/v1/devices/register', t.bearer(fresh, { method: 'POST', ...t.json(LINUX_REPORT) }));
    expect(reg.status).toBe(201);
    // Registered, it is listed (and so can be removed), and from then on it does what a server does.
    expect((await t.domain.listDevices(a.account.id)).map((d) => d.sessionId)).toContain(t.sessions.session(fresh).sessionId);
    expect((await t.app.request('/v1/plugins', t.bearer(fresh, { method: 'PUT', ...t.json({ plugins: [REGISTRY_PLUGIN] }, { 'if-match': '"0"' }) }))).status).toBe(200);
  });

  it('may end its own session (that removes the server), not another', async () => {
    const t = setup();
    const a = await signedIn(t);
    const own = t.sessions.session(a.dev).sessionId;
    const r = await t.app.request(`/v1/sessions/${own}`, t.bearer(a.dev, { method: 'DELETE' }));
    expect(r.status).toBe(200);
    expect((await t.domain.listDevices(a.account.id))[0].revokedAt).toBeDefined();
    expect(await (await t.app.request('/v1/me', t.bearer(a.dev))).json()).toEqual({ error: 'device_revoked' });
  });
});

describe('a browser sign-in older than 10 minutes', () => {
  it('cannot delete the account, link-related changes or remove a server: session_not_fresh, nothing changes', async () => {
    const t = setup();
    const a = await signedIn(t);
    await t.domain.linkProvider(a.account.id, ADA_GITHUB);
    const [gh] = (await t.domain.listLinks(a.account.id)).filter((l) => l.provider === 'github');
    const stale = t.sessions.issue(a.account.id, 'browser', 601);
    await t.domain.signIn(BRAM_GITHUB);
    await t.app.request('/v1/me', t.browser(a.web)); // the other browser session is in the list
    await recordTakeoverOffer(t.verifications, a.account.id, BRAM_GITHUB);
    const before = JSON.stringify([await t.domain.getAccount(a.account.id), await t.domain.listDevices(a.account.id)]);
    const refused: Array<[string, string, unknown?]> = [
      ['DELETE', '/v1/me'],
      ['POST', `/v1/me/links/${gh.id}/unlink`],
      ['POST', '/api/auth/unlink-account', { accountId: gh.id }],
      ['POST', `/v1/devices/${a.device.id}/revoke`],
      ['DELETE', `/v1/sessions/${t.sessions.session(a.dev).sessionId}`],
      ['POST', `/v1/sessions/${t.sessions.session(a.dev).sessionId}/revoke`],
      ['POST', '/v1/sessions/revoke-others', { includeDevices: true }],
      ['POST', '/v1/me/takeover'],
    ];
    for (const [method, path, body] of refused) {
      const r = await t.app.request(path, t.browser(stale, { method, ...(body === undefined ? {} : t.json(body)) }));
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(await r.json(), `${method} ${path}`).toEqual({ error: 'session_not_fresh', maxAge: 600 });
    }
    expect(JSON.stringify([await t.domain.getAccount(a.account.id), await t.domain.listDevices(a.account.id)])).toBe(before);
    expect(t.verifications.rows.has(`takeover:${a.account.id}`)).toBe(true);
    // Reading, and ending other browser sessions, need no fresh sign-in.
    expect((await t.app.request('/v1/me/takeover', t.browser(stale))).status).toBe(200);
    expect((await t.app.request(`/v1/sessions/${t.sessions.session(a.web).sessionId}`, t.browser(stale, { method: 'DELETE' }))).status).toBe(200);
    expect((await t.app.request('/v1/sessions/revoke-others', t.browser(stale, { method: 'POST', ...t.json({}) }))).status).toBe(200);
    // The same requests from a sign-in 9 minutes old go through.
    const fresh = t.sessions.issue(a.account.id, 'browser', 540);
    expect((await t.app.request(`/v1/me/links/${gh.id}/unlink`, t.browser(fresh, { method: 'POST' }))).status).toBe(200);
    expect((await t.app.request(`/v1/devices/${a.device.id}/revoke`, t.browser(fresh, { method: 'POST' }))).status).toBe(200);
    expect((await t.app.request('/v1/me', t.browser(fresh, { method: 'DELETE' }))).status).toBe(200);
  });
});

describe('/v1/me/takeover', () => {
  async function twoAccounts() {
    const t = setup();
    const a = await signedIn(t, ADA_GOOGLE);
    const { account: b } = await t.domain.signIn(BRAM_GITHUB);
    return { t, a, b };
  }

  it('no offer: GET and POST are not_found', async () => {
    const { t, a } = await twoAccounts();
    expect((await t.app.request('/v1/me/takeover', t.browser(a.web))).status).toBe(404);
    expect((await t.app.request('/v1/me/takeover', t.browser(a.web, { method: 'POST' }))).status).toBe(404);
  });

  it('an empty account: GET describes it, POST (fresh, after confirming) deletes it and attaches the sign-in', async () => {
    const { t, a, b } = await twoAccounts();
    await recordTakeoverOffer(t.verifications, a.account.id, BRAM_GITHUB);
    const got = await t.app.request('/v1/me/takeover', t.browser(a.web));
    expect(got.status).toBe(200);
    expect(got.headers.get('cache-control')).toBe('no-store');
    const offer = TakeoverOffer.parse(await got.json());
    expect(offer).toMatchObject({ refusal: null, identity: { provider: 'github', providerLogin: 'bram-gh' }, account: { id: b.id, plugins: 0, devices: 0 } });
    expect(offer.account.links.map((l) => l.provider)).toEqual(['github']);
    const done = await t.app.request('/v1/me/takeover', t.browser(a.web, { method: 'POST' }));
    expect(done.status).toBe(200);
    const body = (await done.json()) as { ok: boolean; link: unknown };
    expect(ProviderLink.parse(body.link)).toMatchObject({ provider: 'github', accountId: a.account.id });
    expect(await t.store.getAccount(b.id)).toBeNull();
    expect((await t.domain.listLinks(a.account.id)).map((l) => l.provider).sort()).toEqual(['github', 'google']);
    // Single use.
    expect((await t.app.request('/v1/me/takeover', t.browser(a.web, { method: 'POST' }))).status).toBe(404);
  });

  it('refused with a plain reason when the other account holds a plugin entry, or a server', async () => {
    for (const holds of ['plugin', 'server'] as const) {
      const { t, a, b } = await twoAccounts();
      const bDev = t.sessions.issue(b.id, 'device');
      const bDevice = Device.parse(await (await t.app.request('/v1/devices/register', t.bearer(bDev, { method: 'POST', ...t.json(LINUX_REPORT) }))).json());
      if (holds === 'plugin') {
        // The plugin entry stays on the account after the server that wrote it signed out.
        expect((await t.app.request('/v1/plugins', t.bearer(bDev, { method: 'PUT', ...t.json({ plugins: [GIT_PLUGIN] }, { 'if-match': '"0"' }) }))).status).toBe(200);
        expect((await t.app.request(`/v1/devices/${bDevice.id}/revoke`, t.bearer(bDev, { method: 'POST' }))).status).toBe(200);
      }
      await recordTakeoverOffer(t.verifications, a.account.id, BRAM_GITHUB);
      const offer = TakeoverOffer.parse(await (await t.app.request('/v1/me/takeover', t.browser(a.web))).json());
      expect(offer.refusal, holds).toBe('account_not_empty');
      const r = await t.app.request('/v1/me/takeover', t.browser(a.web, { method: 'POST' }));
      expect(r.status, holds).toBe(409);
      expect(await r.json(), holds).toEqual({ error: 'account_not_empty', plugins: holds === 'plugin' ? 1 : 0, devices: holds === 'server' ? 1 : 0 });
      expect(await t.store.getAccount(b.id), holds).not.toBeNull();
      expect((await t.domain.listLinks(a.account.id)).map((l) => l.provider), holds).toEqual(['google']);
    }
  });

  it('DELETE cancels the offer; an expired offer is gone', async () => {
    const { t, a } = await twoAccounts();
    await recordTakeoverOffer(t.verifications, a.account.id, BRAM_GITHUB);
    expect((await t.app.request('/v1/me/takeover', t.browser(a.web, { method: 'DELETE' }))).status).toBe(200);
    expect((await t.app.request('/v1/me/takeover', t.browser(a.web))).status).toBe(404);
    await recordTakeoverOffer(t.verifications, a.account.id, BRAM_GITHUB);
    t.verifications.rows.get(`takeover:${a.account.id}`)!.expiresAt = new Date(Date.now() - 1);
    expect((await t.app.request('/v1/me/takeover', t.browser(a.web, { method: 'POST' }))).status).toBe(404);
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

describe('createAuthRoutes (in front of Better Auth)', () => {
  const USER_CODE = 'ABCDEFGH';
  function authSetup(opts: { limit?: number } = {}) {
    const t = setup();
    const seen: string[] = [];
    let now = 1_800_000_000_000;
    const limiter = new MemoryRateLimiter({ limit: opts.limit ?? 1000, periodSeconds: 60, clock: () => now });
    // A stand-in for Better Auth's handler: the shapes of the routes the wrapper reads.
    const handler = async (req: Request) => {
      const { pathname } = new URL(req.url);
      seen.push(`${req.method} ${pathname}`);
      if (pathname === '/api/auth/device/token') return Response.json({ access_token: 'tok', token_type: 'Bearer' });
      if (pathname === '/api/auth/device/code') {
        return Response.json({ device_code: 'dc', user_code: USER_CODE, verification_uri: `${ORIGIN}/device`, verification_uri_complete: `${ORIGIN}/device?user_code=${USER_CODE}`, expires_in: 900, interval: 5 });
      }
      if (pathname === '/api/auth/device') {
        const bound = (req.headers.get('cookie') ?? '').includes('ca.session_token=');
        return Response.json(bound ? { user_code: USER_CODE, status: 'pending', client_id: 'cordis-host', scope: null } : { user_code: USER_CODE, status: 'pending' });
      }
      return Response.json({ ok: true });
    };
    const routes = createAuthRoutes({
      handler,
      sessions: t.sessions,
      verifications: t.verifications,
      limiter,
      client: (c) => ({ ip: c.req.header('x-test-ip') ?? null, location: c.req.header('x-test-city') ? { city: c.req.header('x-test-city')!, country: 'NL' } : null }),
      v1: t.app,
    });
    return { ...t, routes, seen, tick: (ms: number) => void (now += ms) };
  }
  const post = (body: unknown, headers: Record<string, string> = {}) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

  it("a bearer credential reaches only get-session, sign-out and the device sign-in's own two steps", async () => {
    const t = authSetup();
    const a = await signedIn(t);
    expect([...BEARER_AUTH_PATHS].sort()).toEqual(['/api/auth/device/code', '/api/auth/device/token', '/api/auth/get-session', '/api/auth/sign-out']);
    for (const path of ['/api/auth/link-social', '/api/auth/oauth2/link', '/api/auth/device/approve', '/api/auth/device/deny', '/api/auth/revoke-session', '/api/auth/revoke-other-sessions', '/api/auth/update-user', '/api/auth/unlink-account', '/api/auth/delete-user']) {
      const r = await t.routes.request(path, t.bearer(a.dev, post({ provider: 'github', userCode: USER_CODE })));
      expect(r.status, path).toBe(403);
      expect(await r.json(), path).toEqual({ error: 'browser_session_required' });
    }
    const lookup = await t.routes.request(`/api/auth/device?user_code=${USER_CODE}`, t.bearer(a.dev));
    expect(lookup.status).toBe(403);
    expect(t.seen).toEqual([]);
    expect((await t.routes.request('/api/auth/get-session', t.bearer(a.dev))).status).toBe(200);
    expect((await t.routes.request('/api/auth/sign-out', t.bearer(a.dev, post({})))).status).toBe(200);
    expect((await t.routes.request('/api/auth/device/token', t.bearer(a.dev, post({ device_code: 'dc' })))).status).toBe(200);
    expect(t.seen).toEqual(['GET /api/auth/get-session', 'POST /api/auth/sign-out', 'POST /api/auth/device/token']);
  });

  it("a server's credential presented as the session cookie is held to the same paths", async () => {
    const t = authSetup();
    const a = await signedIn(t);
    for (const path of ['/api/auth/link-social', '/api/auth/oauth2/link', '/api/auth/device/approve', '/api/auth/device/deny', '/api/auth/update-user', '/api/auth/list-accounts', '/api/auth/unlink-account']) {
      const r = await t.routes.request(path, t.browser(a.dev, post({ provider: 'github', userCode: USER_CODE })));
      expect(r.status, path).toBe(403);
      expect(await r.json(), path).toEqual({ error: 'browser_session_required' });
    }
    const lookup = await t.routes.request(`/api/auth/device?user_code=${USER_CODE}`, t.browser(a.dev));
    expect(lookup.status).toBe(403);
    expect(t.seen).toEqual([]);
    expect((await t.routes.request('/api/auth/get-session', t.browser(a.dev))).status).toBe(200);
    expect((await t.routes.request('/api/auth/sign-out', t.browser(a.dev, post({})))).status).toBe(200);
    // A browser's cookie, a cookie that names no session, and no cookie at all go on to Better Auth.
    expect((await t.routes.request('/api/auth/list-accounts', t.browser(a.web))).status).toBe(200);
    expect((await t.routes.request('/api/auth/list-accounts', t.browser('nope'))).status).toBe(200);
    expect((await t.routes.request('/api/auth/ok')).status).toBe(200);
    expect(t.seen).toEqual(['GET /api/auth/get-session', 'POST /api/auth/sign-out', 'GET /api/auth/list-accounts', 'GET /api/auth/list-accounts', 'GET /api/auth/ok']);
  });

  it('device code: keeps the host name, address, location and time; the approver sees them on lookup', async () => {
    const t = authSetup();
    const a = await signedIn(t);
    const before = Date.now();
    const r = await t.routes.request('/api/auth/device/code', post({ client_id: 'cordis-host', scope: 'device', hostname: 'build-box' }, { 'x-test-ip': '198.51.100.7', 'x-test-city': 'Utrecht' }));
    expect(r.status).toBe(200);
    expect(((await r.json()) as { user_code: string }).user_code).toBe(USER_CODE);
    const kept = t.verifications.rows.get(`device-request:${USER_CODE}`)!;
    expect(kept.expiresAt.getTime() - before).toBeGreaterThanOrEqual(900_000 - 1000);
    expect(kept.expiresAt.getTime() - before).toBeLessThanOrEqual(900_000 + 1000);
    // The bound approver (a browser session) sees them; the code in any spelling Better Auth accepts.
    const look = await t.routes.request(`/api/auth/device?user_code=abcd-efgh`, t.browser(a.web));
    const body = (await look.json()) as { client_id: string; request: { hostname: string; ip: string; location: unknown; requestedAt: string } };
    expect(body).toMatchObject({ client_id: 'cordis-host', request: { hostname: 'build-box', ip: '198.51.100.7', location: { city: 'Utrecht', country: 'NL' } } });
    expect(Date.parse(body.request.requestedAt)).toBeGreaterThanOrEqual(before - 1000);
    // Anyone else gets Better Auth's answer unchanged.
    expect(await (await t.routes.request(`/api/auth/device?user_code=${USER_CODE}`)).json()).toEqual({ user_code: USER_CODE, status: 'pending' });
    // Once the device has its credential, the details go; the device code itself is never kept in clear.
    expect([...t.verifications.rows.keys()].sort()).toEqual([expect.stringMatching(/^device-code:[0-9a-f]{64}$/), `device-request:${USER_CODE}`]);
    expect((await t.routes.request('/api/auth/device/token', post({ device_code: 'dc' }))).status).toBe(200);
    expect([...t.verifications.rows.keys()]).toEqual([]);
  });

  it('approving needs the request details: without them the approval is refused and never reaches Better Auth', async () => {
    const t = authSetup();
    const a = await signedIn(t);
    expect((await t.routes.request('/api/auth/device/code', post({ client_id: 'cordis-host', hostname: 'build-box' }))).status).toBe(200);
    t.seen.length = 0;
    // With the details kept, in any spelling of the code Better Auth accepts: passed on.
    expect((await t.routes.request('/api/auth/device/approve', t.browser(a.web, post({ userCode: 'abcd-efgh' })))).status).toBe(200);
    expect(t.seen).toEqual(['POST /api/auth/device/approve']);
    // The details gone (expired, removed, or never written), or no code named: refused here.
    await t.verifications.remove(`device-request:${USER_CODE}`);
    for (const body of [{ userCode: USER_CODE }, { userCode: 'ZZZZZZZZ' }, {}, { userCode: 42 }]) {
      const r = await t.routes.request('/api/auth/device/approve', t.browser(a.web, post(body)));
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(await r.json()).toEqual({ error: 'invalid_request', reason: 'request_details' });
    }
    // Deny stays open, so the person can still turn the request down.
    expect((await t.routes.request('/api/auth/device/deny', t.browser(a.web, post({ userCode: USER_CODE })))).status).toBe(200);
    expect(t.seen).toEqual(['POST /api/auth/device/approve', 'POST /api/auth/device/deny']);
  });

  it('device code: a form body works, an unusable host name is kept as null, and a caller-named user_id is refused', async () => {
    const t = authSetup();
    const form = (fields: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect((await t.routes.request('/api/auth/device/code', form({ client_id: 'cordis-host', hostname: 'x'.repeat(254) }))).status).toBe(200);
    expect(JSON.parse(t.verifications.rows.get(`device-request:${USER_CODE}`)!.value)).toMatchObject({ hostname: null, ip: null, location: null });
    const bound = await t.routes.request('/api/auth/device/code', post({ client_id: 'cordis-host', user_id: 'acct_aaaaaaaaaaaaaaaaaaaaaa' }));
    expect(bound.status).toBe(400);
    expect(await bound.json()).toEqual({ error: 'invalid_request', reason: 'user_id' });
    // Better Auth reads the media type in any case, so the wrapper does too.
    for (const type of ['Application/X-WWW-Form-Urlencoded', 'APPLICATION/X-WWW-FORM-URLENCODED; charset=utf-8']) {
      const r = await t.routes.request('/api/auth/device/code', { ...form({ client_id: 'cordis-host', user_id: 'acct_aaaaaaaaaaaaaaaaaaaaaa' }), headers: { 'content-type': type } });
      expect(r.status, type).toBe(400);
      expect(await r.json(), type).toEqual({ error: 'invalid_request', reason: 'user_id' });
    }
    expect(t.seen).toEqual(['POST /api/auth/device/code']);
    expect(hostnameOf(' build-box ')).toBe('build-box');
    for (const bad of ['', '   ', 'a\nb', 'ä', 'x'.repeat(254), 42, null]) expect(hostnameOf(bad), String(bad)).toBeNull();
  });

  it('rate limits per client address: device-code requests, user-code lookups and sign-in starts, each counted alone', async () => {
    const t = authSetup({ limit: 2 });
    const ip = { 'x-test-ip': '198.51.100.9' };
    const tries = async (path: string, init: () => RequestInit) => {
      const out: number[] = [];
      for (let i = 0; i < 3; i++) out.push((await t.routes.request(path, init())).status);
      return out;
    };
    expect(await tries('/api/auth/device/code', () => post({ client_id: 'cordis-host' }, ip))).toEqual([200, 200, 429]);
    expect(await tries(`/api/auth/device?user_code=${USER_CODE}`, () => ({ headers: ip }))).toEqual([200, 200, 429]);
    expect(await tries('/api/auth/device/approve', () => post({ userCode: USER_CODE }, { ...ip, 'x-test-city': 'x' }))).toEqual([429, 429, 429]); // same count as lookups
    expect(await tries('/api/auth/sign-in/social', () => post({ provider: 'github' }, ip))).toEqual([200, 200, 429]);
    const refused = await t.routes.request('/api/auth/sign-in/oauth2', post({ providerId: 'github' }, ip));
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await refused.json()).toEqual({ error: 'too_many_requests' });
    // Another address is counted on its own; the window ends after the period.
    expect((await t.routes.request('/api/auth/device/code', post({ client_id: 'cordis-host' }, { 'x-test-ip': '198.51.100.10' }))).status).toBe(200);
    t.tick(60_000);
    expect((await t.routes.request('/api/auth/device/code', post({ client_id: 'cordis-host' }, ip))).status).toBe(200);
    // Not limited: the device's token polls (the poll limiter's), callbacks.
    expect((await tries('/api/auth/device/token', () => post({ device_code: 'dc' }, ip)))).toEqual([200, 200, 200]);
  });

  it('an IPv6 client is counted by its /64, so it cannot step around the limit by changing address', async () => {
    const t = authSetup({ limit: 2 });
    const from = (addr: string) => post({ client_id: 'cordis-host' }, { 'x-test-ip': addr });
    const statuses: number[] = [];
    for (const addr of ['2001:db8:1:2::1', '2001:DB8:1:2:ffff:ffff:ffff:fffe', '2001:0db8:0001:0002:0:0:0:3']) {
      statuses.push((await t.routes.request('/api/auth/device/code', from(addr))).status);
    }
    expect(statuses).toEqual([200, 200, 429]);
    expect((await t.routes.request('/api/auth/device/code', from('2001:db8:1:3::1'))).status).toBe(200);
    expect(rateLimitAddress('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(rateLimitAddress('::1')).toBe('0:0:0:0::/64');
    expect(rateLimitAddress('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
    expect(rateLimitAddress('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(rateLimitAddress('198.51.100.7')).toBe('198.51.100.7');
    expect(rateLimitAddress(null)).toBe('unknown');
    // Not an address: counted as given, never thrown on.
    for (const odd of ['1::2::3', 'zz::1', '1:2:3:4:5:6:7:8:9', 'unknown']) expect(rateLimitAddress(odd), odd).toBe(odd);
  });

  it('a body larger than any of these routes reads is refused, before it is read or passed on', async () => {
    const t = authSetup();
    const a = await signedIn(t);
    const big = JSON.stringify({ client_id: 'cordis-host', hostname: 'x'.repeat(AUTH_BODY_MAX_BYTES) });
    const tooLarge = { error: 'payload_too_large', limit: 'bytes', max: AUTH_BODY_MAX_BYTES };
    // The length the client declares is enough: nothing of the body is read.
    const declared = (init: RequestInit = {}) => ({ ...init, method: 'POST', body: big, headers: { ...(init.headers as object), 'content-type': 'application/json', 'content-length': String(big.length) } });
    for (const [path, init] of [
      ['/api/auth/device/code', declared()],
      ['/api/auth/device/token', declared()],
      ['/api/auth/sign-in/social', declared()],
      ['/api/auth/sign-out', declared()],
      ['/api/auth/device/approve', declared(t.browser(a.web))],
      ['/api/auth/unlink-account', declared(t.browser(a.web))],
    ] as const) {
      const r = await t.routes.request(path, init);
      expect(r.status, path).toBe(413);
      expect(await r.json(), path).toEqual(tooLarge);
      expect(r.headers.get('cache-control'), path).toBe('no-store');
    }
    // No length declared: the body is counted as it is read, and the read stops at the limit.
    const streamed = await t.routes.request('/api/auth/device/code', { method: 'POST', body: big, headers: { 'content-type': 'application/json' } });
    expect([streamed.status, await streamed.json()]).toEqual([413, tooLarge]);
    expect(t.seen).toEqual([]);
    expect([...t.verifications.rows.keys()]).toEqual([]);
    // A body of the size these routes do read goes through.
    expect((await t.routes.request('/api/auth/device/code', post({ client_id: 'cordis-host', hostname: 'h'.repeat(253) }))).status).toBe(200);
    expect(t.seen).toEqual(['POST /api/auth/device/code']);
  });

  it('linking another sign-in needs a browser sign-in within the last 10 minutes', async () => {
    const t = authSetup();
    const a = await signedIn(t);
    const stale = t.sessions.issue(a.account.id, 'browser', 601);
    for (const path of ['/api/auth/link-social', '/api/auth/oauth2/link']) {
      const r = await t.routes.request(path, t.browser(stale, post({ provider: 'github' })));
      expect(r.status, path).toBe(403);
      expect(await r.json()).toEqual({ error: 'session_not_fresh', maxAge: 600 });
    }
    expect(t.seen).toEqual([]);
    expect((await t.routes.request('/api/auth/link-social', t.browser(a.web, post({ provider: 'github' })))).status).toBe(200);
    expect(t.seen).toEqual(['POST /api/auth/link-social']);
  });

  it('auth responses carry HSTS and nosniff and are never cached; unlink-account is answered by the /v1 app', async () => {
    const t = authSetup();
    const a = await signedIn(t);
    await t.routes.request('/api/auth/device/code', post({ client_id: 'cordis-host', hostname: 'build-box' }));
    t.seen.length = 0;
    const answers = {
      forwarded: await t.routes.request('/api/auth/ok'),
      'server credential refused': await t.routes.request('/api/auth/link-social', t.bearer(a.dev, post({}))),
      'lookup with the asking machine': await t.routes.request(`/api/auth/device?user_code=${USER_CODE}`, t.browser(a.web)),
      'domain error': await t.routes.request('/api/auth/device/approve', t.browser(a.web, post({}))),
      'sign-in start': await t.routes.request('/api/auth/sign-in/social', post({ provider: 'github' })),
    };
    for (const [what, r] of Object.entries(answers)) {
      expect(r.headers.get('strict-transport-security'), what).toBe('max-age=31536000; includeSubDomains');
      expect(r.headers.get('x-content-type-options'), what).toBe('nosniff');
      expect(r.headers.get('cache-control'), what).toBe('no-store');
    }
    expect(t.seen).toEqual(['GET /api/auth/ok', 'GET /api/auth/device', 'POST /api/auth/sign-in/social']);
    t.seen.length = 0;
    const [google] = await t.domain.listLinks(a.account.id);
    const last = await t.routes.request('/api/auth/unlink-account', t.browser(a.web, post({ accountId: google.id })));
    expect([last.status, await last.json()]).toEqual([409, { error: 'last_link' }]);
    expect(t.seen).toEqual([]);
  });
});

describe('agencies, skills and keys over HTTP', () => {
  it('a server creates an agency, pushes, reads, meets a 412, deletes; ETags answer 304', async () => {
    const t = setup();
    const a = await signedIn(t);
    const put = (path: string, body: unknown, headers: Record<string, string> = {}) => t.app.request(path, t.bearer(a.dev, { method: 'PUT', ...t.json(body, headers) }));
    expect((await put('/v1/agencies/master/skills/notes', skillBody('master', 'notes'))).status).toBe(404);
    const created = await put('/v1/agencies/master', { schema: 1, agency: 'master' });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ agency: 'master', revision: 1 });
    expect((await put('/v1/agencies/master', { schema: 1, agency: 'master' })).status).toBe(200);
    // A browser reads, never writes.
    expect((await t.app.request('/v1/agencies/master', t.browser(a.web, { method: 'PUT', ...t.json({ schema: 1, agency: 'master' }) }))).status).toBe(403);
    const pushed = await put('/v1/agencies/master/skills/notes', skillBody('master', 'notes', { 'SKILL.md': '# notes\n' }));
    expect(pushed.status).toBe(200);
    const skill = Skill.parse(await pushed.json());
    expect(pushed.headers.get('etag')).toBe(`"${skill.revision}"`);
    expect(skill.files[0]).not.toHaveProperty('content');
    const got = await t.app.request('/v1/agencies/master/skills/notes', t.browser(a.web));
    expect(Skill.parse(await got.json()).files[0].content).toBe('# notes\n');
    const list = await t.app.request('/v1/agencies', t.bearer(a.dev));
    const etag = list.headers.get('etag')!;
    expect(etag).toBe(`"${skill.revision}.0"`);
    expect(AgencyList.parse(await list.json())).toEqual({ schema: 1, revision: skill.revision, keysRevision: 0, agencies: [{ agency: 'master', revision: skill.revision, skills: 1, keys: [] }] });
    const again = await t.app.request('/v1/agencies', t.bearer(a.dev, { headers: { 'if-none-match': etag } }));
    expect(again.status).toBe(304);
    // If-None-Match compares weakly and takes a list or `*`; a list naming none of the tags gets the body.
    for (const header of [`W/${etag}`, `"x", ${etag}`, `"x",W/${etag}`, '*']) {
      const r = await t.app.request('/v1/agencies', t.bearer(a.dev, { headers: { 'if-none-match': header } }));
      expect([r.status, r.headers.get('etag')], header).toEqual([304, etag]);
    }
    const other = await t.app.request('/v1/agencies', t.bearer(a.dev, { headers: { 'if-none-match': '"x", W/"y"' } }));
    expect(other.status).toBe(200);
    const skills = await t.app.request('/v1/agencies/master/skills?content=1', t.bearer(a.dev));
    expect(skills.headers.get('etag')).toBe(`"${skill.revision}+content"`);
    expect(SkillList.parse(await skills.json()).skills[0].files[0].content).toBe('# notes\n');
    // If-Match over an old revision: 412 with the current copy; without If-Match the last write wins.
    const stale = await put('/v1/agencies/master/skills/notes', skillBody('master', 'notes', { 'SKILL.md': 'late' }), { 'if-match': '"0"' });
    expect(stale.status).toBe(412);
    expect(await stale.json()).toMatchObject({ error: 'precondition_failed', current: { revision: skill.revision, files: [{ content: '# notes\n' }] } });
    expect((await put('/v1/agencies/master/skills/notes', skillBody('master', 'notes', { 'SKILL.md': 'late' }))).status).toBe(200);
    expect((await put('/v1/agencies/master/skills/notes', skillBody('other', 'notes'))).status).toBe(422);
    expect(await (await put('/v1/agencies/master/skills/synced', skillBody('master', 'synced'))).json()).toEqual({ error: 'invalid_skill', check: 'name' });
    const del = await t.app.request('/v1/agencies/master/skills/notes', t.bearer(a.dev, { method: 'DELETE' }));
    expect(del.status).toBe(200);
    expect(Skill.parse(await del.json())).toMatchObject({ deleted: true, files: [] });
    // Another account sees nothing of it.
    const b = await signedIn(t, BRAM_GITHUB);
    expect(await (await t.app.request('/v1/agencies', t.bearer(b.dev))).json()).toEqual({ schema: 1, revision: 0, keysRevision: 0, agencies: [] });
    expect((await t.app.request('/v1/agencies/master/skills/notes', t.bearer(b.dev))).status).toBe(404);
  });

  it('keys: the vault over If-Match, ciphertext records, assignments; server credential only; bodies over the limit refused', async () => {
    const t = setup();
    const a = await signedIn(t);
    const put = (path: string, body: unknown, headers: Record<string, string> = {}) => t.app.request(path, t.bearer(a.dev, { method: 'PUT', ...t.json(body, headers) }));
    expect((await t.app.request('/v1/keys', t.browser(a.web))).status).toBe(403);
    expect(await (await put('/v1/keys/vault', vaultBody(), { 'if-match': '"0"' })).json()).toEqual({ revision: 1 });
    const second = await put('/v1/keys/vault', vaultBody(), { 'if-match': '"0"' });
    expect(second.status).toBe(412);
    expect(await second.json()).toMatchObject({ error: 'precondition_failed', current: { revision: 1 } });
    expect(await (await put('/v1/keys/OPENAI_API_KEY', keyBody('OPENAI_API_KEY'))).json()).toEqual({ revision: 2 });
    const keys = await t.app.request('/v1/keys', t.bearer(a.dev));
    expect(keys.headers.get('etag')).toBe('"2"');
    expect(KeyList.parse(await keys.json()).keys).toHaveLength(1);
    expect((await t.app.request('/v1/keys', t.bearer(a.dev, { headers: { 'if-none-match': '"2"' } }))).status).toBe(304);
    await put('/v1/agencies/master', { schema: 1, agency: 'master' });
    expect((await put('/v1/agencies/master/keys', { schema: 1, agency: 'master', keys: ['NOPE'] })).status).toBe(422);
    expect((await put('/v1/agencies/master/keys', { schema: 1, agency: 'master', keys: ['OPENAI_API_KEY'] })).status).toBe(200);
    expect(await (await t.app.request('/v1/keys/OPENAI_API_KEY', t.bearer(a.dev, { method: 'DELETE' }))).json()).toEqual({ revision: 3 });
    const agencies = (await (await t.app.request('/v1/agencies', t.bearer(a.dev))).json()) as { agencies: Array<{ keys: string[] }> };
    expect(agencies.agencies[0].keys).toEqual([]);
    expect((await put('/v1/keys/BIG', { ...keyBody('BIG'), ct: 'A'.repeat(70 * 1024) })).status).toBe(413);
  });

  it('noneMatch: weak comparison over a list of tags, `*` matches, a comma inside a tag does not split it', () => {
    expect(noneMatch('"3"', '"3"')).toBe(true);
    expect(noneMatch('W/"3"', '"3"')).toBe(true);
    expect(noneMatch('"3"', 'W/"3"')).toBe(true);
    expect(noneMatch(' "1" , W/"2",  "3" ', '"3"')).toBe(true);
    expect(noneMatch('*', '"3"')).toBe(true);
    expect(noneMatch('"1", "2"', '"3"')).toBe(false);
    expect(noneMatch('"3,4"', '"3"')).toBe(false);
    expect(noneMatch('"3,4"', '"3,4"')).toBe(true);
    expect(noneMatch('3', '"3"')).toBe(false);
    expect(noneMatch('"*"', '"3"')).toBe(false);
    expect(noneMatch('', '"3"')).toBe(false);
    expect(noneMatch(undefined, '"3"')).toBe(false);
  });

  it('the heartbeat answers the device and writes no last-seen time', async () => {
    const t = setup();
    const a = await signedIn(t);
    const before = await t.store.getDevice(a.device.id);
    await new Promise((r) => setTimeout(r, 5));
    const hb = await t.app.request(`/v1/devices/${a.device.id}/heartbeat`, t.bearer(a.dev, { method: 'POST' }));
    expect(hb.status).toBe(200);
    expect(await t.store.getDevice(a.device.id)).toEqual(before);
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
