// Option-shape tests for createAuthOptions / mockProviders.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { idPattern } from '@cordis-accounts/contracts';
import {
  createAuthOptions,
  DISABLED_AUTH_PATHS,
  generateId,
  identityOf,
  isPlaceholderEmail,
  PENDING_IDENTITIES_MAX,
  PendingIdentities,
  liveProviders,
  mockProviders,
  placeholderEmail,
  subjectOf,
  UNKNOWN_PROVIDER,
  type CreateAuthOptionsInput,
} from '../src/index.ts';

const SECRET = 'x'.repeat(32);
const mocks = mockProviders({ googleIssuer: 'http://127.0.0.1:4810', githubUrl: 'http://127.0.0.1:4811/' });
const fakeDialect = { createAdapter() {}, createDriver() {}, createIntrospector() {}, createQueryCompiler() {} };
const base = (over: Partial<CreateAuthOptionsInput> = {}): CreateAuthOptionsInput => ({
  database: fakeDialect as unknown as CreateAuthOptionsInput['database'],
  baseURL: 'http://127.0.0.1:4800',
  secret: SECRET,
  providers: mocks,
  ...over,
});

describe('createAuthOptions', () => {
  const o = createAuthOptions(base());

  it('passes the database through untouched (any Kysely dialect / instance / D1 / DatabaseSync)', () => {
    expect(o.database).toBe(base().database);
    const kyselyLike = { db: {} as never, type: 'postgres' as const };
    expect(createAuthOptions(base({ database: kyselyLike })).database).toBe(kyselyLike);
  });

  it('account linking: explicit only, different emails allowed, last link kept, no trusted providers', () => {
    expect(o.account.accountLinking).toEqual({
      enabled: true,
      disableImplicitLinking: true,
      allowDifferentEmails: true,
      allowUnlinkingAll: false,
      trustedProviders: [],
    });
  });

  it('plugins: generic-oauth, device-authorization, bearer', () => {
    expect(o.plugins.map((p) => p.id)).toEqual(['generic-oauth', 'device-authorization', 'bearer']);
  });

  it("Better Auth's own deletion is off and its session-list/revoke and provider-token routes are disabled", () => {
    expect(o.user.deleteUser).toEqual({ enabled: false });
    expect(o.disabledPaths).toEqual([...DISABLED_AUTH_PATHS]);
    expect(DISABLED_AUTH_PATHS).toEqual(
      expect.arrayContaining(['/delete-user', '/delete-user/callback', '/list-sessions', '/revoke-session', '/revoke-sessions', '/revoke-other-sessions', '/get-access-token', '/refresh-token']),
    );
  });

  it('provider tokens are dropped before any account row is written or updated, keeping the caller hooks', async () => {
    const after = async () => {};
    const p = createAuthOptions(base({ hooks: { databaseHooks: { account: { create: { after } } } } }));
    const row = { userId: 'u', providerId: 'google', accountId: 's', accessToken: 'at', refreshToken: 'rt', idToken: 'it', accessTokenExpiresAt: new Date(), refreshTokenExpiresAt: new Date(), scope: 'openid' };
    const dropped = { accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null };
    const hooks = p.databaseHooks.account;
    expect(await hooks.create.before(row as never)).toEqual({ data: { ...row, ...dropped } });
    expect(await hooks.update.before({ accessToken: 'at2', idToken: 'it2' } as never)).toEqual({ data: dropped });
    expect((hooks.create as { after?: unknown }).after).toBe(after);
  });

  it('a link callback hands the proved identity and the linking user to onLink; a sign-in does not', async () => {
    const seen: unknown[] = [];
    const p = createAuthOptions(base({ hooks: { onLink: async (userId, identity) => void seen.push([userId, identity.provider, identity.subject]) } }));
    const v = p.user.validateUserInfo;
    const oauth = { providerId: 'github', profile: { id: 4100001, login: 'bram-gh' } };
    expect(await v({ user: { id: 'acct_x' }, source: { action: 'link-account', method: 'oauth', oauth } })).toBeUndefined();
    expect(await v({ user: { id: 'acct_x' }, source: { method: 'oauth', oauth } })).toBeUndefined();
    expect(seen).toEqual([['acct_x', 'github', '4100001']]);
  });

  it('validateUserInfo admits google/github OAuth only', async () => {
    const v = o.user.validateUserInfo;
    expect(await v({ source: { method: 'oauth', oauth: { providerId: 'google' } } })).toBeUndefined();
    expect(await v({ source: { method: 'oauth', oauth: { providerId: 'github' } } })).toBeUndefined();
    expect(await v({ source: { method: 'oauth', oauth: { providerId: 'gitlab' } } })).toMatchObject({ error: UNKNOWN_PROVIDER });
    expect(await v({ source: { method: 'email-password' } })).toMatchObject({ error: UNKNOWN_PROVIDER });
    expect(await v({ source: { method: 'anonymous' } })).toMatchObject({ error: UNKNOWN_PROVIDER });
  });

  it('acct_ ids for users, link_ ids for provider links, opaque ids otherwise', () => {
    expect(o.advanced.database.generateId).toBe(generateId);
    expect(generateId({ model: 'user' })).toMatch(idPattern('acct'));
    expect(generateId({ model: 'account' })).toMatch(idPattern('link'));
    const s = generateId({ model: 'session' });
    expect(s).toMatch(/^[a-z2-7]{32}$/);
    expect(generateId({ model: 'user' })).not.toBe(generateId({ model: 'user' }));
  });

  it('cookie prefix, session lifetime, no email/password, telemetry off, base path', () => {
    expect(o.advanced.cookiePrefix).toBe('ca');
    // Renewed once a day while used; lapses after 180 days unused; sensitive Better Auth routes need a 10-minute-old sign-in.
    expect(o.session).toEqual({ expiresIn: 60 * 60 * 24 * 180, updateAge: 60 * 60 * 24, freshAge: 600 });
    expect(o.advanced).not.toHaveProperty('ipAddress');
    expect(createAuthOptions(base({ ipAddressHeaders: ['cf-connecting-ip'] })).advanced.ipAddress).toEqual({ ipAddressHeaders: ['cf-connecting-ip'] });
    expect(o.emailAndPassword).toEqual({ enabled: false });
    expect(o.telemetry).toEqual({ enabled: false });
    expect(o.basePath).toBe('/api/auth');
    expect(o.baseURL).toBe('http://127.0.0.1:4800');
    expect(o.trustedOrigins).toEqual(['http://127.0.0.1:4800']);
  });

  it('mock mode: no social providers; live mode: built-in google/github with the identity mapping', async () => {
    expect(o.socialProviders).toEqual({});
    const live = createAuthOptions(base({ providers: liveProviders({ CA_GOOGLE_CLIENT_ID: 'test-client-id', CA_GOOGLE_CLIENT_SECRET: 'test-secret', CA_GITHUB_CLIENT_ID: 'test-client-id', CA_GITHUB_CLIENT_SECRET: 'test-secret' }) }));
    const sp = live.socialProviders as Record<string, { clientId: string; mapProfileToUser?: (p: object) => Promise<{ email: string }> }>;
    expect(Object.keys(sp).sort()).toEqual(['github', 'google']);
    expect(isPlaceholderEmail((await sp.google.mapProfileToUser!({ sub: '100000000000000000001' })).email)).toBe(true);
    expect(isPlaceholderEmail((await sp.github.mapProfileToUser!({ id: 4100001, login: 'ada-gh' })).email)).toBe(true);
  });

  it('always uses opaque email placeholders, even if an old caller passes userEmail', async () => {
    const env = { CA_GOOGLE_CLIENT_ID: 'test-client-id', CA_GOOGLE_CLIENT_SECRET: 'test-secret', CA_GITHUB_CLIENT_ID: 'test-client-id', CA_GITHUB_CLIENT_SECRET: 'test-secret' };
    const p = createAuthOptions(base({ ...({ userEmail: 'provider' } as object), providers: liveProviders(env) }));
    const sp = p.socialProviders as Record<string, { mapProfileToUser: (p: object) => Promise<{ email: string }> }>;
    expect(isPlaceholderEmail((await sp.google.mapProfileToUser({ sub: 'fixture-sub' })).email)).toBe(true);
    expect(isPlaceholderEmail((await sp.github.mapProfileToUser({ id: 4100001 })).email)).toBe(true);
  });

  it('refuses a short secret, a bad baseURL, a foreign provider', () => {
    expect(() => createAuthOptions(base({ secret: 'short' }))).toThrow(/secret/);
    expect(() => createAuthOptions(base({ baseURL: 'ftp://127.0.0.1' }))).toThrow(/baseURL/);
    expect(() => createAuthOptions(base({ baseURL: 'not a url' }))).toThrow();
    const foreign = { ...mocks, genericOAuth: [{ ...mocks.genericOAuth[0], providerId: 'gitlab' }] } as never;
    expect(() => createAuthOptions(base({ providers: foreign }))).toThrow(/not admitted/);
  });
});

describe('mockProviders', () => {
  const [google, github] = mocks.genericOAuth;

  it('google: discovery + verified id_token, PKCE, subject = sub', async () => {
    expect(google).toMatchObject({
      providerId: 'google',
      discoveryUrl: 'http://127.0.0.1:4810/.well-known/openid-configuration',
      clientId: 'mock-google',
      clientSecret: 'mock',
      scopes: ['openid', 'profile'],
      pkce: true,
      requireIdTokenVerification: true,
    });
    const payload = Buffer.from(JSON.stringify({ sub: '100000000000000000001', email: 'shared-person@example.invalid', name: 'Ada Fixture' })).toString('base64url');
    const idToken = `e30.${payload}.sig`;
    const info = await google.getUserInfo!({ idToken });
    expect(info).toMatchObject({ id: '100000000000000000001', sub: '100000000000000000001', name: 'Ada Fixture' });
    expect(google.accountSubject!({ tokens: { idToken }, profile: info! })).toBe('100000000000000000001');
    expect(await google.getUserInfo!({})).toBeNull();
  });

  it('github: explicit endpoints, pkce false, subject = String(numeric id)', () => {
    expect(github).toMatchObject({
      providerId: 'github',
      authorizationUrl: 'http://127.0.0.1:4811/login/oauth/authorize',
      tokenUrl: 'http://127.0.0.1:4811/login/oauth/access_token',
      userInfoUrl: 'http://127.0.0.1:4811/user',
      clientId: 'mock-github',
      clientSecret: 'mock',
      scopes: [],
      pkce: false,
    });
    expect(github.discoveryUrl).toBeUndefined();
    expect(github.accountSubject!({ tokens: {}, profile: { id: 4100001, login: 'ada-gh', emailVerified: false } })).toBe('4100001');
    expect(github.accountSubject!({ tokens: {}, profile: { id: '4100001', emailVerified: false } })).toBe('4100001');
    expect(github.accountSubject!({ tokens: {}, profile: { id: 'ada-gh', emailVerified: false } })).toBe('');
  });

  it('refuses non-http(s) URLs', () => {
    expect(() => mockProviders({ googleIssuer: 'file:///etc', githubUrl: 'http://127.0.0.1:1' })).toThrow();
  });
});

describe('identity helpers', () => {
  it('subjects are sub / numeric id, never email', () => {
    expect(subjectOf('google', { sub: '100000000000000000002', email: 'shared-person@example.invalid' })).toBe('100000000000000000002');
    expect(subjectOf('github', { id: 4100002, email: 'shared-person@example.invalid' })).toBe('4100002');
    expect(() => subjectOf('github', { login: 'bram-gh' })).toThrow();
    expect(() => subjectOf('google', { email: 'shared-person@example.invalid' })).toThrow();
  });

  it('identityOf reads the login, name and avatar a provider shows, and never an e-mail', () => {
    const github = { id: 4100001, login: 'ada-gh', name: 'Ada Fixture', avatar_url: 'https://example.invalid/a.png', email: 'shared-person@example.invalid' };
    expect(identityOf('github', github)).toEqual({ provider: 'github', subject: '4100001', displayName: 'Ada Fixture', avatarUrl: 'https://example.invalid/a.png', providerLogin: 'ada-gh' });
    // A GitHub user without a public name shows the login.
    expect(identityOf('github', { ...github, name: null })).toMatchObject({ displayName: 'ada-gh', providerLogin: 'ada-gh' });
    // The mocks' mapped user carries the avatar as `image`.
    expect(identityOf('github', { id: '4100001', login: 'ada-gh', name: 'Ada Fixture', image: 'http://127.0.0.1:4811/avatars/4100001.svg' }).avatarUrl).toBe('http://127.0.0.1:4811/avatars/4100001.svg');
    const google = { sub: '100000000000000000001', name: 'Ada Fixture', picture: 'https://example.invalid/g.png', email: 'shared-person@example.invalid', login: 'not-a-github-login' };
    expect(identityOf('google', google)).toEqual({ provider: 'google', subject: '100000000000000000001', displayName: 'Ada Fixture', avatarUrl: 'https://example.invalid/g.png' });
    // An avatar that is not a plain web address is left out.
    for (const picture of ['javascript:alert(1)', 'data:image/png;base64,AA', 'https://user:pw@example.invalid/g.png', 'not a url'])
      expect(identityOf('google', { ...google, picture }).avatarUrl, picture).toBeUndefined();
    expect(JSON.stringify(identityOf('github', github))).not.toContain('shared-person');
    expect(() => identityOf('github', { login: 'ada-gh' })).toThrow();
  });

  it('PendingIdentities hands each identity over once and holds at most PENDING_IDENTITIES_MAX', () => {
    const p = new PendingIdentities();
    const id = (n: number) => ({ provider: 'github' as const, subject: String(4100000 + n), displayName: `User ${n}` });
    p.hold(id(1));
    expect(p.take('github', '4100001')).toEqual(id(1));
    expect(p.take('github', '4100001')).toBeUndefined();
    expect(p.take('google', '4100001')).toBeUndefined();
    expect(PENDING_IDENTITIES_MAX).toBe(100);
    for (let n = 1; n <= PENDING_IDENTITIES_MAX + 1; n++) p.hold(id(n));
    expect(p.take('github', '4100001')).toBeUndefined(); // the oldest was dropped
    expect(p.take('github', '4100002')).toEqual(id(2));
    expect(p.take('github', String(4100000 + PENDING_IDENTITIES_MAX + 1))).toEqual(id(PENDING_IDENTITIES_MAX + 1));
  });

  it('placeholder emails differ per identity and are recognisable', () => {
    const a = placeholderEmail();
    const b = placeholderEmail();
    expect(a).not.toBe(b);
    expect(isPlaceholderEmail(a)).toBe(true);
    expect(isPlaceholderEmail('shared-person@example.invalid')).toBe(false);
  });
});

describe('runtime neutrality', () => {
  it('src imports no node:* module', () => {
    const dir = new URL('../src/', import.meta.url);
    for (const f of readdirSync(dir)) {
      const text = readFileSync(new URL(f, dir), 'utf8');
      expect(text, f).not.toMatch(/from\s+['"]node:|require\(['"]node:|process\.env/);
    }
  });
});
