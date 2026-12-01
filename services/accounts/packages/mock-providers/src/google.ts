import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { decodeJwt } from 'jose';
import {
  Events,
  OAuth2Server,
  type MutableRedirectUri,
  type MutableResponse,
  type MutableToken,
  type TokenRequestIncomingMessage,
} from 'oauth2-mock-server';
import type { SyntheticUser } from '@cordis-accounts/contracts';
import { changedEmail, mangleState, type FailScenario } from './fail.ts';
import { assertLoopback, isLoopbackRedirect, urlFor } from './net.ts';
import { avatarSvg, errorPage, pickerPage } from './picker.ts';
import { findUser, loadFixtureUsers } from './users.ts';

export interface MockClient {
  clientId: string;
  clientSecret: string;
}

export interface MockGoogleOptions {
  port?: number;
  host?: string;
  users?: SyntheticUser[];
  client?: MockClient;
  fail?: FailScenario | null;
  /** Lifetime of an authorization code in seconds (default 600). */
  codeTtlSeconds?: number;
}

export interface MockGoogle {
  /** OIDC issuer (`iss` of every token), e.g. http://127.0.0.1:4810 */
  issuer: string;
  /** Base URL (same as issuer). Discovery at `${url}/.well-known/openid-configuration`. */
  url: string;
  port: number;
  client: MockClient;
  /** Change the active failure scenario at runtime (null clears it). */
  setFail(scenario: FailScenario | null): void;
  /** When set, `/authorize` without a `user`/`login_hint` selects this user instead of showing the picker. */
  setAutoPick(userKey: string | null): void;
  stop(): Promise<void>;
}

const INTERNAL_AUTHORIZE = '/__mock/authorize-issue';
const SELECTED = Symbol('cordis-accounts.selected-user');
type SelectedReq = IncomingMessage & { [SELECTED]?: SyntheticUser };

interface CodeRecord {
  user: SyntheticUser;
  clientId: string;
  redirectUri: string;
  scope: string;
  createdAt: number;
  used: boolean;
}

function readClientAuth(req: IncomingMessage, body: Record<string, unknown>): { id?: string; secret?: string } {
  const h = req.headers.authorization ?? '';
  if (/^basic /i.test(h)) {
    const raw = Buffer.from(h.slice(6).trim(), 'base64').toString('utf8');
    const i = raw.indexOf(':');
    if (i >= 0) return { id: decodeURIComponent(raw.slice(0, i)), secret: decodeURIComponent(raw.slice(i + 1)) };
  }
  return {
    id: typeof body.client_id === 'string' ? body.client_id : undefined,
    secret: typeof body.client_secret === 'string' ? body.client_secret : undefined,
  };
}

export function safeEqual(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function oauthError(res: MutableResponse, status: number, error: string, description: string): void {
  res.statusCode = status;
  res.body = { error, error_description: description };
}

function sendHtml(res: ServerResponse, status: number, html: string, type = 'text/html; charset=utf-8'): void {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-store');
  res.end(html);
}

/**
 * Mock Google OIDC issuer on oauth2-mock-server 9.3.0. The library provides discovery, JWKS, signing, nonce and PKCE;
 * this wrapper adds a synthetic-user picker, fixture-based claims, single-use expiring codes, client authentication,
 * opaque-to-the-client but tracked access tokens for /userinfo, and the --fail scenarios.
 */
export async function startMockGoogle(opts: MockGoogleOptions = {}): Promise<MockGoogle> {
  const host = opts.host ?? '127.0.0.1';
  assertLoopback(host);
  const users = (opts.users ?? loadFixtureUsers()).filter((u) => u.google !== null);
  const client = opts.client ?? { clientId: 'mock-google', clientSecret: 'mock' };
  const codeTtlMs = (opts.codeTtlSeconds ?? 600) * 1000;
  let fail: FailScenario | null = opts.fail ?? null;
  let autoPick: string | null = null;

  const codes = new Map<string, CodeRecord>();
  const accessTokens = new Map<string, { user: SyntheticUser; scope: string }>();
  const refreshTokens = new Map<string, { user: SyntheticUser; clientId: string; scope: string }>();

  const server = new OAuth2Server(undefined, undefined, { endpoints: { authorize: INTERNAL_AUTHORIZE } });
  await server.issuer.keys.generate('RS256'); // runtime test key; never stored
  const service = server.service;

  const email = (u: SyntheticUser) => (fail === 'email_changed' ? changedEmail(u.key) : u.email);
  const picture = (u: SyntheticUser) => u.avatarUrl ?? `${server.issuer.url}/avatar/${u.key}.svg`;
  const claims = (u: SyntheticUser) => ({
    sub: u.google!.sub,
    email: email(u),
    email_verified: true,
    name: u.name,
    picture: picture(u),
  });

  service.on(Events.BeforeWellKnownOpenIdConfiguration, (doc: MutableResponse) => {
    if (doc.body === '') return;
    const iss = server.issuer.url!;
    Object.assign(doc.body, {
      authorization_endpoint: `${iss}/authorize`,
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      scopes_supported: ['openid', 'email', 'profile'],
      claims_supported: ['iss', 'aud', 'exp', 'iat', 'sub', 'email', 'email_verified', 'name', 'picture', 'nonce'],
    });
  });

  // Picker / selection in front of the library's authorize handler.
  const authorize = (req: IncomingMessage & { query?: Record<string, unknown> }, res: ServerResponse, page: 'authorize' | 'pick') => {
    const url = new URL(req.url ?? '/', 'http://mock');
    const q = url.searchParams;
    const clientId = q.get('client_id');
    const redirectUri = q.get('redirect_uri') ?? '';
    if (page === 'authorize') {
      if (clientId !== client.clientId) return sendHtml(res, 400, errorPage('Error 401: invalid_client', 'The OAuth client was not found.'));
      if (!isLoopbackRedirect(redirectUri))
        return sendHtml(res, 400, errorPage('Error 400: redirect_uri_mismatch', 'redirect_uri must be a loopback URL.'));
    }
    const selector = q.get('user') ?? q.get('login_hint') ?? (page === 'authorize' ? autoPick : null);
    const user = findUser(users, selector);
    if (page === 'pick' || !user) {
      const params = new URLSearchParams(q);
      params.delete('user');
      const choices = users.map((u) => {
        const p = new URLSearchParams(params);
        p.set('user', u.key);
        return { user: u, label: `${u.email} · sub ${u.google!.sub}`, href: `/authorize?${p.toString()}` };
      });
      if (page === 'authorize' && selector) {
        return sendHtml(res, 400, errorPage('Unknown synthetic user', `No fixture user matches '${selector}'.`));
      }
      return sendHtml(res, 200, pickerPage({ title: 'Choose an account (mock Google)', provider: 'google', choices, preselect: q.get('user') ?? undefined }));
    }
    q.delete('user');
    req.url = `${INTERNAL_AUTHORIZE}?${q.toString()}`;
    (req as SelectedReq)[SELECTED] = user;
    service.requestHandler(req, res);
  };
  service.addRoute('GET', '/authorize', (req, res) => authorize(req, res, 'authorize'));
  service.addRoute('GET', '/pick', (req, res) => authorize(req, res, 'pick'));
  for (const u of users) {
    service.addRoute('GET', `/avatar/${u.key}.svg`, (_req, res) => sendHtml(res, 200, avatarSvg(u), 'image/svg+xml'));
  }

  service.on(Events.BeforeAuthorizeRedirect, (redirect: MutableRedirectUri, req: IncomingMessage) => {
    const user = (req as SelectedReq)[SELECTED];
    const sp = redirect.url.searchParams;
    const code = sp.get('code');
    if (!user) {
      // Someone hit the internal issue route directly: no selection, no code.
      sp.delete('code');
      sp.set('error', 'access_denied');
      return;
    }
    const q = new URL(req.url ?? '/', 'http://mock').searchParams;
    if (code) {
      codes.set(code, {
        user,
        clientId: q.get('client_id') ?? '',
        redirectUri: q.get('redirect_uri') ?? '',
        scope: q.get('scope') ?? 'openid',
        createdAt: Date.now(),
        used: false,
      });
    }
    const state = sp.get('state');
    if (fail === 'wrong_state' && state) sp.set('state', mangleState(state));
  });

  const userForTokenRequest = (body: Record<string, unknown>): { user: SyntheticUser; scope: string } | undefined => {
    if (body.grant_type === 'authorization_code' && typeof body.code === 'string') return codes.get(body.code);
    if (body.grant_type === 'refresh_token' && typeof body.refresh_token === 'string') return refreshTokens.get(body.refresh_token);
    return undefined;
  };

  service.on(Events.BeforeTokenSigning, (token: MutableToken, req: TokenRequestIncomingMessage) => {
    const found = userForTokenRequest(req.body as unknown as Record<string, unknown>);
    if (!found) return; // the response is replaced by an error in BeforeResponse
    const p = token.payload;
    if ('amr' in p) {
      // access token: carries only the subject, scope and a tracked jti
      const jti = randomUUID();
      Object.assign(p, { sub: found.user.google!.sub, scope: found.scope, jti });
      delete p.amr;
      accessTokens.set(jti, { user: found.user, scope: found.scope });
    } else {
      Object.assign(p, claims(found.user)); // id_token: aud and nonce already set by the library
    }
  });

  service.on(Events.BeforeResponse, (res: MutableResponse, req: TokenRequestIncomingMessage) => {
    const body = req.body as unknown as Record<string, unknown>;
    const auth = readClientAuth(req, body);
    if (auth.id !== client.clientId || !safeEqual(auth.secret, client.clientSecret)) {
      return oauthError(res, 401, 'invalid_client', 'The OAuth client was not found.');
    }
    if (body.grant_type === 'authorization_code') {
      const rec = typeof body.code === 'string' ? codes.get(body.code) : undefined;
      if (!rec || rec.used) return oauthError(res, 400, 'invalid_grant', 'Malformed auth code.');
      rec.used = true;
      if (fail === 'expired_code' || Date.now() - rec.createdAt > codeTtlMs) return oauthError(res, 400, 'invalid_grant', 'Bad Request');
      if (rec.clientId !== auth.id) return oauthError(res, 400, 'invalid_grant', 'Bad Request');
      if (rec.redirectUri !== body.redirect_uri) return oauthError(res, 400, 'redirect_uri_mismatch', 'Bad Request');
      if (res.body !== '') {
        res.body.scope = rec.scope;
        if (typeof res.body.refresh_token === 'string') refreshTokens.set(res.body.refresh_token, { user: rec.user, clientId: rec.clientId, scope: rec.scope });
      }
      return;
    }
    if (body.grant_type === 'refresh_token') {
      const rec = typeof body.refresh_token === 'string' ? refreshTokens.get(body.refresh_token) : undefined;
      if (!rec || rec.clientId !== auth.id) return oauthError(res, 400, 'invalid_grant', 'Token has been expired or revoked.');
      if (res.body !== '') {
        res.body.scope = rec.scope;
        delete res.body.refresh_token; // Google keeps the original refresh token
      }
      return;
    }
    return oauthError(res, 400, 'unsupported_grant_type', 'Invalid grant_type');
  });

  service.on(Events.BeforeUserinfo, (res: MutableResponse, req: IncomingMessage) => {
    if (fail === 'userinfo_500') {
      res.statusCode = 500;
      res.body = { error: 'internal_failure', error_description: 'mock userinfo_500 scenario' };
      return;
    }
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
    let rec: { user: SyntheticUser } | undefined;
    if (m) {
      try {
        const jti = decodeJwt(m[1]!.trim()).jti;
        rec = typeof jti === 'string' ? accessTokens.get(jti) : undefined;
      } catch {
        rec = undefined;
      }
    }
    if (!rec) {
      res.statusCode = 401;
      res.body = { error: 'invalid_token', error_description: 'Invalid Credentials' };
      return;
    }
    res.body = claims(rec.user);
  });

  await server.start(opts.port ?? 0, host);
  const port = server.address().port;
  server.issuer.url = urlFor(host, port);
  const issuer = server.issuer.url;

  return {
    issuer,
    url: issuer,
    port,
    client,
    setFail: (s) => {
      fail = s;
    },
    setAutoPick: (key) => {
      if (key !== null && !findUser(users, key)) throw new Error(`unknown synthetic user '${key}'`);
      autoPick = key;
    },
    stop: async () => {
      if (server.listening) await server.stop();
    },
  };
}
