// The Worker as wrangler.toml builds it (main = src/worker.ts), called through SELF inside workerd:
// /v1/health, Better Auth on D1, and the Durable Object device-code polling limit.
import { SELF, runInDurableObject } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONTRACTS_VERSION } from '@cordis-accounts/contracts';
import { DevicePollLimiter } from '../../src/poll-limiter.ts';
import { freshDb, testEnv } from './helpers.ts';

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
});
