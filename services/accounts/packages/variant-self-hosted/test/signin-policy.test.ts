// The self-hosted variant reads the sign-in policy from its environment, enforces it
// in Better Auth, and serves GET /v1/signin-options and (while Google is on the waitlist)
// POST /v1/waitlist into its own database. Real HTTP on 127.0.0.1; mock providers only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { SignInPolicyConfigError } from '@cordis-accounts/auth';
import { startMocks, type Mocks } from '@cordis-accounts/mock-providers';
import { configFromEnv } from '../src/config.ts';
import { startServer, type RunningServer } from '../src/server.ts';

const SECRET = 'a'.repeat(40); // test-only filler, not a secret
let mocks: Mocks;
const servers: RunningServer[] = [];

beforeAll(async () => {
  mocks = await startMocks();
}, 60_000);
afterAll(async () => {
  for (const s of servers) await s.close();
  await mocks?.stop();
});

async function boot(extra: Record<string, string>) {
  const cfg = configFromEnv({
    CA_AUTH_SECRET: SECRET,
    CA_MOCK_GOOGLE_ISSUER: mocks.google.issuer,
    CA_MOCK_GITHUB_URL: mocks.github.url,
    CA_SQLITE_PATH: ':memory:',
    CA_PORT: '0',
    ...extra,
  });
  const srv = await startServer({ ...cfg, webhookRetryIntervalMs: 0 });
  servers.push(srv);
  return srv;
}

async function signInLocation(srv: RunningServer, provider: 'github' | 'google', user: string): Promise<string> {
  const start = await fetch(`${srv.url}/api/auth/sign-in/social`, {
    method: 'POST',
    headers: { origin: srv.url, 'content-type': 'application/json' },
    body: JSON.stringify({ provider, callbackURL: '/', errorCallbackURL: '/signin' }),
  });
  expect(start.status).toBe(200);
  const cookies = start.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const authorize = new URL(((await start.json()) as { url: string }).url);
  authorize.searchParams.set('user', user);
  const back = await fetch(authorize, { redirect: 'manual' });
  const cb = await fetch(back.headers.get('location')!, { headers: { cookie: cookies }, redirect: 'manual' });
  return cb.headers.get('location') ?? '';
}

describe('configFromEnv sign-in policy', () => {
  it('mock mode defaults to an open policy with Google enabled', () => {
    const cfg = configFromEnv({ CA_AUTH_SECRET: SECRET, CA_MOCK_GOOGLE_ISSUER: 'http://127.0.0.1:4810', CA_MOCK_GITHUB_URL: 'http://127.0.0.1:4811' });
    expect(cfg.policy?.allow).toBe('open');
    expect(cfg.policy?.google).toBe('enabled');
  });
  it('live mode with GitHub credentials still refuses to start without CA_SIGNIN_ALLOWLIST', () => {
    const live = { CA_AUTH_SECRET: SECRET, CA_PROVIDERS: 'live', CA_GITHUB_CLIENT_ID: 'fixture-github-client', CA_GITHUB_CLIENT_SECRET: 'fixture-github-secret' };
    expect(() => configFromEnv(live)).toThrow(SignInPolicyConfigError);
    const ok = configFromEnv({ ...live, CA_SIGNIN_ALLOWLIST: 'github:4100002' });
    expect(ok.policy?.google).toBe('waitlist');
  });
});

describe('self-hosted routes', () => {
  it('GET /v1/signin-options reflects the policy and never lists people', async () => {
    const srv = await boot({ CA_GOOGLE_SIGNIN: 'waitlist', CA_SIGNIN_ALLOWLIST: 'github:4100002' });
    const text = await (await fetch(`${srv.url}/v1/signin-options`)).text();
    expect(JSON.parse(text)).toEqual({ providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'waitlist' }], inviteOnly: true });
    expect(text).not.toContain('4100002');
  }, 30_000);

  it('POST /v1/waitlist stores the address in ca_waitlist', async () => {
    const srv = await boot({ CA_GOOGLE_SIGNIN: 'waitlist' });
    const res = await fetch(`${srv.url}/v1/waitlist`, { method: 'POST', headers: { origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'Shared-Person@example.invalid' }) });
    expect(res.status).toBe(202);
    const rows = await sql<{ email: string }>`select email from ca_waitlist`.execute(srv.service.db.db);
    expect(rows.rows).toEqual([{ email: 'shared-person@example.invalid' }]);
  }, 30_000);

  it('the allow-list admits bram and turns ada back with not_invited', async () => {
    const srv = await boot({ CA_SIGNIN_ALLOWLIST: 'github:4100002' });
    expect(await signInLocation(srv, 'github', 'bram')).toBe('/');
    expect(await signInLocation(srv, 'github', 'ada')).toMatch(/\/signin\?error=not_invited\b/);
  }, 30_000);
});
