// Conformance suite for the brave/accounts-style service features: session version + user
// agent with list/revoke, per-service tokens, per-service deletion webhooks, per-service key slots.
// Variants call  runServiceConformance('pglite', async () => ({ store, blobs }))  with a store that
// implements AccountStore & ServiceStore. Fetch is faked; no request leaves this test run.
import { describe, expect, it } from 'vitest';
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { AccountDomain, type Principal } from './domain.ts';
import { ADA_GITHUB, ADA_GOOGLE, BRAM_GITHUB, LINUX_REPORT, expectCode, principal } from './conformance.ts';
import { opaqueId } from './ids.ts';
import { ServiceFeatures, generateServiceTokenKeys, type ServiceConfig, type WebhookOptions } from './services.ts';
import type { BlobStore, FullStore } from './store.ts';

export interface ServiceStoreUnderTest {
  store: FullStore;
  blobs: BlobStore;
  close?: () => Promise<void>;
}

const ISSUER = 'http://127.0.0.1:4800';
export const TEST_SERVICES: ServiceConfig[] = [
  { name: 'sync', deletionWebhookUrl: 'http://127.0.0.1:9/hooks/sync' },
  { name: 'premium', deletionWebhookUrl: 'http://127.0.0.1:9/hooks/premium' },
  { name: 'email-aliases' }, // no webhook
];

type Responder = (req: Request) => Promise<Response> | Response;

/** Records every request and answers with the current responder. */
export class FakeFetch {
  calls: Request[] = [];
  responder: Responder = () => new Response(null, { status: 204 });
  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    this.calls.push(req.clone());
    return this.responder(req);
  };
}

export class TestClock {
  t: number;
  constructor(iso = '2026-11-04T23:00:00.000Z') {
    this.t = Date.parse(iso);
  }
  readonly now = (): Date => new Date(this.t);
  advance(ms: number): void {
    this.t += ms;
  }
}

export function runServiceConformance(name: string, make: () => Promise<ServiceStoreUnderTest>): void {
  async function setup(opts: { minSessionVersion?: number; sessionVersion?: number; webhooks?: WebhookOptions; services?: ServiceConfig[] } = {}) {
    const sut = await make();
    const clock = new TestClock();
    const revoked: string[] = [];
    const domain = new AccountDomain({
      store: sut.store,
      blobs: sut.blobs,
      clock: clock.now,
      sessionRevoker: { revoke: async (id) => void revoked.push(id) },
      ...(opts.minSessionVersion !== undefined ? { minSessionVersion: opts.minSessionVersion } : {}),
      ...(opts.sessionVersion !== undefined ? { sessionVersion: opts.sessionVersion } : {}),
    });
    const net = new FakeFetch();
    const svc = await ServiceFeatures.create({
      domain,
      services: opts.services ?? TEST_SERVICES,
      issuer: ISSUER,
      fetch: net.fetch,
      webhooks: { baseDelayMs: 1000, maxAttempts: 4, timeoutMs: 2000, ...opts.webhooks },
    });
    const p = (accountId: string, kind: Principal['kind'], extra: Partial<Principal> = {}): Principal => ({
      ...principal(accountId, kind),
      createdAt: clock.now().toISOString(),
      ...extra,
    });
    return { ...sut, domain, svc, net, clock, revoked, p };
  }

  describe(`service features conformance: ${name}`, () => {
    describe('durable signing keys', () => {
      it('concurrent initialization chooses one durable signing key', async () => {
        const { store, blobs, close } = await make();
        const features = await Promise.all(Array.from({ length: 4 }, async () => ServiceFeatures.create({
          domain: new AccountDomain({ store, blobs }), services: TEST_SERVICES, issuer: ISSUER, attachSink: false,
        })));
        expect(await store.listSigningKeys()).toHaveLength(1);
        expect(new Set(features.map((feature) => feature.jwks().keys[0].kid)).size).toBe(1);
        await close?.();
      });

      it('restart and rotation preserve old tokens; existing instances adopt the new active key', async () => {
        const { domain, svc, store, blobs, p, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const session = p(account.id, 'browser');
        const first = await svc.issueServiceToken(session, 'sync');
        const firstKid = decodeProtectedHeader(first.token).kid;
        const sibling = await ServiceFeatures.create({
          domain: new AccountDomain({ store, blobs, clock: domain.now.bind(domain) }),
          services: TEST_SERVICES, issuer: ISSUER, attachSink: false,
        });
        expect(sibling.jwks().keys[0].kid).toBe(firstKid);
        await expect(sibling.verifyServiceToken(first.token, 'sync')).resolves.toMatchObject({ accountId: account.id });
        const { kid } = await svc.rotateSigningKeys();
        expect(kid).not.toBe(firstKid);
        const second = await sibling.issueServiceToken(session, 'sync');
        expect(decodeProtectedHeader(second.token).kid).toBe(kid);
        await expect(sibling.verifyServiceToken(first.token, 'sync')).resolves.toMatchObject({ accountId: account.id });
        await expect(svc.verifyServiceToken(second.token, 'sync')).resolves.toMatchObject({ accountId: account.id });
        await sibling.refreshSigningKeys();
        expect(sibling.jwks().keys.map((key) => key.kid).sort()).toEqual([firstKid, kid].sort());
        expect(sibling.jwks().keys.every((key) => !('d' in key))).toBe(true);
        const active = (await store.getActiveSigningKey())!;
        expect(await store.rotateSigningKey({ ...active, kid: 'key_stale_rotation' }, String(firstKid))).toBe(false);
        expect(await store.listSigningKeys()).toHaveLength(2);
        await close?.();
      });
    });

    describe('sessions: version, user agent, list, revoke', () => {
      it('records version and user agent; lists live sessions oldest first with current flagged', async () => {
        const { domain, store, clock, p, close } = await setup({ sessionVersion: 3, minSessionVersion: 2 });
        const { account } = await domain.signIn(ADA_GOOGLE);
        const a = p(account.id, 'browser', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Test/1.0' });
        await domain.observeSession(a);
        clock.advance(1000);
        const b = p(account.id, 'device', { userAgent: 'dsh/0.2.2-alpha.3 (linux)', version: 2 });
        await domain.observeSession(b);
        expect((await store.getSession(a.sessionId))?.version).toBe(3);
        expect((await store.getSession(b.sessionId))?.version).toBe(2);
        const list = await domain.listSessions(account.id, b.sessionId);
        expect(list.map((s) => [s.id, s.userAgent, s.current])).toEqual([
          [a.sessionId, 'Mozilla/5.0 (X11; Linux x86_64) Test/1.0', false],
          [b.sessionId, 'dsh/0.2.2-alpha.3 (linux)', true],
        ]);
        expect(list.every((s) => !('version' in s))).toBe(true); // version stays internal, as upstream
        await close?.();
      });

      it('sessions below minSessionVersion are refused and hidden', async () => {
        const { domain, p, close } = await setup({ sessionVersion: 2, minSessionVersion: 2 });
        const { account } = await domain.signIn(ADA_GOOGLE);
        const old = p(account.id, 'browser', { version: 1 });
        await expectCode(domain.observeSession(old), 'session_outdated');
        const cur = p(account.id, 'browser');
        await domain.observeSession(cur);
        expect((await domain.listSessions(account.id)).map((s) => s.id)).toEqual([cur.sessionId]);
        await close?.();
      });

      it('revokeSession: own works and is refused afterwards; foreign and unknown are not_found', async () => {
        const { domain, revoked, p, close } = await setup();
        const { account: A } = await domain.signIn(ADA_GOOGLE);
        const { account: B } = await domain.signIn(BRAM_GITHUB);
        const a1 = p(A.id, 'browser');
        const a2 = p(A.id, 'browser');
        const b1 = p(B.id, 'browser');
        for (const x of [a1, a2, b1]) await domain.observeSession(x);
        await expectCode(domain.revokeSession(B.id, a1.sessionId), 'not_found');
        await expectCode(domain.revokeSession(A.id, opaqueId('sess')), 'not_found');
        expect(await domain.revokeSession(A.id, a1.sessionId)).toEqual({ revoked: a1.sessionId });
        expect(revoked).toEqual([a1.sessionId]);
        await expectCode(domain.observeSession(a1), 'session_revoked');
        await expectCode(domain.revokeSession(A.id, a1.sessionId), 'not_found');
        expect((await domain.listSessions(A.id)).map((s) => s.id)).toEqual([a2.sessionId]);
        expect((await domain.listSessions(B.id)).map((s) => s.id)).toEqual([b1.sessionId]);
        await close?.();
      });

      it("revoking a device's session revokes the device; revokeOtherSessions keeps current and devices", async () => {
        const { domain, p, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const dp = p(account.id, 'device');
        const dev = await domain.registerDevice(dp, LINUX_REPORT);
        const web1 = p(account.id, 'browser');
        const web2 = p(account.id, 'browser');
        const web3 = p(account.id, 'browser');
        for (const x of [web1, web2, web3]) await domain.observeSession(x);
        expect(await domain.revokeOtherSessions(account.id, web1.sessionId)).toEqual({ revoked: expect.arrayContaining([web2.sessionId, web3.sessionId]) });
        expect((await domain.listSessions(account.id)).map((s) => s.id).sort()).toEqual([web1.sessionId, dp.sessionId].sort());
        expect(await domain.revokeSession(account.id, dp.sessionId)).toEqual({ revoked: dp.sessionId, deviceId: dev.id });
        expect((await domain.listDevices(account.id))[0].revokedAt).toBeTruthy();
        await expectCode(domain.observeSession(dp), 'device_revoked');
        await close?.();
      });
    });

    describe('per-service tokens (JWT aud = service)', () => {
      it('issues to a live session for a registered service and verifies by audience', async () => {
        const { domain, svc, p, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const s = p(account.id, 'browser');
        const t = await svc.issueServiceToken(s, 'sync');
        expect(t.service).toBe('sync');
        const claims = decodeJwt(t.token);
        expect(claims).toMatchObject({ aud: 'sync', sub: account.id, sid: s.sessionId, iss: ISSUER, use: 'service' });
        expect((claims.exp as number) - (claims.iat as number)).toBe(300);
        expect(decodeProtectedHeader(t.token)).toMatchObject({ alg: 'ES256', typ: 'service+jwt' });
        expect(JSON.stringify(claims)).not.toContain('@'); // no email in any claim
        expect(await svc.verifyServiceToken(t.token, 'sync')).toEqual({ accountId: account.id, sessionId: s.sessionId, service: 'sync', expiresAt: t.expiresAt });
        // a service verifies offline against the published JWKS with its own name as audience
        const { payload } = await jwtVerify(t.token, createLocalJWKSet(svc.jwks()), { audience: 'sync', issuer: ISSUER, currentDate: domain.now() });
        expect(payload.sub).toBe(account.id);
        await close?.();
      });

      it('refuses the wrong audience, an unknown service, a tampered or foreign-key token', async () => {
        const { domain, svc, p, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const t = await svc.issueServiceToken(p(account.id, 'browser'), 'sync');
        expect((await expectCode(svc.verifyServiceToken(t.token, 'premium'), 'invalid_token')).detail.reason).toBe('claim');
        await expectCode(svc.verifyServiceToken(t.token, 'not-registered'), 'unknown_service');
        await expectCode(svc.issueServiceToken(p(account.id, 'browser'), 'not-registered'), 'unknown_service');
        const [h, body, sig] = t.token.split('.');
        const forged = btoa(JSON.stringify({ ...decodeJwt(t.token), aud: 'premium' })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
        await expectCode(svc.verifyServiceToken(`${h}.${forged}.${sig}`, 'premium'), 'invalid_token');
        await expectCode(svc.verifyServiceToken(`${h}.${body}.${sig.slice(0, -4)}AAAA`, 'sync'), 'invalid_token');
        await expectCode(svc.verifyServiceToken('not-a-jwt', 'sync'), 'invalid_token');
        const other = await ServiceFeatures.create({ domain, services: TEST_SERVICES, issuer: ISSUER, keys: await generateServiceTokenKeys(), attachSink: false });
        await expectCode(other.verifyServiceToken(t.token, 'sync'), 'invalid_token');
        await close?.();
      });

      it('short-lived: expired after the TTL and never outlives its session', async () => {
        const { domain, svc, clock, p, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const t = await svc.issueServiceToken(p(account.id, 'browser'), 'sync');
        clock.advance(301_000);
        expect((await expectCode(svc.verifyServiceToken(t.token, 'sync'), 'invalid_token')).detail.reason).toBe('expired');
        const soon = new Date(clock.t + 60_000).toISOString();
        const t2 = await svc.issueServiceToken(p(account.id, 'browser', { expiresAt: soon }), 'sync');
        expect(t2.expiresAt).toBe(soon);
        await close?.();
      });

      it('dies with its session, its device or its account; never issued to a revoked session', async () => {
        const { domain, svc, p, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const web = p(account.id, 'browser');
        const dp = p(account.id, 'device');
        const dev = await domain.registerDevice(dp, LINUX_REPORT);
        const tWeb = await svc.issueServiceToken(web, 'sync');
        const tDev = await svc.issueServiceToken(dp, 'premium');
        await domain.revokeSession(account.id, web.sessionId);
        expect((await expectCode(svc.verifyServiceToken(tWeb.token, 'sync'), 'invalid_token')).detail.reason).toBe('session');
        await expectCode(svc.issueServiceToken(web, 'sync'), 'session_revoked');
        await svc.verifyServiceToken(tDev.token, 'premium');
        await domain.revokeDevice(account.id, dev.id);
        await expectCode(svc.verifyServiceToken(tDev.token, 'premium'), 'invalid_token');
        await expectCode(svc.issueServiceToken(dp, 'premium'), 'device_revoked');
        const web2 = p(account.id, 'browser');
        const t3 = await svc.issueServiceToken(web2, 'sync');
        await domain.deleteAccount(account.id);
        await expectCode(svc.verifyServiceToken(t3.token, 'sync'), 'invalid_token');
        await close?.();
      });

      it('a deletion-webhook token is not a service token', async () => {
        const { domain, svc, net, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        await domain.deleteAccount(account.id);
        const auth = net.calls[0].headers.get('authorization')!.replace(/^Bearer /, '');
        await expectCode(svc.verifyServiceToken(auth, 'sync'), 'invalid_token');
        expect(await svc.verifyWebhookToken(auth, 'sync')).toMatchObject({ accountId: account.id, event: 'account.deleted' });
        await expectCode(svc.verifyWebhookToken(auth, 'premium'), 'invalid_token');
        await close?.();
      });
    });

    describe('per-service deletion webhooks', () => {
      it('account deletion sends account.deleted to each registered webhook service, once, with a log', async () => {
        const { domain, svc, net, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const { account: bram } = await domain.signIn(BRAM_GITHUB);
        await domain.deleteAccount(account.id);
        expect(net.calls.map((r) => [r.method, r.url]).sort()).toEqual([
          ['POST', 'http://127.0.0.1:9/hooks/premium'],
          ['POST', 'http://127.0.0.1:9/hooks/sync'],
        ]);
        for (const r of net.calls) {
          const body = (await r.json()) as Record<string, string>;
          expect(body).toMatchObject({ type: 'account.deleted', accountId: account.id });
          expect(r.headers.get('webhook-id')).toBe(body.id);
          expect(JSON.stringify(body)).not.toContain('@');
        }
        const log = await svc.listDeliveries({ accountId: account.id });
        expect(log.map((d) => [d.service, d.state, d.attempts.length, d.attempts[0].status])).toEqual(
          expect.arrayContaining([
            ['sync', 'delivered', 1, 204],
            ['premium', 'delivered', 1, 204],
          ]),
        );
        expect(log).toHaveLength(2);
        expect(await svc.listDeliveries({ accountId: bram.id })).toEqual([]);
        expect(await svc.deliverDue()).toEqual({ attempted: 0, delivered: 0, failed: 0 });
        await close?.();
      });

      it('retries with doubling backoff until delivered; deletion itself never fails on a webhook', async () => {
        const { domain, svc, net, clock, close } = await setup({ services: [{ name: 'sync', deletionWebhookUrl: 'http://127.0.0.1:9/hooks/sync' }] });
        const { account } = await domain.signIn(ADA_GOOGLE);
        let n = 0;
        net.responder = () => {
          n++;
          if (n === 1) throw new TypeError('fetch failed');
          if (n === 2) return new Response('upstream says no', { status: 503 });
          return new Response(null, { status: 200 });
        };
        await expect(domain.deleteAccount(account.id)).resolves.toMatchObject({ links: 1 });
        let [d] = await svc.listDeliveries();
        expect(d).toMatchObject({ state: 'pending', attempts: [{ status: null, error: 'network' }] });
        expect(Date.parse(d.nextAttemptAt!) - clock.t).toBe(1000);
        clock.advance(999);
        expect(await svc.deliverDue()).toEqual({ attempted: 0, delivered: 0, failed: 0 });
        clock.advance(1);
        expect(await svc.deliverDue()).toEqual({ attempted: 1, delivered: 0, failed: 0 });
        [d] = await svc.listDeliveries();
        expect(d.attempts.map((a) => [a.status, a.error])).toEqual([[null, 'network'], [503, 'http']]);
        expect(Date.parse(d.nextAttemptAt!) - clock.t).toBe(2000);
        expect(JSON.stringify(d)).not.toContain('upstream says no');
        clock.advance(2000);
        expect(await svc.deliverDue()).toEqual({ attempted: 1, delivered: 1, failed: 0 });
        [d] = await svc.listDeliveries();
        expect(d).toMatchObject({ state: 'delivered', nextAttemptAt: null });
        expect(new Set(net.calls.map((r) => r.headers.get('webhook-id')))).toEqual(new Set([d.id])); // same id on every retry
        await close?.();
      });

      it('gives up after maxAttempts; a non-retryable 4xx fails at once', async () => {
        const { domain, svc, net, clock, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        net.responder = (r) => new Response(null, { status: r.url.endsWith('/premium') ? 400 : 500 });
        await domain.deleteAccount(account.id);
        for (let i = 0; i < 10; i++) {
          clock.advance(60_000);
          await svc.deliverDue();
        }
        const byService = Object.fromEntries((await svc.listDeliveries()).map((d) => [d.service, d]));
        expect(byService.premium).toMatchObject({ state: 'failed', nextAttemptAt: null });
        expect(byService.premium.attempts).toHaveLength(1);
        expect(byService.sync).toMatchObject({ state: 'failed', nextAttemptAt: null });
        expect(byService.sync.attempts).toHaveLength(4);
        expect(await svc.listDeliveries({ state: 'failed' })).toHaveLength(2);
        await close?.();
      });

      it('other domain events send nothing', async () => {
        const { domain, net, p, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        await domain.linkProvider(account.id, ADA_GITHUB);
        const dp = p(account.id, 'device');
        const dev = await domain.registerDevice(dp, LINUX_REPORT);
        await domain.revokeDevice(account.id, dev.id);
        expect(net.calls).toEqual([]);
        await close?.();
      });
    });

    describe('per-service key slots (at most two per service, serial number)', () => {
      const M1 = btoa('k'.repeat(24));
      const M2 = btoa('m'.repeat(24));

      it('two slots per service, a third is refused, overwrite bumps the serial', async () => {
        const { domain, svc, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        expect(await svc.putKeySlot(account.id, 'sync', 'primary', M1)).toMatchObject({ service: 'sync', keyName: 'primary', serialNumber: 1, keyMaterial: M1 });
        expect((await svc.putKeySlot(account.id, 'sync', 'next', M2)).serialNumber).toBe(1);
        const e = await expectCode(svc.putKeySlot(account.id, 'sync', 'third', M1), 'key_slots_full');
        expect(e.toJSON()).toEqual({ error: 'key_slots_full', max: 2 });
        expect((await svc.putKeySlot(account.id, 'sync', 'primary', M2)).serialNumber).toBe(2);
        expect((await svc.putKeySlot(account.id, 'sync', 'primary', M1)).serialNumber).toBe(3);
        // other services are independent
        expect((await svc.putKeySlot(account.id, 'premium', 'third', M1)).serialNumber).toBe(1);
        expect((await svc.listKeySlots(account.id, 'sync')).map((s) => [s.keyName, s.serialNumber])).toEqual([
          ['next', 1],
          ['primary', 3],
        ]);
        expect(await svc.listKeySlots(account.id)).toHaveLength(3);
        // freeing a slot makes room again
        await svc.deleteKeySlot(account.id, 'sync', 'next');
        expect((await svc.putKeySlot(account.id, 'sync', 'third', M2)).serialNumber).toBe(1);
        // reserved: the account's e2eKeySlot stays null
        expect((await domain.getAccount(account.id)).e2eKeySlot).toBeNull();
        await close?.();
      });

      it('concurrent new slots: only up to the limit succeed', async () => {
        const { domain, svc, close } = await setup();
        const { account } = await domain.signIn(ADA_GOOGLE);
        const rs = await Promise.allSettled(['a', 'b', 'c', 'd'].map((k) => svc.putKeySlot(account.id, 'sync', k, M1)));
        expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
        expect(await svc.listKeySlots(account.id, 'sync')).toHaveLength(2);
        await close?.();
      });

      it('validates service, name and material; reads are scoped to the owner; deletion cascades', async () => {
        const { domain, svc, store, close } = await setup();
        const { account: A } = await domain.signIn(ADA_GOOGLE);
        const { account: B } = await domain.signIn(BRAM_GITHUB);
        await expectCode(svc.putKeySlot(A.id, 'nope', 'primary', M1), 'unknown_service');
        await expectCode(svc.putKeySlot(A.id, 'sync', 'bad name!', M1), 'invalid_request');
        await expectCode(svc.putKeySlot(A.id, 'sync', 'x'.repeat(33), M1), 'invalid_request');
        await expectCode(svc.putKeySlot(A.id, 'sync', 'primary', 'short'), 'invalid_request');
        await expectCode(svc.putKeySlot(A.id, 'sync', 'primary', '*'.repeat(32)), 'invalid_request');
        await expectCode(svc.putKeySlot(A.id, 'sync', 'primary', btoa('x'.repeat(120))), 'invalid_request');
        await expectCode(svc.putKeySlot(opaqueId('acct'), 'sync', 'primary', M1), 'not_found');
        await svc.putKeySlot(A.id, 'sync', 'primary', M1);
        await svc.putKeySlot(B.id, 'sync', 'primary', M2);
        await expectCode(svc.getKeySlot(B.id, 'sync', 'other'), 'not_found');
        expect((await svc.getKeySlot(B.id, 'sync', 'primary')).keyMaterial).toBe(M2);
        expect((await svc.getKeySlot(A.id, 'sync', 'primary')).keyMaterial).toBe(M1);
        await expectCode(svc.deleteKeySlot(B.id, 'sync', 'missing'), 'not_found');
        expect(await store.listKeySlots(A.id)).toHaveLength(1);
        await domain.deleteAccount(A.id);
        expect(await store.listKeySlots(A.id)).toEqual([]);
        expect(await store.listKeySlots(B.id)).toHaveLength(1);
        await close?.();
      });
    });
  });
}
