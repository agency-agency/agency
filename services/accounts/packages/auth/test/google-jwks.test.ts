// The live Google callback against a real loopback JWKS. Only the JWKS request opens a
// socket: token exchanges are stubbed, all other network requests are refused.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT, type JWK, type JWTPayload } from 'jose';
import { liveProviders } from '../src/index.ts';
import { call, Jar, makeAuth } from './helpers.ts';

const GOOGLE = ['google', 'com'].join('.');
const GOOGLEAPIS = ['googleapis', 'com'].join('.');
const ENV = {
  CA_GOOGLE_CLIENT_ID: 'fixture-google-client', CA_GOOGLE_CLIENT_SECRET: 'fixture-google-secret',
  CA_GITHUB_CLIENT_ID: 'fixture-github-client', CA_GITHUB_CLIENT_SECRET: 'fixture-github-secret',
  // Google is on the waitlist by default in live mode (src/policy.ts); these fixtures exercise it live.
  CA_GOOGLE_SIGNIN: 'enabled',
};
const ISSUER = `https://accounts.${GOOGLE}`;

describe('live Google authorization-code callback with local JWKS', () => {
  let server: Server;
  let localJwks: string;
  let keys: JWK[] = [];
  let jwksRequests = 0;
  let token = '';
  let signer: CryptoKey;
  let ctx: Awaited<ReturnType<typeof makeAuth>>;
  const unexpected: string[] = [];
  const realFetch = globalThis.fetch;
  const h = (r: Request) => ctx.auth.handler(r);

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    signer = pair.privateKey;
    keys = [{ ...(await exportJWK(pair.publicKey)), kid: 'fixture-key', alg: 'RS256', use: 'sig' }];
    server = createServer((req, res) => {
      if (req.url !== '/jwks') { res.writeHead(404).end(); return; }
      jwksRequests++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    localJwks = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks`;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.hostname === `www.${GOOGLEAPIS}` && url.pathname === '/oauth2/v3/certs') {
        return realFetch(localJwks, { redirect: 'error' });
      }
      if (url.hostname === `oauth2.${GOOGLEAPIS}` && url.pathname === '/token' && req.method === 'POST') {
        return Response.json({ access_token: 'fixture-access-token', token_type: 'Bearer', expires_in: 600, id_token: token });
      }
      unexpected.push(`${req.method} ${url.origin}${url.pathname}`);
      throw new Error('network refused by local JWKS fixture');
    });
    ctx = await makeAuth(liveProviders(ENV));
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    ctx?.db.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  const claims = (): JWTPayload => ({
    iss: ISSUER, aud: ENV.CA_GOOGLE_CLIENT_ID, sub: 'fixture-google-sub',
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600,
    email: 'fixture@example.invalid', email_verified: true, name: 'Fixture Person',
  });
  async function signed(payload: JWTPayload = claims(), key = signer, kid = 'fixture-key') {
    return new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid }).sign(key);
  }
  async function callback() {
    const jar = new Jar();
    const start = await call(h, jar, '/api/auth/sign-in/social', { body: { provider: 'google', callbackURL: '/' } });
    expect(start.status).toBe(200);
    const authURL = new URL(((await start.json()) as { url: string }).url);
    return { jar, response: await call(h, jar, `/api/auth/callback/google?code=fixture-code&state=${encodeURIComponent(authURL.searchParams.get('state')!)}`) };
  }

  it('fetches local JWKS and accepts the correctly signed token', async () => {
    token = await signed();
    const { jar, response } = await callback();
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/');
    const session = await (await call(h, jar, '/api/auth/get-session')).json() as { user: { id: string } };
    expect(ctx.db.prepare('select providerId, accountId from account where userId = ?').get(session.user.id)).toEqual({ providerId: 'google', accountId: 'fixture-google-sub' });
    expect(jwksRequests).toBeGreaterThan(0);
  });

  it.each([
    ['wrong issuer', { iss: 'https://wrong-issuer.example.invalid' }],
    ['wrong audience', { aud: 'other-client' }],
    ['expired', { exp: 1 }],
    ['future issuance', { iat: 4_102_444_800 }],
    ['missing expiry', { exp: undefined }],
    ['missing issuance', { iat: undefined }],
    ['missing subject', { sub: undefined }],
  ] as const)('refuses %s before creating an account', async (_name, changes) => {
    const before = ctx.db.prepare('select count(*) n from user').get();
    token = await signed({ ...claims(), ...changes });
    const { jar, response } = await callback();
    expect(response.headers.get('location')).toContain('error=');
    expect(await (await call(h, jar, '/api/auth/get-session')).json()).toBeNull();
    expect(ctx.db.prepare('select count(*) n from user').get()).toEqual(before);
  });

  it('refuses a forged signature and an unknown signing key', async () => {
    const forged = await generateKeyPair('RS256');
    for (const kid of ['fixture-key', 'unknown-key']) {
      token = await signed(claims(), forged.privateKey, kid);
      const { jar, response } = await callback();
      expect(response.headers.get('location')).toContain('error=');
      expect(await (await call(h, jar, '/api/auth/get-session')).json()).toBeNull();
    }
  });

  it('accepts a rotated JWKS key and keeps the same subject account', async () => {
    const pair = await generateKeyPair('RS256');
    keys = [{ ...(await exportJWK(pair.publicKey)), kid: 'rotated-key', alg: 'RS256', use: 'sig' }];
    token = await signed(claims(), pair.privateKey, 'rotated-key');
    const { response } = await callback();
    expect(response.headers.get('location')).toBe('/');
    expect(ctx.db.prepare('select count(*) n from user').get()).toEqual({ n: 1 });
    expect(unexpected).toEqual([]);
  });
});
