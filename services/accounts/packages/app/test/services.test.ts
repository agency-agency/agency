// Service feature routes: sessions list/revoke with user agent, per-service tokens, key slots, and a real
// deletion webhook delivered over HTTP to a receiver on 127.0.0.1:0 that verifies the Bearer token
// against the service's JWKS (also fetched over HTTP).
import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { Session } from '@cordis-accounts/contracts';
import { AccountDomain, MemoryBlobStore, MemoryStore, ServiceFeatures, opaqueId, type ServiceConfig } from '@cordis-accounts/domain';
import { ADA_GOOGLE, BRAM_GITHUB, LINUX_REPORT } from '@cordis-accounts/domain/conformance';
import { createApp, type ResolvedSession, type SessionResolver } from '../src/index.ts';

const ORIGIN = 'http://127.0.0.1:4800';

class FakeSessions implements SessionResolver {
  tokens = new Map<string, Omit<ResolvedSession, 'via'>>();
  issue(accountId: string, kind: 'browser' | 'device', userAgent?: string): { token: string; sessionId: string } {
    const token = opaqueId('tok');
    const sessionId = opaqueId('sess');
    this.tokens.set(token, { sessionId, accountId, kind, createdAt: new Date().toISOString(), expiresAt: '2099-01-01T00:00:00.000Z', ...(userAgent ? { userAgent } : {}) });
    return { token, sessionId };
  }
  async resolve(req: Request): Promise<ResolvedSession | null> {
    const bearer = req.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    const cookie = req.headers.get('cookie')?.match(/(?:^|;\s*)ca\.session_token=([^;]+)/)?.[1];
    const s = this.tokens.get(bearer ?? cookie ?? '');
    return s ? { ...s, via: bearer ? 'bearer' : 'cookie' } : null;
  }
}

const servers: ServerType[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
});

async function listen(fetch: (r: Request) => Response | Promise<Response>): Promise<string> {
  const server = serve({ fetch, port: 0, hostname: '127.0.0.1' });
  servers.push(server);
  await new Promise<void>((r) => (server.listening ? r() : server.once('listening', () => r())));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  return `http://127.0.0.1:${addr.port}`;
}

async function setup(services: ServiceConfig[] = [{ name: 'sync' }, { name: 'premium' }]) {
  const store = new MemoryStore();
  const domain = new AccountDomain({ store, blobs: new MemoryBlobStore() });
  const svc = await ServiceFeatures.create({ domain, services, issuer: ORIGIN });
  const sessions = new FakeSessions();
  const app = createApp({ domain, sessions, trustedOrigins: [ORIGIN], services: svc });
  const browser = (token: string, init: RequestInit = {}) => ({ ...init, headers: { cookie: `ca.session_token=${token}`, origin: ORIGIN, 'content-type': 'application/json', ...(init.headers as object) } });
  const bearer = (token: string, init: RequestInit = {}) => ({ ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers as object) } });
  return { store, domain, svc, sessions, app, browser, bearer };
}

describe('service feature routes', () => {
  it('sessions: list carries user agent; DELETE /v1/sessions/:id revokes own, 404 foreign, csrf enforced', async () => {
    const t = await setup();
    const { account: A } = await t.domain.signIn(ADA_GOOGLE);
    const { account: B } = await t.domain.signIn(BRAM_GITHUB);
    const a1 = t.sessions.issue(A.id, 'browser', 'Mozilla/5.0 Test/1');
    const a2 = t.sessions.issue(A.id, 'browser', 'Mozilla/5.0 Test/2');
    const b1 = t.sessions.issue(B.id, 'browser');
    for (const s of [a2, b1]) expect((await t.app.request('/v1/me', t.browser(s.token))).status).toBe(200);
    const list = await t.app.request('/v1/sessions', t.browser(a1.token));
    const rows = Session.array().parse(await list.json());
    expect(rows.map((r) => [r.userAgent, r.current]).sort()).toEqual([['Mozilla/5.0 Test/1', true], ['Mozilla/5.0 Test/2', false]]);
    expect((await t.app.request(`/v1/sessions/${b1.sessionId}`, t.browser(a1.token, { method: 'DELETE' }))).status).toBe(404);
    const noOrigin = await t.app.request(`/v1/sessions/${a2.sessionId}`, { method: 'DELETE', headers: { cookie: `ca.session_token=${a1.token}` } });
    expect(noOrigin.status).toBe(403);
    const del = await t.app.request(`/v1/sessions/${a2.sessionId}`, t.browser(a1.token, { method: 'DELETE' }));
    expect(await del.json()).toEqual({ revoked: a2.sessionId });
    const after = await t.app.request('/v1/me', t.browser(a2.token));
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual({ error: 'session_revoked' });
    expect((await t.app.request('/v1/me', t.browser(b1.token))).status).toBe(200);
  });

  it('revoke-others keeps the current session and devices unless asked', async () => {
    const t = await setup();
    const { account } = await t.domain.signIn(ADA_GOOGLE);
    const cur = t.sessions.issue(account.id, 'browser');
    const other = t.sessions.issue(account.id, 'browser');
    const dev = t.sessions.issue(account.id, 'device');
    expect((await t.app.request('/v1/me', t.browser(other.token))).status).toBe(200);
    expect((await t.app.request('/v1/devices/register', t.bearer(dev.token, { method: 'POST', body: JSON.stringify(LINUX_REPORT) }))).status).toBe(201);
    const r1 = await t.app.request('/v1/sessions/revoke-others', t.browser(cur.token, { method: 'POST', body: '{}' }));
    expect(await r1.json()).toEqual({ revoked: [other.sessionId] });
    expect((await t.app.request('/v1/me', t.bearer(dev.token))).status).toBe(200);
    const r2 = await t.app.request('/v1/sessions/revoke-others', t.browser(cur.token, { method: 'POST', body: '{"includeDevices":true}' }));
    expect(await r2.json()).toEqual({ revoked: [dev.sessionId] });
    expect(await (await t.app.request('/v1/me', t.bearer(dev.token))).json()).toEqual({ error: 'device_revoked' });
    expect((await t.app.request('/v1/me', t.browser(cur.token))).status).toBe(200);
  });

  it('service tokens: issue to a session, verify by audience, refuse wrong audience and unknown service', async () => {
    const t = await setup();
    const { account } = await t.domain.signIn(ADA_GOOGLE);
    const s = t.sessions.issue(account.id, 'browser');
    expect(await (await t.app.request('/v1/services')).json()).toEqual([
      { name: 'sync', deletionWebhook: false },
      { name: 'premium', deletionWebhook: false },
    ]);
    expect((await t.app.request('/v1/service-tokens', { method: 'POST', body: '{"service":"sync"}' })).status).toBe(401);
    expect((await t.app.request('/v1/service-tokens', t.browser(s.token, { method: 'POST', body: '{"service":"nope"}' }))).status).toBe(404);
    const issued = await t.app.request('/v1/service-tokens', t.browser(s.token, { method: 'POST', body: '{"service":"sync"}' }));
    expect(issued.status).toBe(201);
    const { token } = (await issued.json()) as { token: string };
    const ok = await t.app.request('/v1/service-tokens/verify', { method: 'POST', body: JSON.stringify({ service: 'sync', token }) });
    expect(await ok.json()).toMatchObject({ accountId: account.id, sessionId: s.sessionId, service: 'sync' });
    const wrong = await t.app.request('/v1/service-tokens/verify', { method: 'POST', body: JSON.stringify({ service: 'premium', token }) });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: 'invalid_token', reason: 'claim' });
    await t.app.request(`/v1/sessions/${s.sessionId}`, t.browser(s.token, { method: 'DELETE' }));
    const dead = await t.app.request('/v1/service-tokens/verify', { method: 'POST', body: JSON.stringify({ service: 'sync', token }) });
    expect(await dead.json()).toEqual({ error: 'invalid_token', reason: 'session' });
  });

  it('key slots over HTTP: two per service, serial bumps, third is 409, scoped to the owner', async () => {
    const t = await setup();
    const { account: A } = await t.domain.signIn(ADA_GOOGLE);
    const { account: B } = await t.domain.signIn(BRAM_GITHUB);
    const a = t.sessions.issue(A.id, 'browser');
    const b = t.sessions.issue(B.id, 'browser');
    const put = (tok: string, name: string, m: string) =>
      t.app.request(`/v1/keys/sync/${name}`, t.browser(tok, { method: 'PUT', body: JSON.stringify({ keyMaterial: btoa(m.repeat(20)) }) }));
    expect(await (await put(a.token, 'primary', 'a')).json()).toMatchObject({ serialNumber: 1, service: 'sync', keyName: 'primary' });
    expect(await (await put(a.token, 'primary', 'b')).json()).toMatchObject({ serialNumber: 2 });
    expect((await put(a.token, 'next', 'c')).status).toBe(200);
    const third = await put(a.token, 'third', 'd');
    expect(third.status).toBe(409);
    expect(await third.json()).toEqual({ error: 'key_slots_full', max: 2 });
    expect((await t.app.request('/v1/keys/sync/primary', t.browser(b.token))).status).toBe(404);
    expect(await (await t.app.request('/v1/keys', t.browser(b.token))).json()).toEqual([]);
    const mine = (await (await t.app.request('/v1/keys/sync', t.browser(a.token))).json()) as Array<Record<string, unknown>>;
    expect(mine.map((k) => k.keyName)).toEqual(['next', 'primary']);
    expect(mine.every((k) => !('accountId' in k))).toBe(true);
    expect((await t.app.request('/v1/keys/sync/next', t.browser(a.token, { method: 'DELETE' }))).status).toBe(200);
    expect((await t.app.request('/v1/keys/nope', t.browser(a.token))).status).toBe(404);
    expect((await (await t.app.request('/v1/me', t.browser(a.token))).json() as { e2eKeySlot: unknown }).e2eKeySlot).toBeNull();
  });

  it('account deletion calls each service webhook over real HTTP; the receiver verifies aud via JWKS', async () => {
    const received: Array<{ service: string; body: Record<string, string>; aud: unknown; sub: unknown; webhookId: string | null }> = [];
    let serviceBase = '';
    let failPremiumOnce = true;
    const receiver = new Hono();
    receiver.post('/hooks/:service', async (c) => {
      const service = c.req.param('service');
      if (service === 'premium' && failPremiumOnce) {
        failPremiumOnce = false;
        return c.text('try later', 503);
      }
      const jwks = createRemoteJWKSet(new URL(`${serviceBase}/v1/services/jwks.json`));
      const token = c.req.header('authorization')?.replace(/^Bearer /, '') ?? '';
      const { payload } = await jwtVerify(token, jwks, { audience: service, issuer: ORIGIN });
      received.push({ service, body: await c.req.json(), aud: payload.aud, sub: payload.sub, webhookId: c.req.header('webhook-id') ?? null });
      return c.body(null, 204);
    });
    const hookBase = await listen(receiver.fetch);
    const t = await setup([
      { name: 'sync', deletionWebhookUrl: `${hookBase}/hooks/sync` },
      { name: 'premium', deletionWebhookUrl: `${hookBase}/hooks/premium` },
      { name: 'email-aliases' },
    ]);
    serviceBase = await listen(t.app.fetch);
    const { account } = await t.domain.signIn(ADA_GOOGLE);
    const s = t.sessions.issue(account.id, 'browser');
    const del = await fetch(`${serviceBase}/v1/me`, { method: 'DELETE', headers: { cookie: `ca.session_token=${s.token}`, origin: ORIGIN } });
    expect(del.status).toBe(200);
    expect(received.map((r) => r.service)).toEqual(['sync']);
    let log = await t.svc.listDeliveries({ accountId: account.id });
    expect(log.map((d) => [d.service, d.state])).toEqual([['sync', 'delivered'], ['premium', 'pending']]);
    // the host's scheduler runs the retry once it is due (zero-delay here by moving the record's clock)
    const premium = log[1];
    await t.store.putDelivery({ ...premium, nextAttemptAt: new Date(0).toISOString() });
    expect(await t.svc.deliverDue()).toEqual({ attempted: 1, delivered: 1, failed: 0 });
    expect(received.map((r) => [r.service, r.aud, r.sub, r.body.type, r.body.accountId])).toEqual([
      ['sync', 'sync', account.id, 'account.deleted', account.id],
      ['premium', 'premium', account.id, 'account.deleted', account.id],
    ]);
    log = await t.svc.listDeliveries({ accountId: account.id });
    expect(log.map((d) => [d.service, d.state, d.attempts.map((a) => a.status)])).toEqual([
      ['sync', 'delivered', [204]],
      ['premium', 'delivered', [503, 204]],
    ]);
    expect(received[1].webhookId).toBe(premium.id);
  });
});
