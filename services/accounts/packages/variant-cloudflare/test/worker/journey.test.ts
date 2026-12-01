// The account journey against the Worker in workerd, with D1 and the Durable Object bound locally
// and the faithful mock Google/GitHub (packages/mock-providers) on 127.0.0.1. A mock provider proves
// the flow shape, not a live sign-in.
import { SELF } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Account, Device, PluginList, Session, TakeoverOffer } from '@cordis-accounts/contracts';
import { GIT_PLUGIN, LINUX_REPORT, REGISTRY_PLUGIN } from '@cordis-accounts/domain/conformance';
import type { Env } from '../../src/service.ts';
import { d1FailingOnce, freshDb, mockService, testEnv } from './helpers.ts';

const BASE = 'http://127.0.0.1:8787';
/** The fixture people's shared e-mail: no table may ever hold it. */
const FIXTURE_EMAIL = 'shared-person@example.invalid';

/** Every row of the tables that could hold an identity's details, as one string. */
async function storedRows(): Promise<string> {
  const out: unknown[] = [];
  for (const t of ['"user"', 'account', 'ca_accounts', 'ca_links', 'ca_events']) out.push((await testEnv.DB.prepare(`select * from ${t}`).all()).results);
  return JSON.stringify(out);
}

class Jar {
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

// Each test calls from its own client address, so the rate limits (keyed on it) count per test.
let clientIp = '';
let nextIp = 1;
beforeEach(() => {
  clientIp = `198.51.100.${nextIp++}`;
});

async function call(path: string, init: RequestInit & { jar?: Jar; bearer?: string; origin?: boolean } = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', clientIp);
  if (init.jar && init.jar.cookies.size) headers.set('cookie', init.jar.header());
  if (init.bearer) headers.set('authorization', `Bearer ${init.bearer}`);
  if (init.origin) headers.set('origin', BASE);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await SELF.fetch(path.startsWith('http') ? path : BASE + path, { ...init, headers, redirect: 'manual' });
  init.jar?.store(res);
  return res;
}

/** Browser sign-in (or link) through a mock provider: start, provider authorize (user preselected), callback. */
async function oauth(jar: Jar, provider: 'google' | 'github', user: string, mode: 'sign-in' | 'link' = 'sign-in') {
  const start = await call(mode === 'sign-in' ? '/api/auth/sign-in/social' : '/api/auth/link-social', {
    method: 'POST',
    jar,
    origin: true,
    body: JSON.stringify({ provider, callbackURL: `${BASE}/done` }),
  });
  expect(start.status, await start.clone().text()).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const authorize = new URL(url);
  expect(['127.0.0.1', 'localhost']).toContain(authorize.hostname); // the mock, never a real provider
  authorize.searchParams.set('user', user);
  const atProvider = await fetch(authorize, { redirect: 'manual' });
  expect(atProvider.status).toBe(302);
  const back = atProvider.headers.get('location')!;
  expect(back.startsWith(`${BASE}/api/auth/callback/${provider}`)).toBe(true);
  const cb = await call(back, { jar });
  expect(cb.status, await cb.clone().text()).toBe(302);
  expect(cb.headers.get('location')).toBe(`${BASE}/done`);
  return { response: cb, callbackURL: back };
}

/** A link through a mock provider that the service refuses; returns where it sent the browser. */
async function refusedLink(jar: Jar, provider: 'google' | 'github', user: string): Promise<string> {
  const start = await call('/api/auth/link-social', { method: 'POST', jar, origin: true, body: JSON.stringify({ provider, callbackURL: `${BASE}/done` }) });
  const authorize = new URL(((await start.json()) as { url: string }).url);
  authorize.searchParams.set('user', user);
  const back = (await fetch(authorize, { redirect: 'manual' })).headers.get('location')!;
  const cb = await call(back, { jar });
  expect(cb.status).toBe(302);
  return cb.headers.get('location') ?? '';
}

/** A device sign-in approved by `jar`, and the server registered with its credential. */
async function makeHost(jar: Jar): Promise<{ token: string; device: Device }> {
  const code = await json<{ device_code: string; user_code: string }>(await call('/api/auth/device/code', { method: 'POST', body: JSON.stringify({ client_id: 'cordis-host' }) }), 200);
  await json(await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, { jar }), 200);
  await json(await call('/api/auth/device/approve', { method: 'POST', jar, origin: true, body: JSON.stringify({ userCode: code.user_code }) }), 200);
  const tok = await json<{ access_token: string }>(await call('/api/auth/device/token', { method: 'POST', body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'cordis-host' }) }), 200);
  const device = Device.parse(await json(await call('/v1/devices/register', { method: 'POST', bearer: tok.access_token, body: JSON.stringify(LINUX_REPORT) }), 201));
  return { token: tok.access_token, device };
}

async function json<T>(res: Response, status: number): Promise<T> {
  const text = await res.text();
  expect(res.status, text).toBe(status);
  return JSON.parse(text) as T;
}

describe('journey on the cloudflare variant (workerd + D1 + DO, mock providers)', () => {
  const ada = new Jar();
  const bram = new Jar();
  let adaAccount: Account;
  let deviceToken = '';
  let device: Device;

  beforeAll(freshDb);

  it('ada signs in with mock GitHub: one opaque account, subject = numeric id, no email in /v1/me by default', async () => {
    const signed = await oauth(ada, 'github', 'ada');
    adaAccount = Account.parse(await json(await call('/v1/me', { jar: ada }), 200));
    expect(adaAccount.id).toMatch(/^acct_/);
    expect(adaAccount.links).toHaveLength(1);
    expect(adaAccount.links[0]).toMatchObject({ provider: 'github', subject: '4100001' });
    // A provider callback can be replayed by a browser retry. Its one-use code may be refused,
    // but the retry cannot create another account or provider link.
    expect((await call(signed.callbackURL, { jar: ada })).status).toBeLessThan(500);
    // signing in again creates nothing new
    await oauth(ada, 'github', 'ada');
    expect(Account.parse(await json(await call('/v1/me', { jar: ada }), 200)).id).toBe(adaAccount.id);
    expect((await testEnv.DB.prepare('select count(*) n from ca_accounts').first<{ n: number }>())?.n).toBe(1);
  });

  it('GitHub sign-in needs no e-mail permission: the mock refuses /user/emails, the login, name and avatar are stored, no e-mail is', async () => {
    // The global mocks run GitHub with `emails_forbidden`: /user/emails answers 403, as for a GitHub App without permissions.
    const avatar = `${testEnv.MOCK_GITHUB_URL}/avatars/4100001.svg`;
    expect(adaAccount.links[0]).toMatchObject({ providerLogin: 'ada-gh', displayName: 'Ada Fixture', avatarUrl: avatar });
    expect(adaAccount).toMatchObject({ displayName: 'Ada Fixture', avatarUrl: avatar });
    const rows = await storedRows();
    expect(rows).not.toContain(FIXTURE_EMAIL);
    expect(rows).toContain('ada-gh');
  });

  it('each sign-in refreshes the stored login, display name and avatar of that identity', async () => {
    // What a rename on GitHub leaves behind: stored details the provider no longer shows.
    await testEnv.DB.prepare(`update ca_links set data = json_set(data, '$.providerLogin', 'ada-old', '$.displayName', 'Ada Old', '$.avatarUrl', 'https://example.invalid/old.png')`).run();
    await testEnv.DB.prepare(`update ca_accounts set data = json_set(data, '$.displayName', 'Ada Old', '$.avatarUrl', 'https://example.invalid/old.png')`).run();
    expect(Account.parse(await json(await call('/v1/me', { jar: ada }), 200)).links[0].providerLogin).toBe('ada-old');
    await oauth(ada, 'github', 'ada');
    const me = Account.parse(await json(await call('/v1/me', { jar: ada }), 200));
    expect(me).toEqual({ ...adaAccount, links: [{ ...adaAccount.links[0], lastSeenAt: me.links[0].lastSeenAt }] });
    expect(me.links[0].lastSeenAt >= adaAccount.links[0].lastSeenAt).toBe(true);
  });

  it('bram signs in with mock Google (PKCE + verified id_token) using the same email and gets his own account', async () => {
    await oauth(bram, 'google', 'bram');
    const me = Account.parse(await json(await call('/v1/me', { jar: bram }), 200));
    expect(me.id).not.toBe(adaAccount.id);
    expect(me.links[0]).toMatchObject({ provider: 'google', subject: '100000000000000000002' });
  });

  it('does not authenticate a selected bearer credential through a browser cookie', async () => {
    for (const authorization of ['Bearer invalid.signature', 'Bearer\tinvalid', 'Bearer  invalid']) {
      const response = await call('/v1/sessions/revoke-others', {
        method: 'POST', jar: ada, body: '{}',
        headers: { authorization, origin: 'https://untrusted.example.invalid' },
      });
      expect(await json(response, 401)).toMatchObject({ error: 'unauthorized' });
    }
    const cookieOnly = await call('/v1/sessions/revoke-others', {
      method: 'POST', jar: ada, body: '{}',
      headers: { origin: 'https://untrusted.example.invalid' },
    });
    expect(await json(cookieOnly, 403)).toMatchObject({ error: 'csrf' });
  });

  it('bram links his GitHub identity; linking it is a domain link on the same account', async () => {
    await oauth(bram, 'github', 'bram', 'link');
    const links = await json<Array<{ provider: string; subject: string; providerLogin?: string }>>(await call('/v1/me/links', { jar: bram }), 200);
    expect(links.map((l) => `${l.provider}:${l.subject}`).sort()).toEqual(['github:4100002', 'google:100000000000000000002']);
    expect(links.find((l) => l.provider === 'github')).toMatchObject({ providerLogin: 'bram-gh', displayName: 'Bram Fixture' });
    expect(await storedRows()).not.toContain(FIXTURE_EMAIL);
  });

  it('linking requires an authenticated browser, and the final provider cannot be unlinked', async () => {
    const unsigned = await call('/api/auth/link-social', { method: 'POST', origin: true, body: JSON.stringify({ provider: 'google', callbackURL: `${BASE}/done` }) });
    expect(unsigned.status).toBe(401);
    const refused = await call(`/v1/me/links/${adaAccount.links[0].id}/unlink`, { method: 'POST', jar: ada, origin: true });
    expect(await json(refused, 409)).toMatchObject({ error: 'last_link' });
  });

  it('device authorization: code for cordis-host, browser approves, token poll, device session registers', async () => {
    const code = await json<{ device_code: string; user_code: string; expires_in: number; verification_uri_complete: string }>(
      await call('/api/auth/device/code', {
        method: 'POST',
        body: JSON.stringify({ client_id: 'cordis-host', hostname: 'build-box' }),
        headers: { 'cf-connecting-ip': '203.0.113.5' },
        cf: { city: 'Utrecht', region: 'Utrecht', country: 'NL' },
      } as RequestInit),
      200,
    );
    expect(code.expires_in).toBe(900);
    expect(new URL(code.verification_uri_complete).searchParams.get('user_code')).toBe(code.user_code);
    // the signed-in browser claims the user code (verification page), then approves it
    const claim = await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, { jar: ada });
    expect(claim.status, await claim.clone().text()).toBe(200);
    // The approver sees the host name the server sent, the address Cloudflare saw, its rough location, and when.
    const shown = (await claim.json()) as { request: { hostname: string; ip: string; location: unknown; requestedAt: string } };
    expect(shown.request).toMatchObject({ hostname: 'build-box', ip: '203.0.113.5', location: { city: 'Utrecht', region: 'Utrecht', country: 'NL' } });
    expect(Date.now() - Date.parse(shown.request.requestedAt)).toBeLessThan(60_000);
    const approve = await call('/api/auth/device/approve', { method: 'POST', jar: ada, origin: true, body: JSON.stringify({ userCode: code.user_code }) });
    expect(approve.status, await approve.clone().text()).toBe(200);
    const tok = await json<{ access_token: string }>(
      await call('/api/auth/device/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'cordis-host' }),
      }),
      200,
    );
    deviceToken = tok.access_token;
    expect(deviceToken.length).toBeGreaterThan(10);
    expect((await testEnv.DB.prepare(`select count(*) n from verification where identifier like 'device-%'`).first<{ n: number }>())?.n).toBe(0);

    // a browser cookie session may not register a device
    const refused = await call('/v1/devices/register', { method: 'POST', jar: ada, origin: true, body: JSON.stringify(LINUX_REPORT) });
    expect(await json(refused, 403)).toMatchObject({ error: 'device_session_required' });

    device = Device.parse(await json(await call('/v1/devices/register', { method: 'POST', bearer: deviceToken, body: JSON.stringify(LINUX_REPORT) }), 201));
    expect(device.accountId).toBe(adaAccount.id);
    const sessions = (await json<unknown[]>(await call('/v1/sessions', { jar: ada }), 200)).map((s) => Session.parse(s));
    // ada's three GitHub sign-ins above each left a browser session.
    expect(sessions.map((s) => s.kind).sort()).toEqual(['browser', 'browser', 'browser', 'device']);
  });

  it('a device code asked with no Cloudflare metadata and no client address: the approver is told nothing of where it came from', async () => {
    const code = await json<{ user_code: string }>(
      await call('/api/auth/device/code', { method: 'POST', body: JSON.stringify({ client_id: 'cordis-host', hostname: 'quiet-box' }), headers: { 'cf-connecting-ip': '' }, cf: {} } as RequestInit),
      200,
    );
    const shown = await json<{ request: { hostname: string; ip: unknown; location: unknown } }>(await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, { jar: ada }), 200);
    expect(shown.request).toMatchObject({ hostname: 'quiet-box', ip: null, location: null });
    expect((await call('/api/auth/device/deny', { method: 'POST', jar: ada, origin: true, body: JSON.stringify({ userCode: code.user_code }) })).status).toBe(200);
  });

  it("the server's credential cannot approve another device, link a sign-in, delete the account or end other sessions", async () => {
    const other = await json<{ user_code: string }>(await call('/api/auth/device/code', { method: 'POST', body: JSON.stringify({ client_id: 'cordis-host' }) }), 200);
    const tries: Array<[string, string, unknown?]> = [
      ['GET', `/api/auth/device?user_code=${other.user_code}`],
      ['POST', '/api/auth/device/approve', { userCode: other.user_code }],
      ['POST', '/api/auth/link-social', { provider: 'google', callbackURL: `${BASE}/done` }],
      ['POST', '/api/auth/revoke-other-sessions', {}],
      ['DELETE', '/v1/me'],
      ['POST', '/v1/sessions/revoke-others', { includeDevices: true }],
    ];
    for (const [method, path, body] of tries) {
      const r = await call(path, { method, bearer: deviceToken, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      expect(await json(r, 403), `${method} ${path}`).toEqual({ error: 'browser_session_required' });
    }
    expect(await testEnv.DB.prepare('select status, "userId" from "deviceCode" where "userCode" = ?').bind(other.user_code).first()).toEqual({ status: 'pending', userId: null });
    expect(Account.parse(await json(await call('/v1/me', { bearer: deviceToken }), 200)).id).toBe(adaAccount.id);
  });

  it('a used server credential renews itself, and the session list keeps it past its first expiry date', async () => {
    const row = await testEnv.DB.prepare('select id from session where token = ?').bind(deviceToken.split('.')[0]).first<{ id: string }>();
    // As if last renewed 179 days ago, a day before the 180-day lapse: the next use renews it.
    const old = new Date(Date.now() + 86_400_000 - 3_600_000).toISOString();
    await testEnv.DB.prepare('update session set "expiresAt" = ? where id = ?').bind(old, row!.id).run();
    await testEnv.DB.prepare(`update ca_sessions set data = json_set(data, '$.expiresAt', ?) where id = ?`).bind(old, row!.id).run();
    await json(await call('/v1/me', { bearer: deviceToken }), 200);
    const renewed = await testEnv.DB.prepare('select "expiresAt" e from session where id = ?').bind(row!.id).first<{ e: string }>();
    expect(Math.round((Date.parse(renewed!.e) - Date.now()) / 86_400_000)).toBe(180);
    const listed = (await json<unknown[]>(await call('/v1/sessions', { jar: ada }), 200)).map((x) => Session.parse(x)).find((x) => x.id === row!.id)!;
    expect(Date.parse(listed.expiresAt)).toBe(Date.parse(renewed!.e));
  });

  it('the plugin list through the Worker: the device writes over the revision it read, the browser reads', async () => {
    const put = (plugins: unknown[], ifMatch: string) =>
      call('/v1/plugins', { method: 'PUT', bearer: deviceToken, headers: { 'if-match': ifMatch }, body: JSON.stringify({ plugins }) });
    const empty = await call('/v1/plugins', { bearer: deviceToken });
    expect(empty.headers.get('etag')).toBe('"0"');
    expect(await json(empty, 200)).toEqual({ revision: 0, plugins: [] });
    const written = await put([REGISTRY_PLUGIN, GIT_PLUGIN], '"0"');
    expect(written.headers.get('etag')).toBe('"1"');
    expect(PluginList.parse(await json(written, 200))).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN] });
    expect(await json(await put([], '"0"'), 412)).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN] });
    expect(await json(await call('/v1/plugins', { method: 'PUT', bearer: deviceToken, body: JSON.stringify({ plugins: [] }) }), 428)).toEqual({ error: 'precondition_required' });
    expect(await json(await call('/v1/plugins', { jar: ada }), 200)).toEqual({ revision: 1, plugins: [REGISTRY_PLUGIN, GIT_PLUGIN] });
    expect(await json(await call('/v1/plugins', { method: 'PUT', jar: ada, origin: true, headers: { 'if-match': '"1"' }, body: JSON.stringify({ plugins: [] }) }), 403)).toEqual({ error: 'device_session_required' });
    expect(await json(await call('/v1/plugins', { jar: bram }), 200)).toEqual({ revision: 0, plugins: [] });
  });

  it('cross-user: bram cannot read, list or revoke anything of ada (foreign ids are not_found)', async () => {
    expect(await json(await call('/v1/devices', { jar: bram }), 200)).toEqual([]);
    expect(await json(await call(`/v1/devices/${device.id}/revoke`, { method: 'POST', jar: bram, origin: true }), 404)).toMatchObject({ error: 'not_found' });
    // cookie writes without a trusted Origin are refused
    expect(await json(await call(`/v1/devices/${device.id}/revoke`, { method: 'POST', jar: ada }), 403)).toMatchObject({ error: 'csrf' });
  });

  it('revoking a device through its session preserves device_revoked across Worker compositions', async () => {
    const sessions = await json<Array<{ id: string; kind: string }>>(await call('/v1/sessions', { jar: ada }), 200);
    const session = sessions.find((s) => s.kind === 'device')!;
    await json(await call(`/v1/sessions/${session.id}`, { method: 'DELETE', jar: ada, origin: true }), 200);
    expect(await json(await call(`/v1/devices/${device.id}/heartbeat`, { method: 'POST', bearer: deviceToken, body: '{}' }), 401)).toEqual({ error: 'device_revoked' });
    const revoked = await testEnv.DB.prepare('select token_hash from ca_revoked_tokens').all<{ token_hash: string }>();
    expect(revoked.results).toHaveLength(1);
    expect(revoked.results[0].token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(revoked.results[0].token_hash).not.toBe(deviceToken);
  });

  it('Better Auth sign-out revokes a device in the domain and preserves its precise error', async () => {
    const code = await json<{ device_code: string; user_code: string }>(await call('/api/auth/device/code', { method: 'POST', body: JSON.stringify({ client_id: 'cordis-host' }) }), 200);
    await json(await call(`/api/auth/device?user_code=${encodeURIComponent(code.user_code)}`, { jar: ada }), 200);
    await json(await call('/api/auth/device/approve', { method: 'POST', jar: ada, origin: true, body: JSON.stringify({ userCode: code.user_code }) }), 200);
    const token = await json<{ access_token: string }>(await call('/api/auth/device/token', { method: 'POST', body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'cordis-host' }) }), 200);
    const second = Device.parse(await json(await call('/v1/devices/register', { method: 'POST', bearer: token.access_token, body: JSON.stringify(LINUX_REPORT) }), 201));
    await json(await call('/api/auth/sign-out', { method: 'POST', bearer: token.access_token, origin: true, body: '{}' }), 200);
    expect(await json(await call(`/v1/devices/${second.id}/heartbeat`, { method: 'POST', bearer: token.access_token, body: '{}' }), 401)).toEqual({ error: 'device_revoked' });
  });

  it('account deletion cascades through D1 and Better Auth; bram is untouched; signing in again starts over', async () => {
    // A code ada opened but did not approve yet: bound to her, its details kept.
    const opened = await json<{ user_code: string }>(await call('/api/auth/device/code', { method: 'POST', body: JSON.stringify({ client_id: 'cordis-host', hostname: 'later-box' }) }), 200);
    await json(await call(`/api/auth/device?user_code=${opened.user_code}`, { jar: ada }), 200);
    const codeRecord = `select count(*) n from verification where identifier like 'device-code:%' and value = ?`;
    expect((await testEnv.DB.prepare(codeRecord).bind(opened.user_code).first<{ n: number }>())?.n).toBe(1);
    const del = await json<{ ok: boolean; devices: number; links: number }>(
      await call('/v1/me', { method: 'DELETE', jar: ada, origin: true }),
      200,
    );
    expect(del).toMatchObject({ ok: true, devices: 2, links: 1 });
    expect((await call('/v1/me', { bearer: deviceToken })).status).toBe(401);
    expect((await call('/v1/me', { jar: ada })).status).toBe(401);
    const users = await testEnv.DB.prepare('select count(*) n from "user"').first<{ n: number }>();
    expect(users?.n).toBe(1); // bram only
    const count = async (q: string, ...v: string[]) => (await testEnv.DB.prepare(q).bind(...v).first<{ n: number }>())?.n;
    expect(await count('select count(*) n from ca_plugin_lists where account_id = ?', adaAccount.id)).toBe(0);
    // Everything of the account went: its events, its sessions' revoked-token rows, its device codes and their details.
    expect(await count('select count(*) n from ca_events where account_id = ?', adaAccount.id)).toBe(0);
    expect(await count('select count(*) n from ca_revoked_tokens')).toBe(0);
    expect(await count('select count(*) n from verification where identifier = ?', `device-request:${opened.user_code}`)).toBe(0);
    expect(await count(codeRecord, opened.user_code)).toBe(0);
    expect(await count(`select count(*) n from verification where identifier like 'takeover:%'`)).toBe(0);
    expect(await count('select count(*) n from "deviceCode" where "userId" is not null')).toBe(0);
    expect(await count('select count(*) n from ca_events where account_id != ?', adaAccount.id)).toBeGreaterThan(0); // bram's stay
    expect(Account.parse(await json(await call('/v1/me', { jar: bram }), 200)).links).toHaveLength(2);

    const again = new Jar();
    await oauth(again, 'github', 'ada');
    const fresh = Account.parse(await json(await call('/v1/me', { jar: again }), 200));
    expect(fresh.id).not.toBe(adaAccount.id);
  });

  it('unlink removes the auth provider row: that provider can never return to the original account', async () => {
    const original = Account.parse(await json(await call('/v1/me', { jar: bram }), 200));
    const github = original.links.find((link) => link.provider === 'github')!;
    await json(await call(`/v1/me/links/${github.id}/unlink`, { method: 'POST', jar: bram, origin: true }), 200);
    expect(await testEnv.DB.prepare('select id from account where "providerId" = ? and "accountId" = ?').bind('github', github.subject).first()).toBeNull();
    const separate = new Jar();
    await oauth(separate, 'github', 'bram');
    expect(Account.parse(await json(await call('/v1/me', { jar: separate }), 200)).id).not.toBe(original.id);
    expect(Account.parse(await json(await call('/v1/me', { jar: bram }), 200)).links.map((link) => link.provider)).toEqual(['google']);
  });

  it('takeover: a link proving a sign-in held by an account with a server is refused with a plain reason', async () => {
    // `again` (ada's GitHub, signed in after the deletion above) gets a server.
    const holder = new Jar();
    await oauth(holder, 'github', 'ada');
    const holderId = Account.parse(await json(await call('/v1/me', { jar: holder }), 200)).id;
    await makeHost(holder);
    expect(await refusedLink(bram, 'github', 'ada')).toContain('error=account_already_linked_to_different_user');
    const offer = TakeoverOffer.parse(await json(await call('/v1/me/takeover', { jar: bram }), 200));
    expect(offer).toMatchObject({ refusal: 'account_not_empty', account: { id: holderId, devices: 1, plugins: 0 } });
    expect(await json(await call('/v1/me/takeover', { method: 'POST', jar: bram, origin: true }), 409)).toEqual({ error: 'account_not_empty', plugins: 0, devices: 1 });
    expect(Account.parse(await json(await call('/v1/me', { jar: holder }), 200)).id).toBe(holderId);
    expect(Account.parse(await json(await call('/v1/me', { jar: bram }), 200)).links.map((l) => l.provider)).toEqual(['google']);
  });

  it('takeover: confirming deletes the empty account that holds the sign-in and attaches it here', async () => {
    // Bram's GitHub now signs in to a separate, empty account (see the unlink case above).
    const holder = new Jar();
    await oauth(holder, 'github', 'bram');
    const holderId = Account.parse(await json(await call('/v1/me', { jar: holder }), 200)).id;
    const bramId = Account.parse(await json(await call('/v1/me', { jar: bram }), 200)).id;
    expect(await refusedLink(bram, 'github', 'bram')).toContain('error=account_already_linked_to_different_user');
    // A session of the holder's that ended earlier, with the revoked-token row it left.
    const at = new Date().toISOString();
    await testEnv.DB.batch([
      testEnv.DB.prepare('insert into ca_sessions (id, account_id, data) values (?, ?, ?)').bind('sess-holder-past', holderId, JSON.stringify({ id: 'sess-holder-past', accountId: holderId, kind: 'browser', createdAt: at, expiresAt: at, revokedAt: at })),
      testEnv.DB.prepare('insert into ca_revoked_tokens (token_hash, session_id, revoked_at) values (?, ?, ?)').bind('hash-holder-past', 'sess-holder-past', at),
    ]);
    const offer = TakeoverOffer.parse(await json(await call('/v1/me/takeover', { jar: bram }), 200));
    expect(offer).toMatchObject({ refusal: null, identity: { provider: 'github', subject: '4100002' }, account: { id: holderId, plugins: 0, devices: 0 } });
    const done = await json<{ ok: boolean; link: { provider: string; accountId: string } }>(await call('/v1/me/takeover', { method: 'POST', jar: bram, origin: true }), 200);
    expect(done.link).toMatchObject({ provider: 'github', accountId: bramId });
    expect((await call('/v1/me', { jar: holder })).status).toBe(401);
    expect(await testEnv.DB.prepare('select count(*) n from ca_accounts where id = ?').bind(holderId).first<{ n: number }>()).toEqual({ n: 0 });
    // The store's rows went first, so the revoked-token rows are found by the sessions the store removed.
    expect(await testEnv.DB.prepare('select count(*) n from ca_revoked_tokens where session_id = ?').bind('sess-holder-past').first<{ n: number }>()).toEqual({ n: 0 });
    const ghRow = await testEnv.DB.prepare('select "userId" u from account where "providerId" = ? and "accountId" = ?').bind('github', '4100002').first<{ u: string }>();
    const googleRow = await testEnv.DB.prepare('select "userId" u from account where "providerId" = ? and "accountId" = ?').bind('google', '100000000000000000002').first<{ u: string }>();
    expect(ghRow?.u).toBe(googleRow?.u);
    const again = new Jar();
    await oauth(again, 'github', 'bram');
    expect(Account.parse(await json(await call('/v1/me', { jar: again }), 200)).id).toBe(bramId);
  });

  it('stores no provider access, refresh or ID token', async () => {
    const rows = (await testEnv.DB.prepare('select "accessToken", "refreshToken", "idToken" from account').all()).results;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).toEqual({ accessToken: null, refreshToken: null, idToken: null });
  });

  it('concurrent unlink through either public route preserves one provider in D1 and Better Auth', async () => {
    await freshDb();
    const jar = new Jar();
    await oauth(jar, 'github', 'ada');
    await oauth(jar, 'google', 'ada', 'link');
    const account = Account.parse(await json(await call('/v1/me', { jar }), 200));
    const google = account.links.find((link) => link.provider === 'google')!;
    const github = account.links.find((link) => link.provider === 'github')!;
    const replies = await Promise.all([
      call(`/v1/me/links/${google.id}/unlink`, { method: 'POST', jar, origin: true }),
      call('/api/auth/unlink-account', { method: 'POST', jar, origin: true, body: JSON.stringify({ providerId: github.provider, accountId: github.subject }) }),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const retained = Account.parse(await json(await call('/v1/me', { jar }), 200));
    expect(retained.links).toHaveLength(1);
    const authRows = await testEnv.DB.prepare('select "providerId" from account').all<{ providerId: string }>();
    expect(authRows.results.map((row) => row.providerId)).toEqual(retained.links.map((link) => link.provider));
  });
});

describe('account deletion on D1: a large account, and a deletion that fails part way', () => {
  beforeEach(freshDb);

  /** What is left of an account, and of the sign-in rows behind it, anywhere in D1 (each test has one person). */
  async function leftOf(accountId: string): Promise<Record<string, number>> {
    const n = async (q: string, ...v: string[]) => (await testEnv.DB.prepare(q).bind(...v).first<{ n: number }>())!.n;
    return {
      accounts: await n('select count(*) n from ca_accounts where id = ?', accountId),
      links: await n('select count(*) n from ca_links where account_id = ?', accountId),
      devices: await n('select count(*) n from ca_devices where account_id = ?', accountId),
      sessions: await n('select count(*) n from ca_sessions where account_id = ?', accountId),
      plugins: await n('select count(*) n from ca_plugin_lists where account_id = ?', accountId),
      events: await n('select count(*) n from ca_events where account_id = ?', accountId),
      users: await n('select count(*) n from "user"'),
      authAccounts: await n('select count(*) n from account'),
      authSessions: await n('select count(*) n from session'),
      revoked: await n('select count(*) n from ca_revoked_tokens'),
      boundCodes: await n('select count(*) n from "deviceCode" where "userId" is not null'),
      records: await n(`select count(*) n from verification where identifier like 'device-request:%' or identifier like 'takeover:%'`),
      codeRecords: await n(`select count(*) n from verification where identifier like 'device-code:%'`),
    };
  }
  const NOTHING = { accounts: 0, links: 0, devices: 0, sessions: 0, plugins: 0, events: 0, users: 0, authAccounts: 0, authSessions: 0, revoked: 0, boundCodes: 0, records: 0, codeRecords: 0 };

  it('removes an account with more past sessions and opened codes than one D1 statement may bind (100)', async () => {
    const jar = new Jar();
    await oauth(jar, 'github', 'ada');
    const me = Account.parse(await json(await call('/v1/me', { jar }), 200));
    const userId = (await testEnv.DB.prepare('select "userId" u from account where "providerId" = ? and "accountId" = ?').bind('github', '4100001').first<{ u: string }>())!.u;
    // What years of use leave behind: 150 ended sessions with their revoked-token rows, and 120 codes ada opened, each
    // with the record of its request and the record that ties the code (kept hashed) to its user code.
    const at = new Date().toISOString();
    const later = new Date(Date.now() + 600_000).toISOString();
    const rows: D1PreparedStatement[] = [];
    for (let i = 0; i < 150; i++) {
      const id = `sess-past-${i}`;
      const data = JSON.stringify({ id, accountId: me.id, kind: 'browser', createdAt: at, expiresAt: at, revokedAt: at });
      rows.push(testEnv.DB.prepare('insert into ca_sessions (id, account_id, data) values (?, ?, ?)').bind(id, me.id, data));
      rows.push(testEnv.DB.prepare('insert into ca_revoked_tokens (token_hash, session_id, revoked_at) values (?, ?, ?)').bind(`hash-${i}`, id, at));
    }
    for (let i = 0; i < 120; i++) {
      const code = `CODE${String(i).padStart(4, '0')}`;
      rows.push(
        testEnv.DB.prepare('insert into "deviceCode" (id, "deviceCode", "userCode", "userId", status, "expiresAt", "pollingInterval", "clientId") values (?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(`dc-${i}`, `device-code-${i}`, code, userId, 'pending', later, 5000, 'cordis-host'),
      );
      rows.push(testEnv.DB.prepare('insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?)').bind(`v-${i}`, `device-request:${code}`, '{}', later, at, at));
      rows.push(testEnv.DB.prepare('insert into verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values (?, ?, ?, ?, ?, ?)').bind(`vc-${i}`, `device-code:${String(i).padStart(64, '0')}`, code, later, at, at));
    }
    await testEnv.DB.batch(rows);
    expect(await json(await call('/v1/me', { method: 'DELETE', jar, origin: true }), 200)).toMatchObject({ ok: true, links: 1 });
    expect(await leftOf(me.id)).toEqual(NOTHING);
  });

  for (const [step, marker] of [
    ['its sign-in rows', 'delete from "user"'],
    ['its account rows', 'delete from "ca_accounts"'],
  ] as const) {
    it(`a deletion that fails at ${step} leaves an account the next sign-in reaches; deleting again removes everything`, async () => {
      let jar = new Jar();
      await oauth(jar, 'github', 'ada');
      const me = Account.parse(await json(await call('/v1/me', { jar }), 200));
      const host = await makeHost(jar);
      await json(await call('/v1/plugins', { method: 'PUT', bearer: host.token, headers: { 'if-match': '"0"' }, body: JSON.stringify({ plugins: [REGISTRY_PLUGIN] }) }), 200);
      const failing = mockService({ ...(testEnv as unknown as Env), DB: d1FailingOnce(testEnv.DB, marker) });
      const headers = new Headers({ cookie: jar.header(), origin: BASE, 'cf-connecting-ip': clientIp });
      expect((await failing.router.fetch(new Request(`${BASE}/v1/me`, { method: 'DELETE', headers }))).status).toBe(500);
      // Still signed in, or signed in again: either way the same account, which a second deletion removes.
      if ((await call('/v1/me', { jar })).status !== 200) {
        jar = new Jar();
        await oauth(jar, 'github', 'ada');
      }
      expect(Account.parse(await json(await call('/v1/me', { jar }), 200)).id).toBe(me.id);
      expect(await json(await call('/v1/me', { method: 'DELETE', jar, origin: true }), 200)).toMatchObject({ ok: true });
      expect(await leftOf(me.id)).toEqual(NOTHING);
    });
  }
});
