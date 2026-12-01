// Test-only helpers: a node:sqlite-backed Better Auth instance, a cookie jar, and a tiny
// in-test OIDC issuer + GitHub-shaped server on 127.0.0.1:0 (stand-ins until
// packages/mock-providers lands; they speak the same documented shapes).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { exportJWK, generateKeyPair, SignJWT, calculateJwkThumbprint } from 'jose';
import type { SyntheticUser } from '@cordis-accounts/contracts';
import { createAuthOptions, type AuthProviders, type AuthHooks, type SignInPolicy } from '../src/index.ts';

export const BASE_URL = 'http://127.0.0.1:4800';

export function testSecret(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Buffer.from(b).toString('base64url');
}

export async function makeAuth(providers: AuthProviders, hooks?: Partial<AuthHooks>, extra: { policy?: SignInPolicy } = {}) {
  const db = new DatabaseSync(':memory:');
  const deleted: string[] = [];
  const options = createAuthOptions({
    database: db,
    baseURL: BASE_URL,
    secret: testSecret(),
    providers,
    hooks: {
      beforeDelete: async (user) => {
        deleted.push(user.id);
      },
      ...hooks,
    },
    ...(extra.policy ? { policy: extra.policy } : {}),
  });
  const { runMigrations } = await getMigrations(options);
  await runMigrations();
  const auth = betterAuth(options);
  return { auth, db, options, deleted };
}

export class Jar {
  cookies = new Map<string, string>();
  store(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (value === '' || /max-age=0/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

type Handler = (req: Request) => Promise<Response>;

export async function call(handler: Handler, jar: Jar, path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const headers = new Headers({ origin: BASE_URL });
  if (jar.cookies.size) headers.set('cookie', jar.header());
  let body: string | undefined;
  if (init.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.body);
  }
  const res = await handler(new Request(new URL(path, BASE_URL), { method: init.method ?? (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' }));
  jar.store(res);
  return res;
}

// ---------------------------------------------------------------------------------------------
// Tiny loopback provider stand-ins.

async function readBody(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if ((req.headers['content-type'] ?? '').includes('json')) return new URLSearchParams(JSON.parse(text) as Record<string, string>);
  return new URLSearchParams(text);
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

async function sha256b64url(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Buffer.from(d).toString('base64url');
}

export interface MiniProviders {
  googleIssuer: string;
  githubUrl: string;
  /** Plays the browser + picker: turns an authorization URL into the callback URL for `user`. */
  authorize(authorizationUrl: string, user: SyntheticUser): Promise<string>;
  /** Every request path the stand-ins served, for assertions. */
  log: string[];
  close(): Promise<void>;
}

export async function startMiniProviders(): Promise<MiniProviders> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  const kid = await calculateJwkThumbprint(jwk);
  const log: string[] = [];
  const codes = new Map<string, { user: SyntheticUser; provider: 'google' | 'github'; nonce?: string; challenge?: string; clientId: string; redirectUri: string }>();
  const tokens = new Map<string, SyntheticUser>();
  let issuer = '';

  const google = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    log.push(`google ${req.method} ${url.pathname}`);
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      });
    }
    if (url.pathname === '/jwks') return json(res, 200, { keys: [{ ...jwk, kid, alg: 'RS256', use: 'sig' }] });
    if (url.pathname === '/token' && req.method === 'POST') {
      const p = await readBody(req);
      const code = p.get('code') ?? '';
      const grant = codes.get(code);
      codes.delete(code); // single use
      if (!grant || grant.provider !== 'google') return json(res, 400, { error: 'invalid_grant' });
      if (grant.redirectUri !== p.get('redirect_uri')) return json(res, 400, { error: 'invalid_grant' });
      if (grant.challenge && (await sha256b64url(p.get('code_verifier') ?? '')) !== grant.challenge) return json(res, 400, { error: 'invalid_grant' });
      const at = `at_${crypto.randomUUID()}`;
      tokens.set(at, grant.user);
      const idToken = await new SignJWT({
        email: grant.user.email,
        email_verified: true,
        name: grant.user.name,
        ...(grant.nonce ? { nonce: grant.nonce } : {}),
      })
        .setProtectedHeader({ alg: 'RS256', kid })
        .setIssuer(issuer)
        .setAudience(grant.clientId)
        .setSubject(grant.user.google!.sub)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(privateKey);
      return json(res, 200, { access_token: at, token_type: 'Bearer', expires_in: 600, id_token: idToken, scope: 'openid email profile' });
    }
    json(res, 404, { error: 'not_found' });
  });
  issuer = await listen(google);

  let ghBase = '';
  const github = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', ghBase);
    log.push(`github ${req.method} ${url.pathname}`);
    if (url.pathname === '/login/oauth/access_token' && req.method === 'POST') {
      const p = await readBody(req);
      const code = p.get('code') ?? '';
      const grant = codes.get(code);
      codes.delete(code);
      const auth = req.headers.authorization;
      const basic = auth?.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString().split(':') : undefined;
      const secret = p.get('client_secret') ?? (basic ? decodeURIComponent(basic[1] ?? '') : undefined);
      if (!grant || grant.provider !== 'github' || secret !== 'mock') return json(res, 200, { error: 'bad_verification_code' });
      const at = `mock_at_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
      tokens.set(at, grant.user);
      return json(res, 200, { access_token: at, token_type: 'bearer', scope: 'read:user,user:email' });
    }
    const at = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    const user = tokens.get(at);
    if (url.pathname === '/user') {
      if (!user) return json(res, 401, { message: 'Bad credentials' });
      return json(res, 200, { id: user.github!.id, login: user.github!.login, name: user.name, email: null, avatar_url: `${ghBase}/avatars/${user.key}` });
    }
    if (url.pathname === '/user/emails') {
      if (!user) return json(res, 401, { message: 'Bad credentials' });
      return json(res, 200, [{ email: user.email, primary: true, verified: true, visibility: 'private' }]);
    }
    json(res, 404, { message: 'Not Found' });
  });
  ghBase = await listen(github);

  return {
    googleIssuer: issuer,
    githubUrl: ghBase,
    log,
    async authorize(authorizationUrl, user) {
      const u = new URL(authorizationUrl);
      const provider = u.origin === issuer ? 'google' : u.origin === ghBase ? 'github' : null;
      if (!provider) throw new Error(`authorization URL is not a stand-in: ${u.origin}`);
      const code = `code_${crypto.randomUUID()}`;
      codes.set(code, {
        user,
        provider,
        nonce: u.searchParams.get('nonce') ?? undefined,
        challenge: u.searchParams.get('code_challenge') ?? undefined,
        clientId: u.searchParams.get('client_id') ?? '',
        redirectUri: u.searchParams.get('redirect_uri') ?? '',
      });
      const cb = new URL(u.searchParams.get('redirect_uri') ?? '');
      cb.searchParams.set('code', code);
      cb.searchParams.set('state', u.searchParams.get('state') ?? '');
      return cb.toString();
    },
    async close() {
      await Promise.all([google, github].map((s) => new Promise<void>((r) => s.close(() => r()))));
    },
  };
}
