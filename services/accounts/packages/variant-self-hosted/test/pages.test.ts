// The service pages as the self-hosted server serves them, over real HTTP on loopback: every page answers 200 as
// HTML under the strict policy with the footer, the scripts and styles it names load (the whole module graph),
// and the calls the account page makes answer for a signed-in browser and for nobody.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockProviders } from '@cordis-accounts/auth';
import { startMocks, type Mocks } from '@cordis-accounts/mock-providers';
import { startServer, type RunningServer } from '../src/server.ts';

let mocks: Mocks;
let srv: RunningServer;
const secret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

const PAGES = ['/', '/signin', '/device', '/deleted', '/privacy'] as const;
const FOOTER =
  'agency.agency · run by Thomas Mecattaf · <a href="mailto:support@agency.agency">support@agency.agency</a> · <a href="https://github.com/agency-agency/agency">source on GitHub</a> · <a href="/privacy">privacy</a>';

const SOURCE = 'https://github.com/agency-agency/agency';
const OUTSIDE_LINKS: Readonly<Record<string, string[]>> = {
  '/deleted': [SOURCE, 'https://github.com/settings/apps/authorizations', 'https://myaccount.google.com/linkedapps'],
};

beforeAll(async () => {
  mocks = await startMocks();
  srv = await startServer({
    host: '127.0.0.1',
    port: 0,
    database: { path: ':memory:' },
    secret: secret(),
    providers: mockProviders({ googleIssuer: mocks.google.issuer, githubUrl: mocks.github.url }),
  });
}, 60_000);

afterAll(async () => {
  await srv?.close();
  await mocks?.stop();
});

const get = (path: string, cookie = '') => fetch(new URL(path, srv.url), { headers: cookie ? { cookie } : {}, redirect: 'manual' });

describe('pages on the self-hosted server', () => {
  for (const path of PAGES) {
    it(`${path} is served as HTML under the strict policy, with the footer and no inline script`, async () => {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('content-security-policy')).toMatch(/^default-src 'self'; /);
      expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      const html = await res.text();
      expect(html).toContain('<!DOCTYPE html>');
      expect(html.split(FOOTER)).toHaveLength(2); // exactly one footer
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>|<style\b|\sstyle=|\son[a-z]+=/i);
      expect(html).not.toMatch(/\ssrc="https?:\/\/|<link\b[^>]*\shref="https?:\/\//i); // nothing is loaded from outside
      // The only links that leave: the source, and from the deleted page the two places where access is removed.
      for (const [, to] of html.matchAll(/href="(https?:\/\/[^"]*)"/g)) expect(OUTSIDE_LINKS[path] ?? [SOURCE], `${path} links to ${to}`).toContain(to);
    });
  }

  it('the scripts and styles every page names load, and the module graph links', async () => {
    const seen = new Set<string>();
    const queue = ['/assets/styles.css', '/assets/main.js'];
    while (queue.length) {
      const path = queue.pop()!;
      if (seen.has(path)) continue;
      seen.add(path);
      const res = await get(path);
      expect(res.status, path).toBe(200);
      const text = await res.text();
      if (path.endsWith('.js')) {
        expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
        for (const m of text.matchAll(/from "\.\/([a-z-]+)\.js"/g)) queue.push(`/assets/${m[1]}.js`);
      }
    }
    expect([...seen].sort()).toEqual(['/assets/api.js', '/assets/common.js', '/assets/deletion-dialog.js', '/assets/details.js', '/assets/device.js', '/assets/dom.js', '/assets/main.js', '/assets/signin.js', '/assets/styles.css'].sort());
    const signin = await (await get('/assets/signin.js')).text();
    expect(signin).toContain('Sign in with GitHub');
    expect(signin).toContain('Sign in with Google');
  });

  it('the pages say what they must', async () => {
    const privacy = await (await get('/privacy')).text();
    for (const s of ['Thomas Mecattaf', 'support@agency.agency', 'https://github.com/agency-agency/agency', 'e-mail address', 'Delete account']) expect(privacy, s).toContain(s);
    const deleted = await (await get('/deleted')).text();
    expect(deleted).toContain('<a href="https://github.com/settings/apps/authorizations">Settings, Applications, Authorized GitHub Apps</a>, find agency.agency and choose Revoke.');
    expect(deleted).toContain('<a href="https://myaccount.google.com/linkedapps">your Google Account’s linked apps page</a>, choose Sign in with Google, then agency.agency, then See details, then Stop using Sign in with Google.');
    for (const s of ['Cloudflare', '180 days', 'A second one lasts five minutes']) expect(privacy, s).toContain(s);
    expect(await (await get('/device')).text()).toContain('Approve a server');
  });

  it('a signed-out visitor’s calls answer as the pages expect: no session, no account', async () => {
    expect(await (await get('/api/auth/get-session')).json()).toBeNull();
    expect((await get('/v1/me')).status).toBe(401);
    expect((await get('/v1/plugins')).status).toBe(401);
  });

  it('a signed-in browser’s calls answer with what the account page reads', async () => {
    const cookies = new Map<string, string>();
    const store = (res: Response) => {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    };
    const cookie = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const start = await fetch(new URL('/api/auth/sign-in/social', srv.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: srv.url },
      body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
    });
    store(start);
    const authorize = new URL(((await start.json()) as { url: string }).url);
    authorize.searchParams.set('user', 'ada');
    const back = await fetch(authorize, { redirect: 'manual' });
    const cb = new URL(back.headers.get('location')!);
    const done = await get(cb.pathname + cb.search, cookie());
    store(done);
    expect(done.status).toBe(302);

    const me = (await (await get('/v1/me', cookie())).json()) as { displayName: string; links: Array<{ provider: string; providerLogin?: string; displayName?: string }> };
    expect(me.displayName.length).toBeGreaterThan(0);
    expect(me.links.map((l) => l.provider)).toEqual(['google']);
    expect(JSON.stringify(me)).not.toContain('@');
    expect(await (await get('/v1/plugins', cookie())).json()).toEqual({ revision: 0, plugins: [] });
    expect(await (await get('/v1/devices', cookie())).json()).toEqual([]);
    const sessions = (await (await get('/v1/sessions', cookie())).json()) as Array<{ kind: string; current: boolean }>;
    expect(sessions.map((s) => [s.kind, s.current])).toEqual([['browser', true]]);
    expect((await get('/v1/me/takeover', cookie())).status).toBe(404); // no offer, as the page expects
  });
});
