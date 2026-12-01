// The Worker composition reads the sign-in policy from its bindings
// (CA_SIGNIN_ALLOWLIST, CA_GOOGLE_SIGNIN), enforces it in Better Auth, serves
// GET /v1/signin-options and, while Google is on the waitlist, POST /v1/waitlist into D1.
// Mock providers on loopback only.
import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { SignInPolicyConfigError } from '@cordis-accounts/auth';
import { createService } from '../../src/service.ts';
import { freshDb, testEnv } from './helpers.ts';

const BASE = 'http://127.0.0.1:8787';

beforeEach(freshDb);

type Svc = ReturnType<typeof createService>;

async function oauthStatus(service: Svc, provider: 'github' | 'google', user: string): Promise<string> {
  const start = await service.router.fetch(new Request(`${BASE}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { origin: BASE, 'content-type': 'application/json' },
    body: JSON.stringify({ provider, callbackURL: `${BASE}/done`, errorCallbackURL: `${BASE}/signin` }),
  }));
  expect(start.status, await start.clone().text()).toBe(200);
  const cookies = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const authorize = new URL(((await start.json()) as { url: string }).url);
  authorize.searchParams.set('user', user);
  const atProvider = await fetch(authorize, { redirect: 'manual' });
  const back = atProvider.headers.get('location')!;
  const cb = await service.router.fetch(new Request(back, { headers: { cookie: cookies }, redirect: 'manual' }));
  return cb.headers.get('location') ?? '';
}

describe('GET /v1/signin-options', () => {
  it('mock defaults: both providers enabled, open beta (through the deployed entry point)', async () => {
    const res = await SELF.fetch(`${BASE}/v1/signin-options`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'enabled' }],
      inviteOnly: false,
    });
  });

  it('reflects CA_GOOGLE_SIGNIN=waitlist and an allow-list, without listing anyone', async () => {
    const service = createService({ ...testEnv, CA_GOOGLE_SIGNIN: 'waitlist', CA_SIGNIN_ALLOWLIST: 'github:4100002' } as never);
    const res = await service.router.fetch(new Request(`${BASE}/v1/signin-options`));
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'waitlist' }], inviteOnly: true });
    expect(text).not.toContain('4100002');
  });
});

describe('POST /v1/waitlist', () => {
  it('stores the address in D1 while Google is on the waitlist', async () => {
    const service = createService({ ...testEnv, CA_GOOGLE_SIGNIN: 'waitlist' } as never);
    const res = await service.router.fetch(new Request(`${BASE}/v1/waitlist`, {
      method: 'POST',
      headers: { origin: BASE, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'Shared-Person@example.invalid' }),
    }));
    expect(res.status).toBe(202);
    const rows = await testEnv.DB.prepare('SELECT email FROM ca_waitlist').all();
    expect(rows.results).toEqual([{ email: 'shared-person@example.invalid' }]);
  });

  it('is 404 while Google is enabled (the mock default)', async () => {
    const res = await SELF.fetch(`${BASE}/v1/waitlist`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'shared-person@example.invalid' }) });
    expect(res.status).toBe(404);
  });
});

describe('allow-list', () => {
  it('admits a listed GitHub identity and turns an unlisted one back with not_invited', async () => {
    const service = createService({ ...testEnv, CA_SIGNIN_ALLOWLIST: 'github:4100002' } as never);
    expect(await oauthStatus(service, 'github', 'bram')).toBe(`${BASE}/done`);
    expect(await oauthStatus(service, 'github', 'ada')).toMatch(/\/signin\?error=not_invited\b/);
    const links = await testEnv.DB.prepare('SELECT provider, subject FROM ca_links').all();
    expect(links.results).toEqual([{ provider: 'github', subject: '4100002' }]);
  });
});

describe('live mode configuration', () => {
  const live = { ...testEnv, CA_PROVIDERS: 'live', CA_GITHUB_CLIENT_ID: 'fixture-github-client', CA_GITHUB_CLIENT_SECRET: 'fixture-github-secret' };

  it('refuses to compose without CA_SIGNIN_ALLOWLIST', () => {
    expect(() => createService(live as never)).toThrow(SignInPolicyConfigError);
  });

  it('composes with GitHub credentials only and puts Google on the waitlist', async () => {
    const service = createService({ ...live, CA_SIGNIN_ALLOWLIST: 'open' } as never);
    const res = await service.router.fetch(new Request(`${BASE}/v1/signin-options`));
    expect(await res.json()).toEqual({ providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'waitlist' }], inviteOnly: false });
  });
});
