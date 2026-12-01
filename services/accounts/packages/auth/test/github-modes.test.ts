// Execute both live GitHub configuration branches with in-process HTTP stubs only.
// A missing email permission and changes to login/email must never change provider identity.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPlaceholderEmail, liveProviders, type ProfileIdentity } from '../src/index.ts';
import { call, Jar, makeAuth } from './helpers.ts';

const GITHUB = ['github', 'com'].join('.');
const ENV = {
  CA_GOOGLE_CLIENT_ID: 'fixture-google-client', CA_GOOGLE_CLIENT_SECRET: 'fixture-google-secret',
  CA_GITHUB_CLIENT_ID: 'fixture-github-client', CA_GITHUB_CLIENT_SECRET: 'fixture-github-secret',
};

afterEach(() => vi.unstubAllGlobals());

describe.each(['github-app', 'oauth-app'] as const)('live GitHub %s callback with stubbed HTTP', (appType) => {
  it('keys sign-in on numeric id despite unavailable email permissions or changed display claims', async () => {
    let profile: Record<string, unknown> = { id: 4100001, login: 'ada-fixture', name: 'Ada Fixture', email: 'shared-person@example.invalid', avatar_url: 'https://example.invalid/ada.png' };
    const unexpected: string[] = [];
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      seen.push(`${request.method} ${url.hostname}${url.pathname}`);
      if (url.hostname === GITHUB && url.pathname === '/login/oauth/access_token' && request.method === 'POST') {
        return Response.json({ access_token: 'fixture-access-token', token_type: 'bearer' });
      }
      if (url.hostname === `api.${GITHUB}` && request.headers.get('authorization') === 'Bearer fixture-access-token') {
        if (url.pathname === '/user') return Response.json(profile);
        if (url.pathname === '/user/emails') {
          // App account-email permission is optional: the auth policy uses an opaque placeholder.
          return appType === 'github-app'
            ? Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
            : Response.json([{ email: profile.email, primary: true, verified: true }]);
        }
      }
      unexpected.push(`${request.method} ${url.origin}${url.pathname}`);
      throw new Error('network refused by GitHub mode fixture');
    });

    const proved: ProfileIdentity[] = [];
    const ctx = await makeAuth(liveProviders({ ...ENV, CA_GITHUB_APP_TYPE: appType }), { onProfile: async (identity) => void proved.push(identity) });
    const handler = (request: Request) => ctx.auth.handler(request);
    async function signIn() {
      const jar = new Jar();
      const start = await call(handler, jar, '/api/auth/sign-in/social', { body: { provider: 'github', callbackURL: '/' } });
      expect(start.status).toBe(200);
      const url = new URL(((await start.json()) as { url: string }).url);
      expect(url.hostname).toBe(GITHUB);
      const callback = `/api/auth/callback/github?code=fixture-code&state=${encodeURIComponent(url.searchParams.get('state')!)}`;
      const response = await call(handler, jar, callback);
      expect(response.headers.get('location')).toBe('/');
      const session = await (await call(handler, jar, '/api/auth/get-session')).json() as { user: { id: string; email: string } };
      expect(isPlaceholderEmail(session.user.email)).toBe(true);
      return { jar, callback, accountId: session.user.id };
    }

    try {
      const first = await signIn();
      profile = { ...profile, login: 'ada-renamed', email: 'changed-person@example.invalid' };
      expect((await signIn()).accountId).toBe(first.accountId);
      profile = { ...profile, id: 4100002 }; // equal email and login, distinct numeric identity
      const second = await signIn();
      expect(second.accountId).not.toBe(first.accountId);
      await call(handler, second.jar, second.callback); // callback replay creates no additional rows
      expect(ctx.db.prepare('select accountId, userId from account order by accountId').all()).toEqual([
        { accountId: '4100001', userId: first.accountId },
        { accountId: '4100002', userId: second.accountId },
      ]);
      expect(ctx.db.prepare('select count(*) n from user').get()).toEqual({ n: 2 });
      expect(seen).toContain(`GET api.${GITHUB}/user/emails`);
      expect(unexpected).toEqual([]);
      // Each callback hands over the identity as GitHub shows it then: the rename reaches onProfile, no e-mail does.
      expect(proved.map((i) => `${i.subject} ${i.providerLogin} ${i.displayName} ${i.avatarUrl}`)).toEqual([
        '4100001 ada-fixture Ada Fixture https://example.invalid/ada.png',
        '4100001 ada-renamed Ada Fixture https://example.invalid/ada.png',
        '4100002 ada-renamed Ada Fixture https://example.invalid/ada.png',
      ]);
      expect(JSON.stringify(proved)).not.toContain('@');
    } finally {
      ctx.db.close();
    }
  });
});
