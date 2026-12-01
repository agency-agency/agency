import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { createAdaptorServer } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import type { SyntheticUser } from '@cordis-accounts/contracts';
import { changedEmail, mangleState, type FailScenario } from './fail.ts';
import { safeEqual, type MockClient } from './google.ts';
import { assertLoopback, close, isLoopbackRedirect, listen, urlFor } from './net.ts';
import { avatarSvg, errorPage, pickerPage } from './picker.ts';
import { findUser, loadFixtureUsers } from './users.ts';

export interface MockGitHubOptions {
  port?: number;
  host?: string;
  users?: SyntheticUser[];
  client?: MockClient;
  fail?: FailScenario | null;
  /** Lifetime of an authorization code in seconds (GitHub: 10 minutes). */
  codeTtlSeconds?: number;
}

export interface MockGitHub {
  /** Base URL. OAuth at `${url}/login/oauth/{authorize,access_token}`, REST at `${url}/user`, `${url}/user/emails`. */
  url: string;
  port: number;
  client: MockClient;
  setFail(scenario: FailScenario | null): void;
  /** When set, `/login/oauth/authorize` without `user`/`login` selects this user instead of showing the picker. */
  setAutoPick(userKey: string | null): void;
  /** What `/user` shows for this user from now on (a rename on GitHub); the numeric id never changes. null restores the fixture. */
  setProfile(userKey: string, profile: MockGitHubProfile | null): void;
  stop(): Promise<void>;
}

export interface MockGitHubProfile {
  login?: string;
  name?: string;
  avatarUrl?: string;
}

interface CodeRecord {
  user: SyntheticUser;
  clientId: string;
  redirectUri: string;
  scope: string;
  challenge?: { value: string; method: string };
  createdAt: number;
  used: boolean;
}

const DOCS = 'https://docs.github.invalid/rest';

const token = (prefix: string) => `${prefix}_mock_${randomBytes(18).toString('base64url')}`;

/**
 * Hand-written mock of GitHub's OAuth web application flow and the two REST endpoints Better Auth's GitHub mapping
 * reads. Shapes follow GitHub's documentation: the token endpoint answers form-encoded unless `Accept: application/json`,
 * and reports errors with HTTP 200 plus an `error` field, as GitHub does.
 */
export async function startMockGitHub(opts: MockGitHubOptions = {}): Promise<MockGitHub> {
  const host = opts.host ?? '127.0.0.1';
  assertLoopback(host);
  const users = (opts.users ?? loadFixtureUsers()).filter((u) => u.github !== null);
  const client = opts.client ?? { clientId: 'mock-github', clientSecret: 'mock' };
  const codeTtlMs = (opts.codeTtlSeconds ?? 600) * 1000;
  let fail: FailScenario | null = opts.fail ?? null;
  let autoPick: string | null = null;
  let base = '';

  const codes = new Map<string, CodeRecord>();
  const tokens = new Map<string, { user: SyntheticUser; scope: string }>();

  const profiles = new Map<string, MockGitHubProfile>();
  const email = (u: SyntheticUser) => (fail === 'email_changed' ? changedEmail(u.key) : u.email);
  const avatar = (u: SyntheticUser) => profiles.get(u.key)?.avatarUrl ?? u.avatarUrl ?? `${base}/avatars/${u.github!.id}.svg`;
  const login = (u: SyntheticUser) => profiles.get(u.key)?.login ?? u.github!.login;

  const app = new Hono();

  app.get('/login/oauth/authorize', (c) => {
    const q = new URL(c.req.url).searchParams;
    const clientId = q.get('client_id');
    const redirectUri = q.get('redirect_uri') ?? '';
    if (clientId !== client.clientId) return c.html(errorPage('404', 'The OAuth application was not found.'), 404);
    if (!isLoopbackRedirect(redirectUri))
      return c.html(errorPage('Redirect URI mismatch', 'The redirect_uri must be a loopback URL for this mock.'), 400);
    const selector = q.get('user') ?? q.get('login') ?? autoPick;
    const user = findUser(users, selector);
    if (!user) {
      if (q.get('user') || q.get('login')) return c.html(errorPage('Unknown synthetic user', `No fixture user matches '${selector}'.`), 400);
      return c.html(renderPicker(q));
    }
    const code = randomBytes(10).toString('hex'); // GitHub codes are 20 hex chars
    const challenge = q.get('code_challenge');
    codes.set(code, {
      user,
      clientId,
      redirectUri,
      scope: q.get('scope') ?? '',
      challenge: challenge ? { value: challenge, method: q.get('code_challenge_method') ?? 'plain' } : undefined,
      createdAt: Date.now(),
      used: false,
    });
    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    const state = q.get('state');
    if (state) target.searchParams.set('state', fail === 'wrong_state' ? mangleState(state) : state);
    c.header('Cache-Control', 'no-store');
    return c.redirect(target.toString(), 302);
  });

  const renderPicker = (q: URLSearchParams, preselect?: string) => {
    const params = new URLSearchParams(q);
    params.delete('user');
    const choices = users.map((u) => {
      const p = new URLSearchParams(params);
      p.set('user', u.key);
      return { user: u, label: `@${u.github!.login} · id ${u.github!.id}`, href: `/login/oauth/authorize?${p.toString()}` };
    });
    return pickerPage({ title: 'Sign in to continue (mock GitHub)', provider: 'github', choices, preselect });
  };
  app.get('/pick', (c) => {
    const q = new URL(c.req.url).searchParams;
    return c.html(renderPicker(q, q.get('user') ?? undefined));
  });

  app.post('/login/oauth/access_token', async (c) => {
    const ct = c.req.header('content-type') ?? '';
    let body: Record<string, string> = {};
    if (ct.includes('application/json')) {
      const j = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      for (const [k, v] of Object.entries(j)) if (typeof v === 'string') body[k] = v;
    } else {
      body = Object.fromEntries(new URLSearchParams(await c.req.text()));
    }
    for (const [k, v] of new URL(c.req.url).searchParams) body[k] ??= v; // GitHub also accepts query parameters
    const basic = /^basic\s+(.+)$/i.exec(c.req.header('authorization') ?? '');
    if (basic) {
      const raw = Buffer.from(basic[1]!, 'base64').toString('utf8');
      const i = raw.indexOf(':');
      if (i >= 0) {
        body.client_id ??= decodeURIComponent(raw.slice(0, i));
        body.client_secret ??= decodeURIComponent(raw.slice(i + 1));
      }
    }
    const reply = (payload: Record<string, string>) => {
      c.header('Cache-Control', 'no-store');
      if ((c.req.header('accept') ?? '').includes('application/json')) return c.json(payload, 200);
      return c.body(new URLSearchParams(payload).toString(), 200, { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' });
    };
    const err = (error: string, description: string) =>
      reply({ error, error_description: description, error_uri: `${DOCS}/apps/troubleshooting-oauth-app-access-token-request-errors#${error.replace(/_/g, '-')}` });

    if (body.client_id !== client.clientId || !safeEqual(body.client_secret, client.clientSecret)) {
      return err('incorrect_client_credentials', 'The client_id and/or client_secret passed are incorrect.');
    }
    const rec = body.code ? codes.get(body.code) : undefined;
    if (!rec || rec.used || rec.clientId !== body.client_id) {
      return err('bad_verification_code', 'The code passed is incorrect or expired.');
    }
    rec.used = true;
    if (fail === 'expired_code' || Date.now() - rec.createdAt > codeTtlMs) {
      return err('bad_verification_code', 'The code passed is incorrect or expired.');
    }
    if (body.redirect_uri && body.redirect_uri !== rec.redirectUri) {
      return err('redirect_uri_mismatch', 'The redirect_uri MUST match the registered callback URL for this application.');
    }
    if (rec.challenge) {
      const v = body.code_verifier ?? '';
      const derived = rec.challenge.method === 'S256' ? createHash('sha256').update(v).digest('base64url') : v;
      if (!v || derived !== rec.challenge.value) return err('bad_verification_code', 'The code_verifier does not match the code_challenge.');
    }
    const accessToken = token('mockgho'); // deliberately not a real GitHub token prefix
    tokens.set(accessToken, { user: rec.user, scope: rec.scope });
    return reply({ access_token: accessToken, token_type: 'bearer', scope: rec.scope.split(/[\s,]+/).filter(Boolean).join(',') });
  });

  const authed = (c: Context) => {
    const m = /^(?:bearer|token)\s+(.+)$/i.exec(c.req.header('authorization') ?? '');
    return m ? tokens.get(m[1]!.trim()) : undefined;
  };
  const badCredentials = (c: Context) => c.json({ message: 'Bad credentials', documentation_url: DOCS, status: '401' }, 401);
  const serverError = (c: Context) => c.json({ message: 'Server Error (mock userinfo_500 scenario)' }, 500);
  const hasScope = (scope: string, wanted: string) => scope.split(/[\s,]+/).includes(wanted);

  app.get('/user', (c) => {
    const t = authed(c);
    if (!t) return badCredentials(c);
    if (fail === 'userinfo_500') return serverError(c);
    const u = t.user;
    c.header('X-OAuth-Scopes', t.scope.split(/[\s,]+/).filter(Boolean).join(', '));
    return c.json({
      login: login(u),
      id: u.github!.id,
      node_id: `U_mock${u.github!.id}`,
      avatar_url: avatar(u),
      url: `${base}/users/${login(u)}`,
      html_url: `${base}/${login(u)}`,
      type: 'User',
      site_admin: false,
      name: profiles.get(u.key)?.name ?? u.name,
      company: null,
      blog: '',
      location: null,
      email: fail === 'email_null' ? null : email(u),
      hireable: null,
      bio: null,
      public_repos: 0,
      followers: 0,
      following: 0,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-11-04T00:00:00Z',
    });
  });

  app.get('/user/emails', (c) => {
    const t = authed(c);
    if (!t) return badCredentials(c);
    if (fail === 'userinfo_500') return serverError(c);
    if (fail === 'emails_forbidden') return c.json({ message: 'Resource not accessible by integration', documentation_url: DOCS, status: '403' }, 403);
    if (!hasScope(t.scope, 'user:email') && !hasScope(t.scope, 'user')) return c.json({ message: 'Not Found', documentation_url: DOCS, status: '404' }, 404);
    return c.json([
      { email: email(t.user), primary: true, verified: true, visibility: fail === 'email_null' ? 'private' : 'public' },
      { email: `${t.user.github!.id}+${t.user.github!.login}@users.noreply.example.invalid`, primary: false, verified: true, visibility: null },
    ]);
  });

  for (const u of users) {
    app.get(`/avatars/${u.github!.id}.svg`, (c) => c.body(avatarSvg(u), 200, { 'Content-Type': 'image/svg+xml' }));
  }
  app.notFound((c) => c.json({ message: 'Not Found', documentation_url: DOCS, status: '404' }, 404));

  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  const port = await listen(server, opts.port ?? 0, host);
  base = urlFor(host, port);
  return {
    url: base,
    port,
    client,
    setFail: (s) => {
      fail = s;
    },
    setAutoPick: (key) => {
      if (key !== null && !findUser(users, key)) throw new Error(`unknown synthetic user '${key}'`);
      autoPick = key;
    },
    setProfile: (key, profile) => {
      const u = users.find((x) => x.key === key);
      if (!u) throw new Error(`unknown synthetic user '${key}'`);
      if (profile) profiles.set(u.key, { ...profile });
      else profiles.delete(u.key);
    },
    stop: () => close(server),
  };
}
