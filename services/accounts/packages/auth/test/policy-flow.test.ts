// createAuthOptions enforces the sign-in policy inside a real Better Auth flow
// (node:sqlite, loopback provider stand-ins from ./helpers.ts). Nothing leaves 127.0.0.1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { SyntheticUsers } from '@cordis-accounts/contracts';
import { mockProviders, parseSignInPolicy, type SignInPolicy } from '../src/index.ts';
import { call, Jar, makeAuth, startMiniProviders, type MiniProviders } from './helpers.ts';

const users = SyntheticUsers.parse(
  JSON.parse(readFileSync(new URL('../../contracts/fixtures/users.json', import.meta.url), 'utf8')),
).users;
const ada = users.find((u) => u.key === 'ada')!; // github 4100001, not on the list below
const bram = users.find((u) => u.key === 'bram')!; // github 4100002, on the list

let mocks: MiniProviders;
beforeAll(async () => {
  mocks = await startMiniProviders();
});
afterAll(async () => {
  await mocks?.close();
});

async function setup(policy: SignInPolicy) {
  const ctx = await makeAuth(mockProviders({ googleIssuer: mocks.googleIssuer, githubUrl: mocks.githubUrl }), undefined, { policy });
  const h = (r: Request) => ctx.auth.handler(r);
  const accounts = () => ctx.db.prepare('select providerId, accountId from account').all() as Array<{ providerId: string; accountId: string }>;
  const users = () => (ctx.db.prepare('select count(*) as n from user').get() as { n: number }).n;
  return { ctx, h, accounts, users };
}

async function oauth(h: (r: Request) => Promise<Response>, jar: Jar, provider: 'google' | 'github', user: typeof ada, path = '/api/auth/sign-in/social') {
  const start = await call(h, jar, path, { body: { provider, callbackURL: '/', errorCallbackURL: '/signin' } });
  expect(start.status, await start.clone().text()).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const res = await call(h, jar, await mocks.authorize(url, user));
  const session = (await (await call(h, jar, '/api/auth/get-session')).json()) as { user: { id: string } } | null;
  return { res, location: res.headers.get('location') ?? '', session };
}

describe('allow-list', () => {
  const policy = () => parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'github:4100002' }, 'mock');

  it('admits a listed GitHub identity', async () => {
    const { h, accounts } = await setup(policy());
    const r = await oauth(h, new Jar(), 'github', bram);
    expect(r.res.status).toBe(302);
    expect(r.location).toBe('/');
    expect(r.session?.user.id).toMatch(/^acct_/);
    expect(accounts()).toEqual([{ providerId: 'github', accountId: '4100002' }]);
  });

  it('refuses an unlisted GitHub identity before any user row exists, reporting not_invited', async () => {
    const { h, accounts, users } = await setup(policy());
    const r = await oauth(h, new Jar(), 'github', ada);
    expect(r.res.status).toBe(302);
    expect(r.location).toMatch(/^\/signin\?error=not_invited\b/);
    expect(r.session).toBeNull();
    expect(accounts()).toEqual([]);
    expect(users()).toBe(0);
  });

  it('refuses linking an unlisted identity to a listed account', async () => {
    const { h, accounts } = await setup(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'github:4100002', CA_GOOGLE_SIGNIN: 'enabled' }, 'mock'));
    const jar = new Jar();
    await oauth(h, jar, 'github', bram);
    await oauth(h, jar, 'google', bram, '/api/auth/link-social');
    expect(accounts()).toEqual([{ providerId: 'github', accountId: '4100002' }]);
  });

  it('open admits both people', async () => {
    const { h, accounts } = await setup(parseSignInPolicy({ CA_SIGNIN_ALLOWLIST: 'open' }, 'mock'));
    await oauth(h, new Jar(), 'github', ada);
    await oauth(h, new Jar(), 'github', bram);
    expect(accounts().map((a) => a.accountId).sort()).toEqual(['4100001', '4100002']);
  });
});

describe('Google waitlist', () => {
  it('refuses Google sign-in while it is on the waitlist; GitHub still works', async () => {
    const { h, accounts, users } = await setup(parseSignInPolicy({ CA_GOOGLE_SIGNIN: 'waitlist' }, 'mock'));
    const g = await oauth(h, new Jar(), 'google', ada).catch(() => null);
    // Either the start is refused outright or the callback is; no Google identity may land.
    if (g) expect(g.session).toBeNull();
    expect(accounts().filter((a) => a.providerId === 'google')).toEqual([]);
    const before = users();
    const gh = await oauth(h, new Jar(), 'github', ada);
    expect(gh.session?.user.id).toMatch(/^acct_/);
    expect(users()).toBe(before + 1);
  });
});
