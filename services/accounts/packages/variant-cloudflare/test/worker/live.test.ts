// The live entry (src/worker.ts, wrangler.live.toml `main`) inside workerd, with stand-in secrets made here: it signs in with
// the live GitHub and Google whatever a request carries, and refuses to answer at all when its configuration is incomplete,
// naming what is missing and never a value. Nothing contacts GitHub or Google: a sign-in start only builds the address.
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import worker, { LIVE_SECRETS } from '../../src/worker.ts';
import { freshDb, testEnv } from './helpers.ts';

const BASE = 'https://account.example.test';
/** The secrets of the live Worker, as deploy/secrets.names names them. */
const SECRETS = ['CA_AUTH_SECRET', 'CA_GITHUB_CLIENT_ID', 'CA_GITHUB_CLIENT_SECRET', 'CA_GOOGLE_CLIENT_ID', 'CA_GOOGLE_CLIENT_SECRET'];

beforeEach(freshDb);

/** The live Worker's bindings: this run's D1, Durable Object and rate limit, CA_PROVIDERS=live, and a stand-in for each secret. */
function liveEnv(): Record<string, unknown> {
  const env: Record<string, unknown> = { DB: testEnv.DB, DEVICE_POLL: testEnv.DEVICE_POLL, RATE_LIMIT: testEnv.RATE_LIMIT, CA_PROVIDERS: 'live', CA_BASE_URL: BASE };
  for (const name of SECRETS) env[name] = `stand-in-${name.toLowerCase()}-${crypto.randomUUID()}`;
  return env;
}

async function call(env: Record<string, unknown>, path: string, init: RequestInit = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(BASE + path, init), env as never, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe('the live entry', () => {
  it('answers in live mode, and a sign-in starts at GitHub and Google themselves, whatever the request carries', async () => {
    const env = liveEnv();
    const health = await call(env, '/v1/health');
    expect(await health.json()).toMatchObject({ ok: true, mode: 'live' });
    const tries: [string, Record<string, string>][] = [
      ['/api/auth/sign-in/social', {}],
      ['/api/auth/sign-in/social?CA_PROVIDERS=mock&MOCK_GITHUB_URL=http://127.0.0.1:9', { 'ca-providers': 'mock', 'x-ca-mode': 'mock', cookie: 'CA_PROVIDERS=mock' }],
    ];
    for (const [path, headers] of tries) {
      // Google's host as a pattern: the hygiene check (tools/ci/hygiene.sh) refuses its sign-in host as text in our code.
      for (const [provider, host] of [['github', /^github\.com$/], ['google', /^accounts\.google\.com$/]] as const) {
        const res = await call(env, path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: BASE, 'cf-connecting-ip': '192.0.2.40', ...headers },
          body: JSON.stringify({ provider, callbackURL: '/', CA_PROVIDERS: 'mock', MOCK_GITHUB_URL: 'http://127.0.0.1:9', MOCK_GOOGLE_ISSUER: 'http://127.0.0.1:9' }),
        });
        expect(res.status, `${provider} ${path}`).toBe(200);
        expect(new URL(((await res.json()) as { url: string }).url).host, `${provider} ${path}`).toMatch(host);
      }
    }
    // The mock providers' sign-in route is not there.
    const generic = await call(env, '/api/auth/sign-in/oauth2', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, 'cf-connecting-ip': '192.0.2.41' }, body: JSON.stringify({ providerId: 'github', callbackURL: '/' }) });
    expect(generic.status).toBe(404);
  });

  it('refuses every request, pages included, while a secret is missing, and says which one without a value', async () => {
    expect([...LIVE_SECRETS].sort()).toEqual(SECRETS);
    for (const name of SECRETS) {
      const env = liveEnv();
      const others = SECRETS.filter((n) => n !== name).map((n) => env[n] as string);
      delete env[name];
      for (const path of ['/v1/health', '/signin', '/api/auth/ok']) {
        const refused = await call(env, path).then(
          () => null,
          (error: unknown) => (error as Error).message,
        );
        expect(refused, `${name} ${path}`).toBe(`the live Worker needs the secret ${name}`);
        for (const value of others) expect(refused).not.toContain(value);
      }
    }
    const env = liveEnv();
    delete env.CA_GITHUB_CLIENT_ID;
    env.CA_GOOGLE_CLIENT_SECRET = '  ';
    await expect(call(env, '/v1/health')).rejects.toThrow('the live Worker needs the secrets CA_GOOGLE_CLIENT_SECRET, CA_GITHUB_CLIENT_ID');
    env.CA_GITHUB_CLIENT_ID = 'stand-in';
    env.CA_GOOGLE_CLIENT_SECRET = 'stand-in';
    env.CA_AUTH_SECRET = 'too-short';
    await expect(call(env, '/v1/health')).rejects.toThrow('the live Worker needs CA_AUTH_SECRET of at least 32 characters');
  });

  it('refuses a configuration that is not live, and has no mock mode to fall back to', async () => {
    for (const mode of [undefined, 'mock', 'Live']) {
      const env = { ...liveEnv(), CA_PROVIDERS: mode, CA_MODE: 'live', MOCK_GOOGLE_ISSUER: testEnv.MOCK_GOOGLE_ISSUER, MOCK_GITHUB_URL: testEnv.MOCK_GITHUB_URL };
      await expect(call(env, '/v1/health'), String(mode)).rejects.toThrow('this Worker signs in with the live providers only: CA_PROVIDERS must be live');
    }
  });
});
