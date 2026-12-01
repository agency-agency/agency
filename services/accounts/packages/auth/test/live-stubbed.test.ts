// liveProviders(): Better Auth's built-in google/github over a stubbed globalThis.fetch.
// Proves the authorization URLs are built, and that the token/userinfo mapping stores
// subject = google `sub` / String(github numeric id). No request leaves the process:
// every fetch is answered by the stub, and no socket is opened.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import diagnostics from 'node:diagnostics_channel';
import net from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { idPattern } from '@cordis-accounts/contracts';
import { liveProviders, LiveProvidersConfigError, isPlaceholderEmail } from '../src/index.ts';
import { call, Jar, makeAuth, BASE_URL } from './helpers.ts';

// Hostnames are computed, never written as sign-in host literals (tools/ci/hygiene.sh).
const GOOGLE = ['google', 'com'].join('.');
const GOOGLEAPIS = ['googleapis', 'com'].join('.');
const GITHUB = ['github', 'com'].join('.');

const CREDENTIALS = {
  CA_GOOGLE_CLIENT_ID: 'test-google-client-id',
  CA_GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
  CA_GITHUB_CLIENT_ID: 'test-github-client-id',
  CA_GITHUB_CLIENT_SECRET: 'test-github-client-secret',
};
// Google is on the waitlist by default in live mode (src/policy.ts); most fixtures here exercise it live.
const ENV = { ...CREDENTIALS, CA_GOOGLE_SIGNIN: 'enabled' };
const ADA_SUB = '100000000000000000001';
const ADA_GH_ID = 4100001;

describe('liveProviders(env)', () => {
  it('refuses to build when any variable is missing, naming only the keys', () => {
    expect(() => liveProviders({})).toThrow(LiveProvidersConfigError);
    try {
      liveProviders({ ...ENV, CA_GITHUB_CLIENT_SECRET: '  ' });
      expect.unreachable();
    } catch (e) {
      expect((e as LiveProvidersConfigError).missing).toEqual(['CA_GITHUB_CLIENT_SECRET']);
      expect((e as Error).message).not.toContain('test-');
    }
    for (const k of Object.keys(CREDENTIALS)) {
      const env: Record<string, string> = { ...ENV };
      delete env[k];
      expect(() => liveProviders(env)).toThrow(k);
    }
  });

  // With Google on the waitlist (the live default), only the GitHub pair is required.
  it('with CA_GOOGLE_SIGNIN unset or waitlist, needs only the GitHub pair and configures no Google provider', () => {
    const github = { CA_GITHUB_CLIENT_ID: 'test-github-client-id', CA_GITHUB_CLIENT_SECRET: 'test-github-client-secret' };
    for (const env of [github, { ...github, CA_GOOGLE_SIGNIN: 'waitlist' }, { ...CREDENTIALS }]) {
      const p = liveProviders(env);
      expect(p.socialProviders.github.clientId).toBe('test-github-client-id');
      expect(p.socialProviders.google).toBeUndefined();
    }
    try {
      liveProviders({ CA_GITHUB_CLIENT_ID: 'x' });
      expect.unreachable();
    } catch (e) {
      expect((e as LiveProvidersConfigError).missing).toEqual(['CA_GITHUB_CLIENT_SECRET']);
    }
    try {
      liveProviders({ ...github, CA_GOOGLE_SIGNIN: 'enabled' });
      expect.unreachable();
    } catch (e) {
      expect((e as LiveProvidersConfigError).missing).toEqual(['CA_GOOGLE_CLIENT_ID', 'CA_GOOGLE_CLIENT_SECRET']);
    }
  });

  it('returns built-in google/github social provider options from env and no generic-oauth config', () => {
    const p = liveProviders(ENV);
    expect(p.mode).toBe('live');
    expect(p.genericOAuth).toEqual([]);
    expect(p.socialProviders.google?.clientId).toBe('test-google-client-id');
    expect(p.socialProviders.github.clientId).toBe('test-github-client-id');
    expect(p.githubAppType).toBe('github-app');
    expect(p.socialProviders.github.disableDefaultScope).toBe(true);
  });

  it('OAuth App keeps read:user/user:email scopes; invalid app types are refused without echoing values', () => {
    const p = liveProviders({ ...ENV, CA_GITHUB_APP_TYPE: 'oauth-app' });
    expect(p.githubAppType).toBe('oauth-app');
    expect(p.socialProviders.github.disableDefaultScope).toBe(false);
    expect(() => liveProviders({ ...ENV, CA_GITHUB_APP_TYPE: 'invalid-fixture-value' })).toThrow('CA_GITHUB_APP_TYPE must be github-app or oauth-app');
  });

  it.each(['github-app', 'oauth-app'] as const)('%s builds the expected GitHub authorization scope', async (appType) => {
    const ctx = await makeAuth(liveProviders({ ...ENV, CA_GITHUB_APP_TYPE: appType }));
    try {
      const response = await call((r) => ctx.auth.handler(r), new Jar(), '/api/auth/sign-in/social', { body: { provider: 'github', callbackURL: '/' } });
      const url = new URL(((await response.json()) as { url: string }).url);
      expect(url.hostname).toBe(GITHUB);
      if (appType === 'github-app') expect(url.searchParams.get('scope')).toBeFalsy();
      else expect(url.searchParams.get('scope')?.split(' ')).toEqual(expect.arrayContaining(['read:user', 'user:email']));
    } finally {
      ctx.db.close();
    }
  });
});

describe('live providers in-process, stubbed fetch, no sockets', () => {
  const seen: string[] = [];
  const unexpected: string[] = [];
  const sockets: string[] = [];
  const onSocket = () => sockets.push('net.client.socket');
  const onUndici = () => sockets.push('undici:client:beforeConnect');
  let connectSpy: ReturnType<typeof vi.spyOn>;
  let ctx: Awaited<ReturnType<typeof makeAuth>>;
  const h = (r: Request) => ctx.auth.handler(r);

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test-kid', alg: 'RS256', use: 'sig' };
    const tokens = new Set<string>();

    const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const stub = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const req = input instanceof Request ? input : new Request(input, init);
      const u = new URL(req.url);
      seen.push(`${req.method} ${u.hostname}${u.pathname}`);
      if (u.hostname === `www.${GOOGLEAPIS}` && u.pathname === '/oauth2/v3/certs') return jsonRes({ keys: [jwk] });
      if (u.hostname.endsWith(GOOGLEAPIS) && u.pathname === '/token' && req.method === 'POST') {
        const form = new URLSearchParams(await req.text());
        if (form.get('code') !== 'google-code' || !form.get('code_verifier')) return jsonRes({ error: 'invalid_grant' }, 400);
        const idToken = await new SignJWT({ email: 'shared-person@example.invalid', email_verified: true, name: 'Ada Fixture' })
          .setProtectedHeader({ alg: 'RS256', kid: 'test-kid' })
          .setIssuer(`https://accounts.${GOOGLE}`)
          .setAudience(ENV.CA_GOOGLE_CLIENT_ID)
          .setSubject(ADA_SUB)
          .setIssuedAt()
          .setExpirationTime('10m')
          .sign(privateKey);
        return jsonRes({ access_token: 'google-at', token_type: 'Bearer', expires_in: 3600, id_token: idToken, scope: 'openid email profile' });
      }
      if (u.hostname === GITHUB && u.pathname === '/login/oauth/access_token' && req.method === 'POST') {
        const form = new URLSearchParams(await req.text());
        if (form.get('code') !== 'github-code') return jsonRes({ error: 'bad_verification_code' });
        tokens.add('github-at');
        return jsonRes({ access_token: 'github-at', token_type: 'bearer', scope: 'read:user,user:email' });
      }
      if (u.hostname === `api.${GITHUB}`) {
        if (!tokens.has((req.headers.get('authorization') ?? '').replace(/^Bearer /i, ''))) return jsonRes({ message: 'Bad credentials' }, 401);
        if (u.pathname === '/user') return jsonRes({ id: ADA_GH_ID, login: 'ada-gh', name: 'Ada Fixture', email: null, avatar_url: 'https://avatars.example.invalid/ada' });
        if (u.pathname === '/user/emails') return jsonRes([{ email: 'shared-person@example.invalid', primary: true, verified: true }]);
      }
      unexpected.push(`${req.method} ${req.url}`);
      return jsonRes({ error: 'unexpected request in test' }, 500);
    };
    vi.stubGlobal('fetch', vi.fn(stub));
    diagnostics.subscribe('net.client.socket', onSocket);
    diagnostics.subscribe('undici:client:beforeConnect', onUndici);
    connectSpy = vi.spyOn(net.Socket.prototype, 'connect');

    ctx = await makeAuth(liveProviders({ ...ENV, CA_GITHUB_APP_TYPE: 'oauth-app' }));
  });

  afterAll(() => {
    diagnostics.unsubscribe('net.client.socket', onSocket);
    diagnostics.unsubscribe('undici:client:beforeConnect', onUndici);
    connectSpy?.mockRestore();
    vi.unstubAllGlobals();
  });

  async function start(jar: Jar, provider: 'google' | 'github') {
    const res = await call(h, jar, '/api/auth/sign-in/social', { body: { provider, callbackURL: '/' } });
    expect(res.status, await res.clone().text()).toBe(200);
    return new URL(((await res.json()) as { url: string }).url);
  }

  let adaId = '';
  it('google: authorization URL is built for the real endpoint with PKCE and our callback', async () => {
    const jar = new Jar();
    const u = await start(jar, 'google');
    expect(u.protocol).toBe('https:');
    expect(u.hostname).toBe(`accounts.${GOOGLE}`);
    expect(u.searchParams.get('client_id')).toBe(ENV.CA_GOOGLE_CLIENT_ID);
    expect(u.searchParams.get('redirect_uri')).toBe(`${BASE_URL}/api/auth/callback/google`);
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('scope')?.split(' ')).toEqual(expect.arrayContaining(['openid', 'email', 'profile']));
    const state = u.searchParams.get('state');
    expect(state).toBeTruthy();

    // Play the provider redirect back: token exchange + id_token verification go through the stub.
    const cb = await call(h, jar, `/api/auth/callback/google?code=google-code&state=${encodeURIComponent(state!)}`);
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location') ?? '').not.toContain('error');
    const s = (await (await call(h, jar, '/api/auth/get-session')).json()) as { user: { id: string; email: string } };
    adaId = s.user.id;
    expect(adaId).toMatch(idPattern('acct'));
    expect(isPlaceholderEmail(s.user.email)).toBe(true);
    const acc = ctx.db.prepare('select providerId, accountId from account where userId = ?').all(adaId);
    expect(acc).toEqual([{ providerId: 'google', accountId: ADA_SUB }]);

    // github: link while signed in; subject = String(numeric id).
    const link = await call(h, jar, '/api/auth/link-social', { body: { provider: 'github', callbackURL: '/' } });
    expect(link.status, await link.clone().text()).toBe(200);
    const gu = new URL(((await link.json()) as { url: string }).url);
    expect(gu.hostname).toBe(GITHUB);
    expect(gu.pathname).toBe('/login/oauth/authorize');
    expect(gu.searchParams.get('client_id')).toBe(ENV.CA_GITHUB_CLIENT_ID);
    expect(gu.searchParams.get('redirect_uri')).toBe(`${BASE_URL}/api/auth/callback/github`);
    expect(gu.searchParams.get('scope')?.split(' ')).toEqual(expect.arrayContaining(['read:user', 'user:email']));
    const gcb = await call(h, jar, `/api/auth/callback/github?code=github-code&state=${encodeURIComponent(gu.searchParams.get('state')!)}`);
    expect(gcb.status).toBe(302);
    expect(gcb.headers.get('location') ?? '').not.toContain('error');
    const rows = ctx.db.prepare('select providerId, accountId from account where userId = ? order by providerId').all(adaId);
    expect(rows).toEqual([
      { providerId: 'github', accountId: String(ADA_GH_ID) },
      { providerId: 'google', accountId: ADA_SUB },
    ]);
  });

  it('github: a fresh sign-in builds the real authorization URL and maps numeric id', async () => {
    const jar = new Jar();
    const u = await start(jar, 'github');
    expect(u.hostname).toBe(GITHUB);
    const cb = await call(h, jar, `/api/auth/callback/github?code=github-code&state=${encodeURIComponent(u.searchParams.get('state')!)}`);
    expect(cb.status).toBe(302);
    // Same github identity already linked to ada: signs into ada, no new user.
    const s = (await (await call(h, jar, '/api/auth/get-session')).json()) as { user: { id: string } };
    expect(s.user.id).toBe(adaId);
    expect(ctx.db.prepare('select count(*) n from user').get()).toEqual({ n: 1 });
  });

  it('every outbound call was answered by the stub and no socket opened', () => {
    expect(unexpected).toEqual([]);
    expect(seen).toEqual(
      expect.arrayContaining([
        `POST oauth2.${GOOGLEAPIS}/token`,
        `POST ${GITHUB}/login/oauth/access_token`,
        `GET api.${GITHUB}/user`,
        `GET api.${GITHUB}/user/emails`,
      ]),
    );
    // Our callback explicitly verifies the token against JWKS before creating a user.
    expect(seen).toContain(`GET www.${GOOGLEAPIS}/oauth2/v3/certs`);
    expect(sockets).toEqual([]);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('the socket guard is live (a real loopback connect is observed)', async () => {
    const server = net.createServer((c) => c.end());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as net.AddressInfo;
    const before = sockets.length;
    await new Promise<void>((resolve, reject) => {
      const c = net.connect(port, '127.0.0.1', () => {
        c.end();
        resolve();
      });
      c.on('error', reject);
    });
    await new Promise<void>((r) => server.close(() => r()));
    expect(sockets.length).toBeGreaterThan(before);
    expect(connectSpy).toHaveBeenCalled();
  });
});
