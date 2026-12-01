import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadFixtureUsers, startMockGitHub, type MockGitHub } from '../src/index.ts';
import { CALLBACK, form, get, pickerHref, pkce } from './helpers.ts';

const users = loadFixtureUsers();
const ada = users.find((u) => u.key === 'ada')!;
const bram = users.find((u) => u.key === 'bram')!;

let gh: MockGitHub;
beforeAll(async () => {
  gh = await startMockGitHub();
});
afterAll(async () => {
  await gh.stop();
});

const authorizeUrl = (extra: Record<string, string> = {}) =>
  `${gh.url}/login/oauth/authorize?${new URLSearchParams({ client_id: 'mock-github', redirect_uri: CALLBACK, scope: 'read:user user:email', state: 'gh-state', ...extra })}`;

async function codeFor(extra: Record<string, string> = {}) {
  const res = await get(authorizeUrl(extra));
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!);
}

async function exchange(code: string, extra: Record<string, string> = {}, accept = 'application/json') {
  return get(`${gh.url}/login/oauth/access_token`, {
    ...form({ client_id: 'mock-github', client_secret: 'mock', code, redirect_uri: CALLBACK, ...extra }),
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept },
  });
}

async function tokenFor(userKey: string) {
  const code = (await codeFor({ user: userKey })).searchParams.get('code')!;
  return ((await (await exchange(code)).json()) as { access_token: string }).access_token;
}

describe('mock GitHub OAuth 2 + REST', () => {
  it('binds 127.0.0.1', () => {
    expect(new URL(gh.url).hostname).toBe('127.0.0.1');
  });

  it('picker offers ada-gh and bram-gh; clicking ada-gh redirects with code and the same state', async () => {
    const res = await get(authorizeUrl());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('@ada-gh');
    expect(html).toContain('@bram-gh');
    const r = await get(new URL(pickerHref(html, 'ada'), gh.url).toString());
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe(CALLBACK);
    expect(loc.searchParams.get('state')).toBe('gh-state');
    expect(loc.searchParams.get('code')).toMatch(/^[0-9a-f]{20}$/);
    const pick = await (await get(`${gh.url}/pick?user=bram&${new URL(authorizeUrl()).searchParams}`)).text();
    expect(pick).toMatch(/data-user="bram"[^>]*aria-current="true"/);
  });

  it('token endpoint: JSON with Accept: application/json, form-encoded otherwise; JSON request bodies accepted', async () => {
    const c1 = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const j = await exchange(c1);
    expect(j.headers.get('content-type')).toContain('application/json');
    expect(await j.json()).toMatchObject({ token_type: 'bearer', scope: 'read:user,user:email' });

    const c2 = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const f = await exchange(c2, {}, '*/*');
    expect(f.headers.get('content-type')).toContain('application/x-www-form-urlencoded');
    expect(new URLSearchParams(await f.text()).get('access_token')).toBeTruthy();

    const c3 = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const jb = await get(`${gh.url}/login/oauth/access_token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ client_id: 'mock-github', client_secret: 'mock', code: c3 }),
    });
    expect(((await jb.json()) as { access_token?: string }).access_token).toBeTruthy();
  });

  it('rejects a reused code and a wrong client_secret (GitHub style: HTTP 200 + error)', async () => {
    const code = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    expect(((await (await exchange(code)).json()) as { access_token?: string }).access_token).toBeTruthy();
    const again = await exchange(code);
    expect(again.status).toBe(200);
    const body = (await again.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ error: 'bad_verification_code' });
    expect(body.access_token).toBeUndefined();

    const c2 = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const bad = (await (await exchange(c2, { client_secret: 'wrong' })).json()) as Record<string, unknown>;
    expect(bad).toMatchObject({ error: 'incorrect_client_credentials' });
    expect(bad.access_token).toBeUndefined();
    // client authentication is checked before the code is consumed, so the right client can still redeem it
    expect(((await (await exchange(c2)).json()) as { access_token?: string }).access_token).toBeTruthy();
  });

  it('checks redirect_uri and PKCE when used', async () => {
    const c1 = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    expect(await (await exchange(c1, { redirect_uri: 'http://127.0.0.1:9/other' })).json()).toMatchObject({ error: 'redirect_uri_mismatch' });
    const { verifier, challenge } = pkce();
    const c2 = (await codeFor({ user: 'ada', code_challenge: challenge, code_challenge_method: 'S256' })).searchParams.get('code')!;
    expect(await (await exchange(c2, { code_verifier: 'x'.repeat(43) })).json()).toMatchObject({ error: 'bad_verification_code' });
    const c3 = (await codeFor({ user: 'ada', code_challenge: challenge, code_challenge_method: 'S256' })).searchParams.get('code')!;
    expect(((await (await exchange(c3, { code_verifier: verifier })).json()) as { access_token?: string }).access_token).toBeTruthy();
  });

  it('/user returns numeric id, login, name, avatar_url, email; /user/emails lists the primary email', async () => {
    const t = await tokenFor('ada');
    const res = await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${t}`, accept: 'application/vnd.github+json' } });
    expect(res.status).toBe(200);
    const u = (await res.json()) as Record<string, unknown>;
    expect(u).toMatchObject({ id: ada.github!.id, login: ada.github!.login, name: ada.name, email: ada.email });
    expect(typeof u.id).toBe('number');
    expect(typeof u.avatar_url).toBe('string');
    const emails = (await (await get(`${gh.url}/user/emails`, { headers: { authorization: `token ${t}` } })).json()) as Array<Record<string, unknown>>;
    expect(emails.find((e) => e.primary)).toMatchObject({ email: ada.email, verified: true });
  });

  it('ada and bram share an email but are different GitHub identities; login= selects too', async () => {
    const ta = await tokenFor('ada');
    const code = (await codeFor({ login: 'bram-gh' })).searchParams.get('code')!;
    const tb = ((await (await exchange(code)).json()) as { access_token: string }).access_token;
    const ua = (await (await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${ta}` } })).json()) as Record<string, unknown>;
    const ub = (await (await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${tb}` } })).json()) as Record<string, unknown>;
    expect(ua.email).toBe(ub.email);
    expect(ua.id).toBe(ada.github!.id);
    expect(ub.id).toBe(bram.github!.id);
  });

  it('401 Bad credentials without a valid token; /user/emails 404 without user:email scope', async () => {
    expect((await get(`${gh.url}/user`)).status).toBe(401);
    expect((await get(`${gh.url}/user`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    const code = (await codeFor({ user: 'ada', scope: 'read:user' })).searchParams.get('code')!;
    const t = ((await (await exchange(code)).json()) as { access_token: string }).access_token;
    expect((await get(`${gh.url}/user/emails`, { headers: { authorization: `Bearer ${t}` } })).status).toBe(404);
  });

  it('refuses unknown client_id, non-loopback redirect_uri and unknown users at authorize', async () => {
    expect((await get(authorizeUrl({ client_id: 'other', user: 'ada' }))).status).toBe(404);
    expect((await get(authorizeUrl({ redirect_uri: 'http://203.0.113.5/cb', user: 'ada' }))).status).toBe(400);
    expect((await get(authorizeUrl({ user: 'nobody' }))).status).toBe(400);
  });
});

describe('mock GitHub --fail scenarios', () => {
  const withFail = async (s: Parameters<MockGitHub['setFail']>[0], fn: () => Promise<void>) => {
    gh.setFail(s);
    try {
      await fn();
    } finally {
      gh.setFail(null);
    }
  };

  it('wrong_state', () =>
    withFail('wrong_state', async () => {
      expect((await codeFor({ user: 'ada' })).searchParams.get('state')).not.toBe('gh-state');
    }));

  it('expired_code', async () => {
    const code = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    await withFail('expired_code', async () => {
      expect(await (await exchange(code)).json()).toMatchObject({ error: 'bad_verification_code' });
    });
  });

  it('userinfo_500', async () => {
    const t = await tokenFor('ada');
    await withFail('userinfo_500', async () => {
      expect((await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${t}` } })).status).toBe(500);
      expect((await get(`${gh.url}/user/emails`, { headers: { authorization: `Bearer ${t}` } })).status).toBe(500);
    });
  });

  it('email_changed keeps the numeric id and changes the email', async () => {
    const t = await tokenFor('ada');
    await withFail('email_changed', async () => {
      const u = (await (await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${t}` } })).json()) as Record<string, unknown>;
      expect(u.id).toBe(ada.github!.id);
      expect(u.email).not.toBe(ada.email);
      expect(String(u.email)).toMatch(/@example\.invalid$/);
    });
  });

  it('email_null: /user email is null, /user/emails still lists the primary', async () => {
    const t = await tokenFor('ada');
    await withFail('email_null', async () => {
      const u = (await (await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${t}` } })).json()) as Record<string, unknown>;
      expect(u.email).toBeNull();
      const emails = (await (await get(`${gh.url}/user/emails`, { headers: { authorization: `Bearer ${t}` } })).json()) as Array<Record<string, unknown>>;
      expect(emails.find((e) => e.primary)?.email).toBe(ada.email);
    });
  });

  it('emails_forbidden: /user/emails answers 403 as for a GitHub App without the e-mail permission; /user still answers', async () => {
    const t = await tokenFor('ada');
    await withFail('emails_forbidden', async () => {
      const r = await get(`${gh.url}/user/emails`, { headers: { authorization: `Bearer ${t}` } });
      expect(r.status).toBe(403);
      expect(await r.json()).toMatchObject({ message: 'Resource not accessible by integration' });
      expect((await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${t}` } })).status).toBe(200);
    });
  });

  it('setProfile renames a user on /user; the numeric id stays', async () => {
    const t = await tokenFor('ada');
    gh.setProfile('ada', { login: 'ada-renamed', name: 'Ada Renamed', avatarUrl: 'https://example.invalid/ada.png' });
    try {
      const u = (await (await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${t}` } })).json()) as Record<string, unknown>;
      expect(u).toMatchObject({ id: ada.github!.id, login: 'ada-renamed', name: 'Ada Renamed', avatar_url: 'https://example.invalid/ada.png' });
    } finally {
      gh.setProfile('ada', null);
    }
    const back = (await (await get(`${gh.url}/user`, { headers: { authorization: `Bearer ${t}` } })).json()) as Record<string, unknown>;
    expect(back).toMatchObject({ login: ada.github!.login, name: ada.name });
    expect(() => gh.setProfile('nobody', null)).toThrow();
  });

  it('autoPick skips the picker', async () => {
    gh.setAutoPick('ada');
    try {
      expect((await get(authorizeUrl())).status).toBe(302);
    } finally {
      gh.setAutoPick(null);
    }
  });

  it('refuses to bind a non-loopback host', async () => {
    await expect(startMockGitHub({ host: '0.0.0.0' })).rejects.toThrow(/loopback only/);
  });
});
