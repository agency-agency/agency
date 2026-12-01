import { describe, expect, it } from 'vitest';
import { mountPage } from '../src/browser/main.ts';
import { MOCK_BANNER_TEXT, UNREACHABLE_BANNER_TEXT } from '../src/browser/common.ts';
import { CONFIRMATION_KEYWORD } from '../src/browser/deletion-dialog.ts';
import { safeNext } from '../src/browser/dom.ts';
import { SIGNIN_ERROR_UNKNOWN } from '../src/browser/signin.ts';
import {
  EMAIL,
  account,
  fakeFetch,
  flush,
  loadPage,
  makeEnv,
  signedInRoutes,
  signedOutRoutes,
  type Call,
} from './helpers.ts';

const allCalls: Call[] = [];

async function open(file: string, url: string, routes: Parameters<typeof fakeFetch>[0]) {
  const dom = loadPage(file, url);
  const f = fakeFetch(routes);
  const t = makeEnv(dom, f);
  await mountPage(t.env);
  await flush();
  allCalls.push(...f.calls);
  return { ...t, calls: f.calls, dom };
}

const click = (el: Element | null) => {
  if (!el) throw new Error('element not found');
  (el as HTMLElement).click();
};
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);

describe('mode banner (GET /v1/health)', () => {
  it('shows the mock banner in mock mode', async () => {
    const { doc } = await open('signin.html', '/signin', signedOutRoutes());
    const b = doc.getElementById('mode-banner')!;
    expect(b.hidden).toBe(false);
    expect(b.textContent).toBe(MOCK_BANNER_TEXT);
    expect(b.dataset.mode).toBe('mock');
  });
  it('hides it in live mode', async () => {
    const { doc } = await open('signin.html', '/signin', signedOutRoutes({ 'GET /v1/health': { body: { ok: true, mode: 'live' } } }));
    expect(doc.getElementById('mode-banner')!.hidden).toBe(true);
  });
  it('says the service is unreachable when health fails', async () => {
    const { doc } = await open('signin.html', '/signin', { 'GET /v1/health': { throws: true }, 'GET /api/auth/get-session': { throws: true } });
    const b = doc.getElementById('mode-banner')!;
    expect(b.hidden).toBe(false);
    expect(b.textContent).toBe(UNREACHABLE_BANNER_TEXT);
  });
});

describe('/signin', () => {
  for (const [provider, label] of [
    ['google', 'Continue with Google'],
    ['github', 'Continue with GitHub'],
  ] as const) {
    it(`${label} POSTs /api/auth/sign-in/social with provider ${provider} and follows the returned url`, async () => {
      const providerUrl = `http://127.0.0.1:4810/authorize?for=${provider}`;
      const { doc, calls, navigations } = await open(
        'signin.html',
        '/signin',
        signedOutRoutes({ 'POST /api/auth/sign-in/social': { body: { url: providerUrl, redirect: true } } }),
      );
      const btn = doc.querySelector(`button[data-provider="${provider}"]`)!;
      expect(btn.textContent).toBe(label);
      click(btn);
      await flush();
      const p = posts(calls, '/api/auth/sign-in/social');
      expect(p).toHaveLength(1);
      expect(p[0].body).toMatchObject({ provider, callbackURL: '/' });
      expect(navigations).toEqual([providerUrl]);
    });
  }

  it('has exactly two provider buttons and no email or password field', async () => {
    const { doc } = await open('signin.html', '/signin', signedOutRoutes());
    expect(Array.from(doc.querySelectorAll('button[data-provider]')).map((b) => b.getAttribute('data-provider'))).toEqual(['google', 'github']);
    expect(doc.querySelectorAll('input[type="email"], input[type="password"], input').length).toBe(0);
  });

  it('carries a same-origin ?next= into callbackURL and drops an off-site one', async () => {
    const ok = await open(
      'signin.html',
      `/signin?next=${encodeURIComponent('/device?user_code=ABCD1234')}`,
      signedOutRoutes({ 'POST /api/auth/sign-in/social': { body: { url: 'http://127.0.0.1:4811/login/oauth/authorize' } } }),
    );
    click(ok.doc.querySelector('button[data-provider="github"]'));
    await flush();
    expect(posts(ok.calls, '/api/auth/sign-in/social')[0].body).toMatchObject({ callbackURL: '/device?user_code=ABCD1234' });

    const bad = await open(
      'signin.html',
      `/signin?next=${encodeURIComponent('//elsewhere.invalid/x')}`,
      signedOutRoutes({ 'POST /api/auth/sign-in/social': { body: { url: 'http://127.0.0.1:4811/x' } } }),
    );
    click(bad.doc.querySelector('button[data-provider="google"]'));
    await flush();
    expect(posts(bad.calls, '/api/auth/sign-in/social')[0].body).toMatchObject({ callbackURL: '/' });
  });

  it('?next= keeps only a path on this origin, whatever a browser would make of it', () => {
    for (const [raw, kept] of [
      ['/device?user_code=ABCD1234', '/device?user_code=ABCD1234'],
      ['/#links', '/#links'],
      ['/a/../b?x=1', '/b?x=1'],
      ['/%09/elsewhere.invalid', '/%09/elsewhere.invalid'], // an encoded tab stays a path segment
      ['/../elsewhere.invalid', '/elsewhere.invalid'], // a path on this origin
    ] as const) expect(safeNext(raw), raw).toBe(kept);
    const bypasses = [
      null,
      '',
      'https://elsewhere.invalid/x',
      '//elsewhere.invalid/x',
      '/\\elsewhere.invalid/x',
      '/\telsewhere.invalid',
      '/\t/elsewhere.invalid/x',
      '/\n/elsewhere.invalid/x',
      '/\r\n/elsewhere.invalid',
      '/\u0000/elsewhere.invalid',
      '/\u007f/elsewhere.invalid',
      '/..//elsewhere.invalid/x',
      '/.//elsewhere.invalid',
      'javascript:alert(1)',
      ' /x',
      '\t//elsewhere.invalid',
    ];
    for (const raw of bypasses) expect(safeNext(raw), JSON.stringify(raw)).toBe('/');
  });

  it('shows only known ?error= codes; an unknown one gets a fixed message and is never echoed', async () => {
    const { doc } = await open('signin.html', `/signin?error=${encodeURIComponent('<b>Call 555-0100 to restore access</b>')}`, signedOutRoutes({}));
    const text = doc.getElementById('signin-error')!.textContent!;
    expect(text).toBe(SIGNIN_ERROR_UNKNOWN);
    expect(text).not.toContain('555');
    for (const code of ['toString', '__proto__', 'constructor']) {
      const page = await open('signin.html', `/signin?error=${code}`, signedOutRoutes({}));
      expect(page.doc.getElementById('signin-error')!.textContent, code).toBe(SIGNIN_ERROR_UNKNOWN);
    }
  });

  it('shows a callback error and re-enables buttons after a failed start', async () => {
    const { doc, navigations } = await open(
      'signin.html',
      '/signin?error=state_mismatch',
      signedOutRoutes({ 'POST /api/auth/sign-in/social': { status: 500, body: { message: `boom for ${EMAIL}` } } }),
    );
    expect(doc.getElementById('signin-error')!.textContent).toMatch(/did not complete/);
    click(doc.querySelector('button[data-provider="google"]'));
    await flush();
    expect(navigations).toEqual([]);
    expect(doc.getElementById('signin-error')!.textContent).toBe('boom for [email hidden]');
    expect((doc.querySelector('button[data-provider="google"]') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('/device', () => {
  const approveRoutes = (status = 'pending') =>
    signedInRoutes({
      'GET /api/auth/device?user_code=ABCD1234': { body: { user_code: 'ABCD1234', status } },
      'POST /api/auth/device/approve': { body: { success: true } },
      'POST /api/auth/device/deny': { body: { success: true } },
    });

  it('sends a signed-out visitor to /signin with the full device URL as next', async () => {
    const { navigations } = await open('device.html', '/device?user_code=ABCD-1234', signedOutRoutes());
    expect(navigations).toEqual([`/signin?next=${encodeURIComponent('/device?user_code=ABCD-1234')}`]);
  });

  it('prefills ?user_code= and Approve POSTs /api/auth/device/approve', async () => {
    const { doc, calls } = await open('device.html', '/device?user_code=abcd-1234', approveRoutes());
    expect((doc.getElementById('user-code') as HTMLInputElement).value).toBe('abcd-1234');
    expect(calls.some((c) => c.path === '/api/auth/device?user_code=ABCD1234')).toBe(true);
    expect(doc.querySelector('[data-explain]')).toBeNull(); // no capability explanation on the approval page
    expect(calls.some((c) => c.path.startsWith('/v1/capabilities'))).toBe(false);
    click(doc.querySelector('[data-action="approve"]'));
    await flush();
    const p = posts(calls, '/api/auth/device/approve');
    expect(p).toHaveLength(1);
    expect(p[0].body).toEqual({ userCode: 'ABCD1234' });
    expect(doc.getElementById('device-result')!.dataset.outcome).toBe('approved');
    expect(posts(calls, '/api/auth/device/deny')).toHaveLength(0);
  });

  it('Deny POSTs /api/auth/device/deny; a declared platform in the address is ignored', async () => {
    const { doc, calls } = await open('device.html', '/device?user_code=ABCD1234&platform=darwin', approveRoutes());
    expect(doc.querySelector('[data-role="declared-platform"]')).toBeNull();
    expect(doc.querySelector('[data-explain]')).toBeNull();
    click(doc.querySelector('[data-action="deny"]'));
    await flush();
    expect(posts(calls, '/api/auth/device/deny')[0].body).toEqual({ userCode: 'ABCD1234' });
    expect(posts(calls, '/api/auth/device/approve')).toHaveLength(0);
    expect(doc.getElementById('device-result')!.dataset.outcome).toBe('denied');
  });

  it('reports an expired code and an already-used code without offering Approve', async () => {
    const exp = await open(
      'device.html',
      '/device?user_code=ZZZZ9999',
      signedInRoutes({ 'GET /api/auth/device?user_code=ZZZZ9999': { status: 400, body: { error: 'expired_token' } } }),
    );
    expect(exp.doc.getElementById('device-error')!.textContent).toMatch(/not valid or has expired/);
    expect(exp.doc.querySelector('[data-action="approve"]')).toBeNull();
    const used = await open('device.html', '/device?user_code=ABCD1234', approveRoutes('approved'));
    expect(used.doc.getElementById('device-result')!.textContent).toMatch(/already approved/);
    expect(used.doc.querySelector('[data-action="approve"]')).toBeNull();
  });

  it('entering a code by hand looks it up', async () => {
    const { doc, calls, win } = await open('device.html', '/device', approveRoutes());
    (doc.getElementById('user-code') as HTMLInputElement).value = 'abcd 1234';
    doc.getElementById('device-form')!.dispatchEvent(new win.Event('submit', { cancelable: true }));
    await flush();
    expect(calls.some((c) => c.path === '/api/auth/device?user_code=ABCD1234')).toBe(true);
    expect(doc.querySelector('[data-action="approve"]')).not.toBeNull();
  });
});

describe('/ account details', () => {
  it('shows the logged-out row when there is no session', async () => {
    const { doc, calls } = await open('index.html', '/', signedOutRoutes());
    expect(doc.querySelector('[data-row="logged-out"]')).not.toBeNull();
    expect(doc.querySelector('[data-action="get-started"]')!.getAttribute('href')).toBe('/signin');
    expect(calls.some((c) => c.path.startsWith('/v1/me'))).toBe(false);
  });

  it('renders name, id hint, links, devices, sessions and no profile or capability sections', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes());
    expect(doc.querySelector('[data-field="display-name"]')!.textContent).toBe('Ada Fixture');
    expect(doc.querySelector('[data-field="account-hint"]')!.textContent).toBe('aaaa');
    expect(doc.querySelectorAll('#links li[data-linked="true"]')).toHaveLength(2);
    expect(doc.querySelectorAll('#devices li[data-device]')).toHaveLength(3);
    const linux = doc.querySelector('li[data-device="dev_linuxadaaaaaaaaaaaaaaaa"]')!;
    expect(linux.textContent).toContain('Linux x86_64');
    const mac = doc.querySelector('li[data-device="dev_darwinadaaaaaaaaaaaaaaa"]')!;
    expect(mac.textContent).toContain('macOS aarch64');
    expect(mac.textContent).toContain('declared');
    expect(doc.querySelector('[data-explain]')).toBeNull();
    expect(doc.querySelector('li[data-device="dev_oldadaaaaaaaaaaaaaaaaaa"] [data-action="revoke-device"]')).toBeNull();
    expect(doc.querySelector('li[data-session="sess-browser-ada-1"]')!.textContent).toContain('This browser');
    expect(doc.querySelector('li[data-session="sess-browser-ada-1"] [data-action="revoke-session"]')).toBeNull();
    expect(doc.querySelector('li[data-session="sess-device-a"]')!.textContent).toContain('Device quiet-otter-41');
    expect(doc.getElementById('profile')).toBeNull();
    expect(doc.querySelector('[data-notice]')).toBeNull();
  });

  it('account row toggles details with an accessible state', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes());
    const toggle = doc.querySelector<HTMLButtonElement>('[data-action="toggle-details"]')!;
    expect(doc.querySelector('[data-row="signed-in"]')!.textContent).toContain('Ada Fixture');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    click(toggle);
    expect(doc.getElementById('account-details')!.hidden).toBe(true);
    expect(toggle.textContent).toBe('Manage account');
    click(toggle);
    expect(doc.getElementById('account-details')!.hidden).toBe(false);
  });

  it('does not offer deletion with incomplete service counts', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes({
      'GET /v1/sessions': { status: 503, body: { message: 'Sessions could not be loaded.' } },
    }));
    expect(doc.querySelector('[role="alert"]')!.textContent).toBe('Sessions could not be loaded.');
    expect(doc.querySelector('[data-action="delete-account"]')).toBeNull();
  });

  it('session UI accepts token-free domain sessions and never calls Better Auth session-list/revoke routes', async () => {
    const { doc, calls } = await open('index.html', '/', signedInRoutes());
    expect(doc.querySelectorAll('[data-action="revoke-session"]')).toHaveLength(2);
    expect(calls.some((c) => c.path === '/v1/sessions')).toBe(true);
    expect(calls.some((c) => c.path === '/api/auth/list-sessions')).toBe(false);
    expect(doc.querySelector('li[data-session="sess-device-a"]')!.textContent).toContain('signs the device out');
    expect(doc.documentElement.outerHTML).not.toContain('tok-');
  });

  it('Link GitHub POSTs /api/auth/link-social and follows the url; the last link cannot be unlinked', async () => {
    const { doc, calls, navigations } = await open(
      'index.html',
      '/',
      signedInRoutes({
        'GET /v1/me': { body: account('google') },
        'POST /api/auth/link-social': { body: { url: 'http://127.0.0.1:4811/login/oauth/authorize?x=1', redirect: true } },
      }),
    );
    expect(doc.querySelector('[data-action="unlink"]')).toBeNull();
    expect(doc.querySelector('#links li[data-provider="google"]')!.textContent).toContain('cannot be removed');
    click(doc.querySelector('[data-action="link"][data-provider="github"]'));
    await flush();
    expect(posts(calls, '/api/auth/link-social')[0].body).toMatchObject({ provider: 'github' });
    expect(navigations).toEqual(['http://127.0.0.1:4811/login/oauth/authorize?x=1']);
  });

  it('Unlink uses the domain link id and never a provider subject or email', async () => {
    const { doc, calls } = await open('index.html', '/', signedInRoutes({ 'POST /v1/me/links/link_githubadaaaaaaaaaaaaaa/unlink': { body: { status: true } } }));
    click(doc.querySelector('[data-action="unlink"][data-provider="github"]'));
    await flush();
    expect(posts(calls, '/v1/me/links/link_githubadaaaaaaaaaaaaaa/unlink')[0].body).toEqual({});
  });

  it('Revoke device, revoke session, sign out other sessions and sign out post the right routes', async () => {
    const { doc, calls, navigations } = await open(
      'index.html',
      '/',
      signedInRoutes({
        'POST /v1/devices/dev_darwinadaaaaaaaaaaaaaaa/revoke': { body: { ok: true } },
        'DELETE /v1/sessions/sess-browser-ada-2': { body: { status: true } },
        'POST /v1/sessions/revoke-others': { body: { status: true } },
        'POST /api/auth/sign-out': { body: { success: true } },
      }),
    );
    click(doc.querySelector('[data-action="revoke-device"][data-device="dev_darwinadaaaaaaaaaaaaaaa"]'));
    await flush();
    expect(posts(calls, '/v1/devices/dev_darwinadaaaaaaaaaaaaaaa/revoke')).toHaveLength(1);
    click(doc.querySelector('li[data-session="sess-browser-ada-2"] [data-action="revoke-session"]'));
    await flush();
    expect(calls.find((c) => c.method === 'DELETE' && c.path === '/v1/sessions/sess-browser-ada-2')?.body).toBeUndefined();
    click(doc.querySelector('[data-action="revoke-other-sessions"]'));
    await flush();
    expect(posts(calls, '/v1/sessions/revoke-others')).toHaveLength(1);
    click(doc.querySelector('[data-action="sign-out"]'));
    await flush();
    expect(posts(calls, '/api/auth/sign-out')).toHaveLength(1);
    expect(navigations).toEqual(['/signin']);
  });

  it('the deletion dialog lists device, link and session counts and needs the keyword', async () => {
    const { doc, calls, navigations, win } = await open(
      'index.html',
      '/',
      signedInRoutes({ 'DELETE /v1/me': { body: { success: true, message: 'User deleted' } } }),
    );
    const dialog = doc.getElementById('delete-dialog')!;
    expect(dialog.hidden).toBe(true);
    click(doc.querySelector('[data-action="delete-account"]'));
    expect(dialog.hidden).toBe(false);
    expect(dialog.getAttribute('role')).toBe('dialog');
    const counts = Object.fromEntries(Array.from(dialog.querySelectorAll('li[data-count]')).map((l) => [l.getAttribute('data-count'), l.textContent]));
    expect(counts.devices).toMatch(/^2 registered devices/); // the revoked one is already gone
    expect(Object.keys(counts).sort()).toEqual(['devices', 'links', 'sessions']);
    expect(counts.links).toMatch(/^2 sign-in methods/);
    expect(counts.sessions).toBe('3 browser or device sessions');
    const del = dialog.querySelector('.delete-account-button') as HTMLButtonElement;
    const input = dialog.querySelector('#delete-confirmation') as HTMLInputElement;
    expect(del.disabled).toBe(true);
    input.value = 'delete';
    input.dispatchEvent(new win.Event('input'));
    expect(del.disabled).toBe(true);
    expect(dialog.querySelector('label')!.classList.contains('error')).toBe(true);
    input.value = CONFIRMATION_KEYWORD;
    input.dispatchEvent(new win.Event('input'));
    expect(del.disabled).toBe(false);
    del.click();
    del.click(); // submitting guard: one request only
    await flush();
    expect(calls.filter((c) => c.method === 'DELETE' && c.path === '/v1/me')).toHaveLength(1);
    expect(navigations).toEqual(['/deleted']);
  });

  it('a failed deletion shows the error and re-enables the dialog', async () => {
    const { doc, calls, navigations, win } = await open(
      'index.html',
      '/#delete',
      signedInRoutes({ 'DELETE /v1/me': { status: 400, body: { code: 'SESSION_EXPIRED', message: 'Session is not fresh' } } }),
    );
    const dialog = doc.getElementById('delete-dialog')!;
    expect(dialog.hidden).toBe(false); // /#delete (and /delete -> /#delete) opens it
    const input = dialog.querySelector('#delete-confirmation') as HTMLInputElement;
    input.value = CONFIRMATION_KEYWORD;
    input.dispatchEvent(new win.Event('input'));
    (dialog.querySelector('.delete-account-button') as HTMLButtonElement).click();
    await flush();
    expect(calls.filter((c) => c.method === 'DELETE' && c.path === '/v1/me')).toHaveLength(1);
    expect(navigations).toEqual([]);
    expect(dialog.querySelector('[data-role="deletion-error"]')!.textContent).toBe('Session is not fresh');
    expect((dialog.querySelector('.delete-account-button') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('/deleted', () => {
  it('renders the confirmation and a way back', async () => {
    const { doc } = await open('deleted.html', '/deleted', signedOutRoutes());
    expect(doc.querySelector('h1')!.textContent).toBe('Your account was deleted');
    expect(doc.querySelector('a[href="/signin"]')).not.toBeNull();
  });
});

describe('privacy: no email on any page', () => {
  // signedInRoutes() deliberately returns an email in get-session, so the pages' filtering is tested.
  const pages: Array<[string, string]> = [
    ['signin.html', '/signin'],
    ['device.html', '/device?user_code=ABCD1234'],
    ['deleted.html', '/deleted'],
    ['index.html', '/'],
  ];
  for (const [file, url] of pages) {
    it(`${url} prints no email`, async () => {
      const { doc } = await open(file, url, signedInRoutes({ 'GET /api/auth/device?user_code=ABCD1234': { body: { status: 'pending' } } }));
      expect(doc.documentElement.outerHTML).not.toContain('@');
      if (file === 'index.html') {
        click(doc.querySelector('[data-action="delete-account"]'));
        expect(doc.documentElement.outerHTML).not.toContain('@');
      }
    });
  }

  it('the owner’s details view offers no email reveal: the service stores no email', async () => {
    const { doc, calls } = await open('index.html', '/', signedInRoutes());
    await flush();
    expect(doc.querySelector('[data-action="reveal-emails"]')).toBeNull();
    expect(doc.querySelector('[data-field="email"]')).toBeNull();
    expect([...new Set(calls.filter((c) => c.path.startsWith('/v1/me')).map((c) => c.path))]).toEqual(['/v1/me']);
    expect(doc.documentElement.outerHTML).not.toContain('@');
  });
});

describe('pages call /v1/* and /api/auth/* only', () => {
  it('every recorded fetch in this file went to an allowed path', () => {
    expect(allCalls.length).toBeGreaterThan(50);
    for (const c of allCalls) expect(c.path).toMatch(/^\/(v1|api\/auth)\//);
  });
});
