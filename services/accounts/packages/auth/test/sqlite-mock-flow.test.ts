// In-process Better Auth over node:sqlite (test only), built by createAuthOptions with
// mockProviders() pointed at loopback stand-ins. Proves /api/auth/ok, acct_/link_ ids, the
// subject rule (sub / numeric id), no email-match merge, explicit linking, unlink-last refusal,
// the link hook, no stored provider tokens and the Better Auth routes the service does not serve.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { SyntheticUsers, idPattern } from '@cordis-accounts/contracts';
import { mockProviders, isPlaceholderEmail } from '../src/index.ts';
import { call, Jar, makeAuth, startMiniProviders, type MiniProviders } from './helpers.ts';

const users = SyntheticUsers.parse(
  JSON.parse(readFileSync(new URL('../../contracts/fixtures/users.json', import.meta.url), 'utf8')),
).users;
const ada = users.find((u) => u.key === 'ada')!;
const bram = users.find((u) => u.key === 'bram')!;

let mocks: MiniProviders;
let ctx: Awaited<ReturnType<typeof makeAuth>>;
const h = (r: Request) => ctx.auth.handler(r);
/** onLink calls: [user id, provider, subject]. */
const linked: string[][] = [];

beforeAll(async () => {
  mocks = await startMiniProviders();
  ctx = await makeAuth(mockProviders({ googleIssuer: mocks.googleIssuer, githubUrl: mocks.githubUrl }), {
    onLink: async (userId, identity) => {
      linked.push([userId, identity.provider, identity.subject]);
    },
  });
});
afterAll(async () => {
  await mocks?.close();
});

type Row = Record<string, unknown>;
const rows = (sql: string, ...p: (string | number)[]) => ctx.db.prepare(sql).all(...p) as Row[];

async function signIn(jar: Jar, provider: 'google' | 'github', user: typeof ada, path = '/api/auth/sign-in/social', handler = h) {
  const body = path.endsWith('link-social') ? { provider, callbackURL: '/' } : { provider, callbackURL: '/' };
  const start = await call(handler, jar, path, { body });
  expect(start.status, await start.clone().text()).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const cb = await mocks.authorize(url, user);
  const res = await call(handler, jar, cb);
  return { authUrl: url, callbackUrl: cb, res };
}

describe('in-process Better Auth over node:sqlite with mock providers', () => {
  it('answers /api/auth/ok', async () => {
    const res = await call(h, new Jar(), '/api/auth/ok');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('does not serve an OpenAPI reference page', async () => {
    const res = await call(h, new Jar(), '/api/auth/reference');
    expect(res.status).toBe(404);
  });

  it("never serves Better Auth's error page: errors go to the sign-in page as a code, the caller's text unshown", async () => {
    const res = await call(h, new Jar(), '/api/auth/error?error=x&error_description=%3Cb%3Ecall%20this%20number%3C%2Fb%3E');
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect(to.origin + to.pathname).toBe('http://127.0.0.1:4800/signin');
    expect(to.searchParams.get('error')).toBe('x');
    expect(await res.text()).toBe('');
    // A callback whose state is unknown is refused the same way.
    const cb = await call(h, new Jar(), '/api/auth/callback/github?code=c&state=nope');
    expect(cb.status).toBe(302);
    expect(new URL(cb.headers.get('location')!).pathname).toBe('/signin');
  });

  const adaJar = new Jar();
  let adaId = '';

  it('signs ada in through mock Google: acct_ id, link_ row, subject = sub, placeholder email', async () => {
    const { authUrl, res } = await signIn(adaJar, 'google', ada);
    const a = new URL(authUrl);
    expect(a.origin).toBe(mocks.googleIssuer);
    expect(a.searchParams.get('code_challenge_method')).toBe('S256');
    expect(a.searchParams.get('nonce')).toBeTruthy();
    expect(a.searchParams.get('client_id')).toBe('mock-google');
    expect(res.status).toBe(302);
    const s = await call(h, adaJar, '/api/auth/get-session');
    const session = (await s.json()) as { user: { id: string; email: string; name: string } };
    adaId = session.user.id;
    expect(adaId).toMatch(idPattern('acct'));
    expect(session.user.name).toBe(ada.name);
    expect(isPlaceholderEmail(session.user.email)).toBe(true);
    const acc = rows('select id, providerId, accountId, userId from account');
    expect(acc).toEqual([{ id: expect.stringMatching(idPattern('link')), providerId: 'google', accountId: ada.google!.sub, userId: adaId }]);
    // Cookie prefix 'ca'.
    expect([...adaJar.cookies.keys()].some((k) => k.startsWith('ca.'))).toBe(true);
  });

  it('ada signing in with Google again lands on the same account with no new rows', async () => {
    const jar = new Jar();
    await signIn(jar, 'google', ada);
    const s = (await (await call(h, jar, '/api/auth/get-session')).json()) as { user: { id: string } };
    expect(s.user.id).toBe(adaId);
    expect(rows('select count(*) n from user')[0].n).toBe(1);
    expect(rows('select count(*) n from account')[0].n).toBe(1);
  });

  it('a repeated callback cannot create another account or link', async () => {
    const jar = new Jar();
    const { callbackUrl } = await signIn(jar, 'google', ada);
    await call(h, jar, callbackUrl); // state and code are single-use; replay may be refused
    expect(rows('select count(*) n from user')[0].n).toBe(1);
    expect(rows('select count(*) n from account')[0].n).toBe(1);
    expect((await (await call(h, jar, '/api/auth/get-session')).json() as { user: { id: string } }).user.id).toBe(adaId);
  });

  it('linking requires a signed-in session', async () => {
    const response = await call(h, new Jar(), '/api/auth/link-social', { body: { provider: 'github', callbackURL: '/' } });
    expect(response.status).toBe(401);
  });

  it('a link callback is refused if the session was signed out meanwhile', async () => {
    const jar = new Jar();
    await signIn(jar, 'google', ada);
    const start = await call(h, jar, '/api/auth/link-social', { body: { provider: 'github', callbackURL: '/' } });
    const authUrl = ((await start.json()) as { url: string }).url;
    const callbackUrl = await mocks.authorize(authUrl, ada);
    await call(h, jar, '/api/auth/sign-out', { body: {} });
    const response = await call(h, jar, callbackUrl);
    expect(response.headers.get('location')).toContain('error=');
    expect(rows('select count(*) n from account')[0].n).toBe(1);
  });

  let bramId = '';
  it('bram signs in with GitHub using the same email as ada and gets his own account (no email merge)', async () => {
    expect(bram.email).toBe(ada.email);
    const jar = new Jar();
    const { authUrl, res } = await signIn(jar, 'github', bram);
    const a = new URL(authUrl);
    expect(a.origin).toBe(mocks.githubUrl);
    expect(a.pathname).toBe('/login/oauth/authorize');
    expect(a.searchParams.get('code_challenge')).toBeNull(); // pkce false
    expect(res.status).toBe(302);
    const s = (await (await call(h, jar, '/api/auth/get-session')).json()) as { user: { id: string } };
    bramId = s.user.id;
    expect(bramId).toMatch(idPattern('acct'));
    expect(bramId).not.toBe(adaId);
    const acc = rows('select providerId, accountId from account where userId = ?', bramId);
    expect(acc).toEqual([{ providerId: 'github', accountId: String(bram.github!.id) }]);
  });

  it('ada links GitHub while signed in (subject = String(numeric id)); repeat is idempotent', async () => {
    const { res } = await signIn(adaJar, 'github', ada, '/api/auth/link-social');
    expect(res.status).toBe(302);
    expect(res.headers.get('location') ?? '').not.toContain('error');
    const acc = rows('select providerId, accountId from account where userId = ? order by providerId', adaId);
    expect(acc).toEqual([
      { providerId: 'github', accountId: String(ada.github!.id) },
      { providerId: 'google', accountId: ada.google!.sub },
    ]);
    await signIn(adaJar, 'github', ada, '/api/auth/link-social');
    expect(rows('select count(*) n from account where userId = ?', adaId)[0].n).toBe(2);
  });

  it("linking bram's GitHub identity to ada is refused (no merge), after onLink saw it", async () => {
    linked.length = 0;
    const { res } = await signIn(adaJar, 'github', bram, '/api/auth/link-social');
    expect(res.headers.get('location') ?? '').toMatch(/error=account_already_linked_to_different_user/);
    expect(rows('select userId from account where accountId = ?', String(bram.github!.id))).toEqual([{ userId: bramId }]);
    expect(linked).toEqual([[adaId, 'github', String(bram.github!.id)]]);
  });

  it('stores no provider access, refresh or ID token, on sign-in, repeat sign-in or link', () => {
    const tokens = rows('select accessToken, refreshToken, idToken, accessTokenExpiresAt, refreshTokenExpiresAt from account');
    expect(tokens.length).toBeGreaterThanOrEqual(3);
    for (const t of tokens) expect(t).toEqual({ accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null });
  });

  it('a session lasts 180 days from its last renewal', () => {
    const [s] = rows('select createdAt, expiresAt from session order by createdAt desc limit 1');
    const days = (Date.parse(String(s.expiresAt)) - Date.parse(String(s.createdAt))) / 86_400_000;
    expect(Math.round(days)).toBe(180);
  });

  it('unlink one of two is ok; unlinking the last is refused', async () => {
    // Better Auth 1.7.29 unlinks by its own account row id (our link_ id).
    const linkRowId = (p: string) => String(rows('select id from account where userId = ? and providerId = ?', adaId, p)[0]?.id);
    const ok = await call(h, adaJar, '/api/auth/unlink-account', { body: { accountId: linkRowId('github') } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const last = await call(h, adaJar, '/api/auth/unlink-account', { body: { accountId: linkRowId('google') } });
    expect(last.status).toBe(400);
    expect(((await last.json()) as { code: string }).code).toBe('FAILED_TO_UNLINK_LAST_ACCOUNT');
    expect(rows('select providerId from account where userId = ?', adaId)).toEqual([{ providerId: 'google' }]);
  });

  it('device code is admitted for cordis-host only', async () => {
    const good = await call(h, new Jar(), '/api/auth/device/code', { body: { client_id: 'cordis-host', scope: 'device' } });
    expect(good.status).toBe(200);
    const g = (await good.json()) as { user_code: string; verification_uri: string; interval: number; expires_in: number };
    expect(g.user_code.replace(/-/g, '')).toHaveLength(8);
    expect(g.verification_uri).toContain('/device');
    expect(g.interval).toBe(5);
    expect(g.expires_in).toBe(900);
    const bad = await call(h, new Jar(), '/api/auth/device/code', { body: { client_id: 'someone-else' } });
    expect(bad.status).toBe(400);
  });

  it("Better Auth's own deletion, session-list, session-revoke and provider-token routes are not served", async () => {
    for (const [path, body] of [
      ['/api/auth/delete-user', {}],
      ['/api/auth/revoke-session', { token: 'x' }],
      ['/api/auth/revoke-sessions', {}],
      ['/api/auth/revoke-other-sessions', {}],
      ['/api/auth/get-access-token', { providerId: 'google' }],
      ['/api/auth/refresh-token', { providerId: 'google' }],
    ] as const) {
      expect((await call(h, adaJar, path, { body })).status, path).toBe(404);
    }
    for (const path of ['/api/auth/list-sessions', '/api/auth/account-info']) expect((await call(h, adaJar, path)).status, path).toBe(404);
    expect(rows('select id from user order by id')).toEqual([{ id: adaId }, { id: bramId }].sort((a, b) => a.id.localeCompare(b.id)));
  });

  it('the stand-ins served every provider call (loopback only)', () => {
    expect(mocks.log).toContain('google POST /token');
    expect(mocks.log).toContain('github GET /user');
  });
});

it('unlinking the original provider prevents access to the old account and permits a fresh account', async () => {
  const local = await makeAuth(mockProviders({ googleIssuer: mocks.googleIssuer, githubUrl: mocks.githubUrl }));
  const handler = (r: Request) => local.auth.handler(r);
  try {
    const jar = new Jar();
    await signIn(jar, 'google', ada, '/api/auth/sign-in/social', handler);
    const original = await (await call(handler, jar, '/api/auth/get-session')).json() as { user: { id: string; email: string } };
    await signIn(jar, 'github', ada, '/api/auth/link-social', handler);
    const link = local.db.prepare('select id from account where providerId = ?').get('google') as { id: string };
    expect((await call(handler, jar, '/api/auth/unlink-account', { body: { accountId: link.id } })).status).toBe(200);

    const freshJar = new Jar();
    const { res } = await signIn(freshJar, 'google', ada, '/api/auth/sign-in/social', handler);
    expect(res.headers.get('location')).not.toContain('error=');
    const fresh = await (await call(handler, freshJar, '/api/auth/get-session')).json() as { user: { id: string; email: string } };
    expect(fresh.user.id).not.toBe(original.user.id);
    expect(fresh.user.email).not.toBe(original.user.email);
    expect(local.db.prepare('select providerId from account where userId = ?').all(original.user.id)).toEqual([{ providerId: 'github' }]);
    expect(local.db.prepare('select providerId from account where userId = ?').all(fresh.user.id)).toEqual([{ providerId: 'google' }]);
  } finally {
    local.db.close();
  }
});
