// Option-shape tests for createAuthOptions / mockProviders.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { idPattern } from '@cordis-accounts/contracts';
import {
  createAuthOptions,
  generateId,
  isPlaceholderEmail,
  liveProviders,
  mockProviders,
  placeholderEmail,
  subjectOf,
  UNKNOWN_PROVIDER,
  type CreateAuthOptionsInput,
} from '../src/index.ts';

const SECRET = 'x'.repeat(32);
const cascade = async () => {};
const mocks = mockProviders({ googleIssuer: 'http://127.0.0.1:4810', githubUrl: 'http://127.0.0.1:4811/' });
const fakeDialect = { createAdapter() {}, createDriver() {}, createIntrospector() {}, createQueryCompiler() {} };
const base = (over: Partial<CreateAuthOptionsInput> = {}): CreateAuthOptionsInput => ({
  database: fakeDialect as unknown as CreateAuthOptionsInput['database'],
  baseURL: 'http://127.0.0.1:4800',
  secret: SECRET,
  providers: mocks,
  hooks: { beforeDelete: cascade },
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

  it('plugins: generic-oauth, device-authorization, bearer, open-api', () => {
    expect(o.plugins.map((p) => p.id)).toEqual(['generic-oauth', 'device-authorization', 'bearer', 'open-api']);
  });

  it('deleteUser is enabled with the injected beforeDelete cascade', () => {
    expect(o.user.deleteUser.enabled).toBe(true);
    expect(o.user.deleteUser.beforeDelete).toBe(cascade);
  });

  it('validateUserInfo admits google/github OAuth only', () => {
    const v = o.user.validateUserInfo;
    expect(v({ source: { method: 'oauth', oauth: { providerId: 'google' } } })).toBeUndefined();
    expect(v({ source: { method: 'oauth', oauth: { providerId: 'github' } } })).toBeUndefined();
    expect(v({ source: { method: 'oauth', oauth: { providerId: 'gitlab' } } })).toMatchObject({ error: UNKNOWN_PROVIDER });
    expect(v({ source: { method: 'email-password' } })).toMatchObject({ error: UNKNOWN_PROVIDER });
    expect(v({ source: { method: 'anonymous' } })).toMatchObject({ error: UNKNOWN_PROVIDER });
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
    expect(o.session).toEqual({ expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 });
    expect(o.emailAndPassword).toEqual({ enabled: false });
    expect(o.telemetry).toEqual({ enabled: false });
    expect(o.basePath).toBe('/api/auth');
    expect(o.baseURL).toBe('http://127.0.0.1:4800');
    expect(o.trustedOrigins).toEqual(['http://127.0.0.1:4800']);
  });

  it('mock mode: no social providers; live mode: built-in google/github with the identity mapping', () => {
    expect(o.socialProviders).toEqual({});
    const live = createAuthOptions(base({ providers: liveProviders({ CA_GOOGLE_CLIENT_ID: 'test-client-id', CA_GOOGLE_CLIENT_SECRET: 'test-secret', CA_GITHUB_CLIENT_ID: 'test-client-id', CA_GITHUB_CLIENT_SECRET: 'test-secret', CA_GOOGLE_SIGNIN: 'enabled' }) }));
    const sp = live.socialProviders as Record<string, { clientId: string; mapProfileToUser?: (p: object) => { email: string } }>;
    expect(Object.keys(sp).sort()).toEqual(['github', 'google']);
    expect(isPlaceholderEmail(sp.google.mapProfileToUser!({ sub: '100000000000000000001' }).email)).toBe(true);
    expect(isPlaceholderEmail(sp.github.mapProfileToUser!({ id: 4100001, login: 'ada-gh' }).email)).toBe(true);
  });

  it('always uses opaque email placeholders, even if an old caller passes userEmail', () => {
    const env = { CA_GOOGLE_CLIENT_ID: 'test-client-id', CA_GOOGLE_CLIENT_SECRET: 'test-secret', CA_GITHUB_CLIENT_ID: 'test-client-id', CA_GITHUB_CLIENT_SECRET: 'test-secret', CA_GOOGLE_SIGNIN: 'enabled' };
    const p = createAuthOptions(base({ ...({ userEmail: 'provider' } as object), providers: liveProviders(env) }));
    const sp = p.socialProviders as Record<string, { mapProfileToUser: (p: object) => { email: string } }>;
    expect(isPlaceholderEmail(sp.google.mapProfileToUser({ sub: 'fixture-sub' }).email)).toBe(true);
    expect(isPlaceholderEmail(sp.github.mapProfileToUser({ id: 4100001 }).email)).toBe(true);
  });

  it('refuses a short secret, a bad baseURL, a missing cascade, a foreign provider', () => {
    expect(() => createAuthOptions(base({ secret: 'short' }))).toThrow(/secret/);
    expect(() => createAuthOptions(base({ baseURL: 'ftp://127.0.0.1' }))).toThrow(/baseURL/);
    expect(() => createAuthOptions(base({ baseURL: 'not a url' }))).toThrow();
    expect(() => createAuthOptions(base({ hooks: {} as never }))).toThrow(/beforeDelete/);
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
      scopes: ['openid', 'email', 'profile'],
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
      scopes: ['read:user', 'user:email'],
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
