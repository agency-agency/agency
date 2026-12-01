import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { loadFixtureUsers, startMockGoogle, type MockGoogle } from '../src/index.ts';
import { CALLBACK, form, get, pickerHref, pkce } from './helpers.ts';

const users = loadFixtureUsers();
const ada = users.find((u) => u.key === 'ada')!;
const bram = users.find((u) => u.key === 'bram')!;

let g: MockGoogle;
beforeAll(async () => {
  g = await startMockGoogle();
});
afterAll(async () => {
  await g.stop();
});

function authorizeUrl(extra: Record<string, string> = {}) {
  const p = new URLSearchParams({
    client_id: 'mock-google',
    redirect_uri: CALLBACK,
    response_type: 'code',
    scope: 'openid email profile',
    state: 'st-123',
    nonce: 'n-456',
    ...extra,
  });
  return `${g.url}/authorize?${p}`;
}

async function codeFor(extra: Record<string, string> = {}) {
  const res = await get(authorizeUrl(extra));
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get('location')!);
  return loc;
}

async function exchange(code: string, extra: Record<string, string> = {}) {
  return get(`${g.url}/token`, form({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: 'mock-google', client_secret: 'mock', ...extra }));
}

describe('mock Google OIDC', () => {
  it('binds 127.0.0.1 and publishes a valid discovery document', async () => {
    expect(new URL(g.issuer).hostname).toBe('127.0.0.1');
    const res = await get(`${g.url}/.well-known/openid-configuration`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, string>;
    expect(doc.issuer).toBe(g.issuer);
    for (const k of ['jwks_uri', 'authorization_endpoint', 'token_endpoint', 'userinfo_endpoint']) {
      expect(typeof doc[k]).toBe('string');
      expect(new URL(doc[k]!).origin).toBe(g.issuer);
    }
    expect(doc.authorization_endpoint).toBe(`${g.issuer}/authorize`);
    const jwks = (await (await get(doc.jwks_uri!)).json()) as { keys: Array<Record<string, string>> };
    expect(jwks.keys.length).toBe(1);
    expect(jwks.keys[0]!.d).toBeUndefined(); // public half only
  });

  it('shows a picker with ada and bram when no user is selected; /pick?user=ada preselects ada', async () => {
    const res = await get(authorizeUrl());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-user="ada"');
    expect(html).toContain('data-user="bram"');
    const pick = await (await get(`${g.url}/pick?user=ada&${new URL(authorizeUrl()).searchParams}`)).text();
    expect(pick).toMatch(/data-user="ada"[^>]*aria-current="true"/);
    expect(pick).not.toMatch(/data-user="bram"[^>]*aria-current/);
  });

  it('full code flow with PKCE: id_token verifies against JWKS with sub, email, email_verified, name, picture and echoed nonce', async () => {
    const { verifier, challenge } = pkce();
    const picker = await (await get(authorizeUrl({ code_challenge: challenge, code_challenge_method: 'S256' }))).text();
    const href = pickerHref(picker, 'ada');
    const res = await get(new URL(href, g.url).toString());
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe(CALLBACK);
    expect(loc.searchParams.get('state')).toBe('st-123');
    const code = loc.searchParams.get('code')!;
    const tok = await exchange(code, { code_verifier: verifier });
    expect(tok.status).toBe(200);
    const body = (await tok.json()) as Record<string, string>;
    expect(body.token_type).toBe('Bearer');
    expect(body.scope).toBe('openid email profile');

    const jwks = createRemoteJWKSet(new URL(`${g.issuer}/jwks`));
    const { payload } = await jwtVerify(body.id_token!, jwks, { issuer: g.issuer, audience: 'mock-google' });
    expect(payload.sub).toBe(ada.google!.sub);
    expect(payload.email).toBe(ada.email);
    expect(payload.email_verified).toBe(true);
    expect(payload.name).toBe(ada.name);
    expect(typeof payload.picture).toBe('string');
    expect(payload.nonce).toBe('n-456');

    const ui = await get(`${g.url}/userinfo`, { headers: { authorization: `Bearer ${body.access_token}` } });
    expect(ui.status).toBe(200);
    expect(await ui.json()).toMatchObject({ sub: ada.google!.sub, email: ada.email, email_verified: true, name: ada.name });

    const pic = await get(payload.picture as string);
    expect(pic.headers.get('content-type')).toContain('image/svg+xml');
  });

  it('login_hint / user select non-interactively; ada and bram share an email but get different subjects', async () => {
    const a = (await codeFor({ login_hint: 'ada' })).searchParams.get('code')!;
    const b = (await codeFor({ user: 'bram' })).searchParams.get('code')!;
    const jwks = createRemoteJWKSet(new URL(`${g.issuer}/jwks`));
    const pa = (await jwtVerify(((await (await exchange(a)).json()) as { id_token: string }).id_token, jwks)).payload;
    const pb = (await jwtVerify(((await (await exchange(b)).json()) as { id_token: string }).id_token, jwks)).payload;
    expect(pa.email).toBe(pb.email);
    expect(pa.sub).toBe(ada.google!.sub);
    expect(pb.sub).toBe(bram.google!.sub);
    expect(pa.sub).not.toBe(pb.sub);
  });

  it('refuses a reused code, a wrong client_secret, a wrong redirect_uri and a bad PKCE verifier', async () => {
    const code = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    expect((await exchange(code)).status).toBe(200);
    const again = await exchange(code);
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: 'invalid_grant' });

    const c2 = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const bad = await exchange(c2, { client_secret: 'wrong' });
    expect(bad.status).toBe(401);
    expect(await bad.json()).toMatchObject({ error: 'invalid_client' });

    const c3 = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const mis = await exchange(c3, { redirect_uri: 'http://127.0.0.1:9/other' });
    expect(mis.status).toBe(400);

    const { challenge } = pkce();
    const c4 = (await codeFor({ user: 'ada', code_challenge: challenge, code_challenge_method: 'S256' })).searchParams.get('code')!;
    expect((await exchange(c4, { code_verifier: pkce().verifier })).status).toBe(400);
  });

  it('accepts client_secret_basic', async () => {
    const code = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const res = await get(`${g.url}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from('mock-google:mock').toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK }).toString(),
    });
    expect(res.status).toBe(200);
  });

  it('refuses unknown clients, non-loopback redirect URIs, unknown users, forged access tokens and other grant types', async () => {
    expect((await get(authorizeUrl({ client_id: 'someone-else', user: 'ada' }))).status).toBe(400);
    expect((await get(authorizeUrl({ redirect_uri: 'http://203.0.113.5/cb', user: 'ada' }))).status).toBe(400);
    expect((await get(authorizeUrl({ user: 'nobody' }))).status).toBe(400);
    const internal = await get(`${g.url}/__mock/authorize-issue?${new URL(authorizeUrl()).searchParams}`);
    expect(new URL(internal.headers.get('location')!).searchParams.get('code')).toBeNull();
    expect((await get(`${g.url}/userinfo`, { headers: { authorization: 'Bearer not-a-token' } })).status).toBe(401);
    const cc = await get(`${g.url}/token`, form({ grant_type: 'client_credentials', client_id: 'mock-google', client_secret: 'mock' }));
    expect(cc.status).toBe(400);
  });

  it('refresh_token grant keeps the same subject', async () => {
    const code = (await codeFor({ user: 'bram', access_type: 'offline' })).searchParams.get('code')!;
    const first = (await (await exchange(code)).json()) as { refresh_token: string };
    const res = await get(`${g.url}/token`, form({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: 'mock-google', client_secret: 'mock' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { access_token: string };
    const ui = await get(`${g.url}/userinfo`, { headers: { authorization: `Bearer ${body.access_token}` } });
    expect(((await ui.json()) as { sub: string }).sub).toBe(bram.google!.sub);
  });
});

describe('mock Google --fail scenarios', () => {
  it('wrong_state returns a state that does not match', async () => {
    g.setFail('wrong_state');
    try {
      const loc = await codeFor({ user: 'ada' });
      expect(loc.searchParams.get('state')).not.toBe('st-123');
    } finally {
      g.setFail(null);
    }
  });

  it('expired_code refuses an otherwise valid code', async () => {
    const code = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    g.setFail('expired_code');
    try {
      const res = await exchange(code);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_grant' });
    } finally {
      g.setFail(null);
    }
  });

  it('userinfo_500 makes /userinfo fail', async () => {
    const code = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
    const { access_token } = (await (await exchange(code)).json()) as { access_token: string };
    g.setFail('userinfo_500');
    try {
      expect((await get(`${g.url}/userinfo`, { headers: { authorization: `Bearer ${access_token}` } })).status).toBe(500);
    } finally {
      g.setFail(null);
    }
  });

  it('email_changed keeps the subject and changes the email', async () => {
    g.setFail('email_changed');
    try {
      const code = (await codeFor({ user: 'ada' })).searchParams.get('code')!;
      const { id_token } = (await (await exchange(code)).json()) as { id_token: string };
      const { payload } = await jwtVerify(id_token, createRemoteJWKSet(new URL(`${g.issuer}/jwks`)));
      expect(payload.sub).toBe(ada.google!.sub);
      expect(payload.email).not.toBe(ada.email);
      expect(String(payload.email)).toMatch(/@example\.invalid$/);
    } finally {
      g.setFail(null);
    }
  });

  it('autoPick skips the picker', async () => {
    g.setAutoPick('bram');
    try {
      const res = await get(authorizeUrl());
      expect(res.status).toBe(302);
    } finally {
      g.setAutoPick(null);
    }
  });
});

describe('loopback only', () => {
  it('refuses to bind a non-loopback host', async () => {
    await expect(startMockGoogle({ host: '0.0.0.0' })).rejects.toThrow(/loopback only/);
  });
});
