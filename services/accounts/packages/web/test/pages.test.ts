import { describe, expect, it } from 'vitest';
import { mountPage } from '../src/browser/main.ts';
import { MOCK_BANNER_TEXT, UNREACHABLE_BANNER_TEXT } from '../src/browser/common.ts';
import { REFUSAL_MESSAGES, refusalFallback } from '../src/browser/api.ts';
import { CONFIRMATION_KEYWORD, deletionItems } from '../src/browser/deletion-dialog.ts';
import { safeNext } from '../src/browser/dom.ts';
import { ALREADY_HAVE_ACCOUNT, FRESH_SIGNIN_TEXT, SIGNED_OUT_TEXT, SIGNIN_DESCRIPTION, SIGNIN_ERROR_UNKNOWN } from '../src/browser/signin.ts';
import { ALREADY_DECIDED_TEXT, APPROVED_TEXT, APPROVE_WARNING, CODE_GONE_TEXT, DENIED_TEXT, NO_DETAILS_TEXT, OTHER_ACCOUNT_TEXT } from '../src/browser/device.ts';
import { ALREADY_LINKED_ERROR, SIGNIN_METHODS_TEXT, browserName } from '../src/browser/details.ts';
import {
  EMAIL,
  account,
  devices,
  sessions,
  fakeFetch,
  flush,
  loadPage,
  makeEnv,
  signedInRoutes,
  signedOutRoutes,
  withoutOurAddresses,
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
    expect(UNREACHABLE_BANNER_TEXT).toBe('The account service is not answering. Your servers keep working without it.'); // "servers", the pages' one name for them
  });
});

describe('/signin', () => {
  for (const [provider, label] of [
    ['google', 'Sign in with Google'],
    ['github', 'Sign in with GitHub'],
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

  it('says, in one line, to sign in with the account you have and link the other from the account page', async () => {
    const { doc } = await open('signin.html', '/signin', signedOutRoutes());
    expect(doc.getElementById('signin-link-note')!.textContent).toBe(ALREADY_HAVE_ACCOUNT);
    expect(ALREADY_HAVE_ACCOUNT).toBe('Already have an account? Sign in with that one, then link the other from your account page.');
  });

  it('tells someone already signed in so, with a way to the account', async () => {
    const { doc } = await open('signin.html', '/signin', signedInRoutes());
    const note = doc.getElementById('signin-signed-in')!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toContain('already signed in');
    expect(note.querySelector('a')!.getAttribute('href')).toBe('/');
  });

  it('has exactly two provider buttons and no email or password field', async () => {
    const { doc } = await open('signin.html', '/signin', signedOutRoutes());
    expect(Array.from(doc.querySelectorAll('button[data-provider]')).map((b) => b.getAttribute('data-provider'))).toEqual(['github', 'google']);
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
  const requestedAt = () => new Date(Date.now() - 3 * 60_000).toISOString();
  const approveRoutes = (status = 'pending', request: unknown = { hostname: 'build-box', ip: '203.0.113.7', location: { city: 'Lyon', region: 'Auvergne-Rhône-Alpes', country: 'FR' }, requestedAt: requestedAt() }) =>
    signedInRoutes({
      'GET /api/auth/device?user_code=ABCD1234': { body: { user_code: 'ABCD1234', status, client_id: 'cordis-host', scope: 'device', request } },
      'POST /api/auth/device/approve': { body: { success: true } },
      'POST /api/auth/device/deny': { body: { success: true } },
    });

  it('sends a signed-out visitor to /signin with the full device URL as next', async () => {
    const { navigations } = await open('device.html', '/device?user_code=ABCD-1234', signedOutRoutes());
    expect(navigations).toEqual([`/signin?next=${encodeURIComponent('/device?user_code=ABCD-1234')}`]);
  });

  it('shows the code, which machine is asking and how long ago, with a warning, Approve and Deny', async () => {
    const { doc } = await open('device.html', '/device?user_code=ABCD1234', approveRoutes());
    const panel = doc.getElementById('device-request')!;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('[data-role="code"]')!.textContent).toBe('ABCD1234');
    expect(panel.querySelector('[data-field="hostname"]')!.textContent).toBe('build-box');
    expect(panel.querySelector('[data-field="hostname"]')!.previousElementSibling!.textContent).toMatch(/as the machine reported it/);
    expect(panel.querySelector('[data-field="ip"]')!.textContent).toBe('203.0.113.7');
    expect(panel.querySelector('[data-field="location"]')!.textContent).toBe('Lyon, Auvergne-Rhône-Alpes, FR');
    expect(panel.querySelector('[data-field="asked"]')!.textContent).toBe('3 minutes ago');
    expect(panel.querySelector('[data-role="warning"]')!.textContent).toBe(APPROVE_WARNING);
    expect(panel.querySelector('[data-action="approve"]')!.textContent).toBe('Approve');
    expect(panel.querySelector('[data-action="deny"]')!.textContent).toBe('Deny');
  });

  it('the warning says who may approve, what approving gives, and what a link from someone else means', () => {
    expect(APPROVE_WARNING).toMatch(/only if you ran “agency login” on this machine yourself, just now/);
    expect(APPROVE_WARNING).toMatch(/can change the plugins your servers install/);
    expect(APPROVE_WARNING).toMatch(/If someone sent you this link, or you are not sure, choose Deny/);
  });

  it('Deny is a button as plain to see as Approve, set apart from it', async () => {
    const { doc } = await open('device.html', '/device?user_code=ABCD1234', approveRoutes());
    const deny = doc.querySelector('[data-action="deny"]')!;
    expect(deny.classList.contains('button')).toBe(true);
    expect(deny.classList.contains('plain')).toBe(false); // .plain has no border: it reads as text beside a filled Approve
    expect(deny.parentElement!.classList.contains('decision')).toBe(true); // the wider gap between the two
    expect(Array.from(deny.parentElement!.children).map((b) => b.getAttribute('data-action'))).toEqual(['approve', 'deny']);
  });

  it('names the account the server would join as the terminal names it', async () => {
    const both = await open('device.html', '/device?user_code=ABCD1234', approveRoutes());
    expect(both.doc.getElementById('device-account')!.textContent).toBe('Signed in as Ada Fixture (Google) and ada-gh@github.');
    const one = await open('device.html', '/device?user_code=ABCD1234', { ...approveRoutes(), 'GET /v1/me': { body: { ...account('both'), links: account('both').links.slice(1) } } });
    expect(one.doc.getElementById('device-account')!.textContent).toBe('Signed in as ada-gh@github.');
    const down = await open('device.html', '/device?user_code=ABCD1234', { ...approveRoutes(), 'GET /v1/me': { status: 503, body: { error: 'internal' } } });
    expect(down.doc.getElementById('device-account')!.textContent).toBe('Signed in as Ada Fixture.');
    expect(down.doc.querySelector('[data-action="approve"]')).not.toBeNull();
  });

  it('a code another account opened first: says so, with no button that cannot work', async () => {
    const { doc } = await open('device.html', '/device?user_code=ABCD1234', signedInRoutes({ 'GET /api/auth/device?user_code=ABCD1234': { body: { user_code: 'ABCD1234', status: 'pending' } } }));
    expect(doc.getElementById('device-error')!.textContent).toBe(OTHER_ACCOUNT_TEXT);
    expect(doc.getElementById('device-request')!.hidden).toBe(true);
    expect(doc.querySelector('#device-request button')).toBeNull();
  });

  it('a decision the service refuses is said in words, never as a code, and leaves no live buttons', async () => {
    const refused = async (action: 'approve' | 'deny', answer: { status: number; body: unknown }) => {
      const page = await open('device.html', '/device?user_code=ABCD1234', { ...approveRoutes(), [`POST /api/auth/device/${action}`]: answer });
      click(page.doc.querySelector(`[data-action="${action}"]`));
      await flush();
      return page;
    };
    const expired = await refused('approve', { status: 400, body: { error: 'expired_token', error_description: 'User code has expired' } });
    expect(expired.doc.getElementById('device-error')!.textContent).toBe(CODE_GONE_TEXT);
    expect(expired.doc.getElementById('device-request')!.hidden).toBe(true);
    const decided = await refused('deny', { status: 400, body: { error: 'invalid_request', error_description: 'Device code already processed' } });
    expect(decided.doc.getElementById('device-error')!.textContent).toBe(CODE_GONE_TEXT);
    const notMine = await refused('deny', { status: 403, body: { error: 'access_denied', error_description: 'You are not authorized to deny this device authorization' } });
    expect(notMine.doc.getElementById('device-error')!.textContent).toBe(OTHER_ACCOUNT_TEXT);
    expect(notMine.doc.getElementById('device-request')!.hidden).toBe(true);
    for (const page of [expired, decided, notMine]) expect(page.doc.querySelector('main')!.textContent).not.toMatch(/expired_token|invalid_request|access_denied/);
    const signedOut = await refused('approve', { status: 401, body: { error: 'unauthorized', error_description: 'Authentication required' } });
    expect(signedOut.navigations).toEqual([`/signin?next=${encodeURIComponent('/device?user_code=ABCD1234')}`]);
  });

  it('a code that is not eight letters or digits: asks for the code by the name its label uses', async () => {
    const { doc, calls } = await open('device.html', '/device?user_code=ABC', signedInRoutes());
    expect(doc.getElementById('device-error')!.textContent).toBe('Enter the code shown in your terminal.');
    expect(doc.querySelector('label[for="user-code"]')!.textContent).toBe('Code shown in your terminal');
    expect(calls.some((c) => c.path.startsWith('/api/auth/device'))).toBe(false);
  });

  it('with scripts off the page says so and does not offer a form that does nothing', () => {
    const doc = loadPage('device.html', '/device').window.document;
    expect(doc.querySelector('main noscript')!.textContent).toMatch(/need JavaScript/);
    expect(doc.getElementById('device-form')!.classList.contains('needs-script')).toBe(true);
    const home = loadPage('index.html', '/').window.document;
    expect(home.querySelector('#account-root > p')!.classList.contains('needs-script')).toBe(true);
  });

  it('says "unknown" for what the service did not learn, and when it kept no details at all', async () => {
    const partial = await open('device.html', '/device?user_code=ABCD1234', approveRoutes('pending', { hostname: null, ip: '203.0.113.7', location: null, requestedAt: requestedAt() }));
    expect(partial.doc.querySelector('[data-field="hostname"]')!.textContent).toBe('unknown');
    expect(partial.doc.querySelector('[data-field="location"]')!.textContent).toBe('unknown');
    const none = await open('device.html', '/device?user_code=ABCD1234', approveRoutes('pending', null));
    expect(none.doc.querySelector('[data-role="no-details"]')!.textContent).toBe(NO_DETAILS_TEXT);
    expect(none.doc.querySelector('[data-field]')).toBeNull();
    expect(none.doc.querySelector('[data-role="warning"]')).toBeNull(); // it speaks of Approve and of "this machine": neither is there
    expect(none.doc.querySelector('[data-action="approve"]')).toBeNull();
    expect(none.doc.querySelector('[data-action="deny"]')).not.toBeNull();
  });

  it('prints a host name as text, never as markup', async () => {
    const { doc } = await open('device.html', '/device?user_code=ABCD1234', approveRoutes('pending', { hostname: '<img src=x>', ip: null, location: null, requestedAt: requestedAt() }));
    expect(doc.querySelector('[data-field="hostname"]')!.textContent).toBe('<img src=x>');
    expect(doc.querySelector('#device-request img')).toBeNull();
  });

  it('prefills ?user_code= and Approve POSTs /api/auth/device/approve, then tells the person to return to the terminal', async () => {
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
    const result = doc.getElementById('device-result')!;
    expect(result.dataset.outcome).toBe('approved');
    expect(result.textContent).toBe(APPROVED_TEXT);
    expect(APPROVED_TEXT).toMatch(/Return to your terminal/);
    expect(doc.getElementById('device-request')!.hidden).toBe(true);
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
    expect(doc.getElementById('device-result')!.textContent).toBe(DENIED_TEXT);
  });

  it('reports an expired code and an already-used code without offering Approve', async () => {
    const exp = await open(
      'device.html',
      '/device?user_code=ZZZZ9999',
      signedInRoutes({ 'GET /api/auth/device?user_code=ZZZZ9999': { status: 400, body: { error: 'expired_token' } } }),
    );
    expect(exp.doc.getElementById('device-error')!.textContent).toBe(CODE_GONE_TEXT);
    expect(CODE_GONE_TEXT).toMatch(/not valid, has expired or was already used/);
    expect(CODE_GONE_TEXT).toMatch(/If your terminal says “Success.”, the server is signed in/); // the link reopened after a collected approval
    expect(exp.doc.querySelector('[data-action="approve"]')).toBeNull();
    const used = await open('device.html', '/device?user_code=ABCD1234', approveRoutes('approved'));
    expect(used.doc.getElementById('device-result')!.textContent).toBe(ALREADY_DECIDED_TEXT.approved);
    expect(used.doc.querySelector('[data-action="approve"]')).toBeNull();
    const denied = await open('device.html', '/device?user_code=ABCD1234', approveRoutes('denied'));
    expect(denied.doc.getElementById('device-result')!.textContent).toBe(ALREADY_DECIDED_TEXT.denied);
  });

  it('says so when too many requests were made, on lookup and on approve', async () => {
    const look = await open(
      'device.html',
      '/device?user_code=ABCD1234',
      signedInRoutes({ 'GET /api/auth/device?user_code=ABCD1234': { status: 429, body: { error: 'too_many_requests' } } }),
    );
    expect(look.doc.getElementById('device-error')!.textContent).toMatch(/Too many requests/);
    const approve = await open('device.html', '/device?user_code=ABCD1234', { ...approveRoutes(), 'POST /api/auth/device/approve': { status: 429, body: { error: 'too_many_requests' } } });
    click(approve.doc.querySelector('[data-action="approve"]'));
    await flush();
    expect(approve.doc.getElementById('device-error')!.textContent).toMatch(/Too many requests/);
    expect((approve.doc.querySelector('[data-action="approve"]') as HTMLButtonElement).disabled).toBe(false);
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

const freshRefusal = { status: 403, body: { error: 'session_not_fresh', maxAge: 600 } };

/** The page asks for a recent sign-in, and its button signs in again and comes back to `returnTo`. */
async function expectFreshSignIn(page: Awaited<ReturnType<typeof open>>, returnTo: string, scope: string | null = null, offered = ['github', 'google']) {
  const prompt = (scope ? page.doc.querySelector(scope)! : page.doc).querySelector('[data-role="fresh-signin"]');
  expect(prompt, 'a fresh sign-in prompt').not.toBeNull();
  expect(prompt!.querySelector('p')!.textContent).toBe(FRESH_SIGNIN_TEXT);
  expect(Array.from(prompt!.querySelectorAll('button')).map((b) => b.getAttribute('data-fresh-provider'))).toEqual(offered);
  click(prompt!.querySelector(`[data-fresh-provider="${offered[0]}"]`));
  await flush();
  const p = posts(page.calls, '/api/auth/sign-in/social');
  expect(p).toHaveLength(1);
  expect(p[0].body).toMatchObject({ provider: offered[0], callbackURL: returnTo });
  expect(page.navigations).toEqual(['http://127.0.0.1:4811/again']);
}
const signInAgain = { 'POST /api/auth/sign-in/social': { body: { url: 'http://127.0.0.1:4811/again' } } };

describe('/ the sign-in page for someone signed out', () => {
  it('is the sign-in card: both buttons and the line about two accounts, with no account calls', async () => {
    const { doc, calls } = await open('index.html', '/', signedOutRoutes());
    expect(doc.querySelector('[data-row="sign-in"]')).not.toBeNull();
    expect(Array.from(doc.querySelectorAll('button[data-provider]')).map((b) => b.textContent)).toEqual(['Sign in with GitHub', 'Sign in with Google']);
    expect(doc.getElementById('signin-link-note')!.textContent).toBe(ALREADY_HAVE_ACCOUNT);
    expect(calls.some((c) => c.path.startsWith('/v1/me'))).toBe(false);
    expect(calls.filter((c) => c.path === '/api/auth/get-session')).toHaveLength(1);
  });

  it('a button starts the sign-in and returns to /', async () => {
    const { doc, calls, navigations } = await open('index.html', '/', signedOutRoutes({ 'POST /api/auth/sign-in/social': { body: { url: 'http://127.0.0.1:4811/go' } } }));
    click(doc.querySelector('button[data-provider="google"]'));
    await flush();
    expect(posts(calls, '/api/auth/sign-in/social')[0].body).toMatchObject({ provider: 'google', callbackURL: '/' });
    expect(navigations).toEqual(['http://127.0.0.1:4811/go']);
  });

  it('a rate limit on the start is said in words and the buttons come back', async () => {
    const { doc, navigations } = await open('index.html', '/', signedOutRoutes({ 'POST /api/auth/sign-in/social': { status: 429, body: { error: 'too_many_requests' } } }));
    click(doc.querySelector('button[data-provider="github"]'));
    await flush();
    expect(doc.getElementById('signin-error')!.textContent).toMatch(/Too many requests/);
    expect((doc.querySelector('button[data-provider="github"]') as HTMLButtonElement).disabled).toBe(false);
    expect(navigations).toEqual([]);
  });
});

describe('/ account page', () => {
  it('names who you are: each linked identity as login@github or the Google name', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes());
    expect(doc.querySelector('[data-field="display-name"]')!.textContent).toBe('Ada Fixture');
    const ids = Object.fromEntries(Array.from(doc.querySelectorAll('[data-identity]')).map((l) => [l.getAttribute('data-identity'), l.textContent]));
    expect(ids).toEqual({ google: 'Ada Fixture', github: 'ada-gh@github' });
    expect(doc.querySelector('[data-row="sign-in"]')).toBeNull();
  });

  it('lists the plugins read-only: name, version or commit, on or off', async () => {
    const { doc, calls } = await open('index.html', '/', signedInRoutes());
    expect(calls.some((c) => c.method === 'GET' && c.path === '/v1/plugins')).toBe(true);
    const rows = Array.from(doc.querySelectorAll('#plugins li[data-plugin]')).map((li) => [li.getAttribute('data-plugin'), li.textContent]);
    expect(rows).toEqual([
      ['agency-plugin-notes', 'agency-plugin-notes · version ^1.2.0on'],
      ['agency-plugin-calendar', 'agency-plugin-calendar · commit 0123456789aboff'],
    ]);
    expect(doc.querySelector('li[data-plugin="agency-plugin-calendar"]')!.getAttribute('data-enabled')).toBe('false');
    expect(doc.querySelector('#plugins button, #plugins input, #plugins a')).toBeNull();
    expect(calls.some((c) => c.method === 'PUT' && c.path === '/v1/plugins')).toBe(false);
  });

  it('says there are no plugins yet when the list is empty', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes({ 'GET /v1/plugins': { body: { revision: 0, plugins: [] } } }));
    expect(doc.querySelector('#plugins [data-role="no-plugins"]')).not.toBeNull();
    expect(doc.querySelectorAll('#plugins li[data-plugin]')).toHaveLength(0);
  });

  it('lists the servers (name, when last registered), without the removed one, each with Remove', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes());
    expect(doc.querySelectorAll('#devices li[data-device]')).toHaveLength(2);
    const linux = doc.querySelector('li[data-device="dev_linuxadaaaaaaaaaaaaaaaa"]')!;
    expect(linux.textContent).toContain('quiet-otter-41');
    expect(linux.textContent).toContain('Linux x86_64');
    expect(linux.textContent).toContain('last registered 2026-11-04 22:31 UTC');
    expect(linux.textContent).not.toContain('last seen');
    expect(linux.querySelector('[data-action="revoke-device"]')!.textContent).toBe('Remove');
    expect(doc.querySelector('li[data-device="dev_oldadaaaaaaaaaaaaaaaaaa"]')).toBeNull();
    expect(doc.querySelector('[data-explain]')).toBeNull();
  });

  it('says there are no servers yet when none is signed in', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes({ 'GET /v1/devices': { body: [devices[2]] } }));
    expect(doc.querySelector('#devices [data-role="no-servers"]')).not.toBeNull();
  });

  it('shows browser sessions only; a server’s session goes with the server', async () => {
    const { doc, calls } = await open('index.html', '/', signedInRoutes());
    expect(doc.querySelector('li[data-session="sess-browser-ada-1"]')!.textContent).toContain('This browser');
    expect(doc.querySelector('li[data-session="sess-browser-ada-1"] [data-action="revoke-session"]')).toBeNull();
    expect(doc.querySelector('li[data-session="sess-browser-ada-2"] [data-action="revoke-session"]')).not.toBeNull();
    expect(doc.querySelector('li[data-session="sess-device-a"]')).toBeNull();
    expect(calls.some((c) => c.path === '/api/auth/list-sessions')).toBe(false);
    expect(doc.documentElement.outerHTML).not.toContain('tok-');
  });

  it('does not offer deletion with incomplete service counts', async () => {
    const sessionsDown = await open('index.html', '/', signedInRoutes({ 'GET /v1/sessions': { status: 503, body: { message: 'Sessions could not be loaded.' } } }));
    expect(sessionsDown.doc.querySelector('[role="alert"]')!.textContent).toBe('Sessions could not be loaded.');
    expect(sessionsDown.doc.querySelector('[data-action="delete-account"]')).toBeNull();
    const pluginsDown = await open('index.html', '/', signedInRoutes({ 'GET /v1/plugins': { status: 503, body: { message: 'Plugins could not be loaded.' } } }));
    expect(pluginsDown.doc.querySelector('[data-action="delete-account"]')).toBeNull();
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
    const body = posts(calls, '/api/auth/link-social')[0].body;
    expect(body).toMatchObject({ provider: 'github', callbackURL: '/#links', errorCallbackURL: '/' });
    expect(navigations).toEqual(['http://127.0.0.1:4811/login/oauth/authorize?x=1']);
  });

  it('Unlink uses the domain link id and never a provider subject or email', async () => {
    const { doc, calls } = await open('index.html', '/', signedInRoutes({ 'POST /v1/me/links/link_githubadaaaaaaaaaaaaaa/unlink': { body: { status: true } } }));
    click(doc.querySelector('[data-action="unlink"][data-provider="github"]'));
    await flush();
    expect(posts(calls, '/v1/me/links/link_githubadaaaaaaaaaaaaaa/unlink')[0].body).toEqual({});
  });

  it('Remove a server, sign out another browser, sign out the others and sign out post the right routes', async () => {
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
    expect(posts(calls, '/v1/sessions/revoke-others')[0].body).toEqual({ includeDevices: false });
    click(doc.querySelector('[data-action="sign-out"]'));
    await flush();
    expect(posts(calls, '/api/auth/sign-out')).toHaveLength(1);
    expect(navigations).toEqual(['/signin']);
  });

  describe('where an action needs a recent sign-in, the page sends the person through sign-in and back', () => {
    it('removing a server', async () => {
      const page = await open('index.html', '/', signedInRoutes({ 'POST /v1/devices/dev_darwinadaaaaaaaaaaaaaaa/revoke': freshRefusal, ...signInAgain }));
      click(page.doc.querySelector('[data-action="revoke-device"][data-device="dev_darwinadaaaaaaaaaaaaaaa"]'));
      await flush();
      await expectFreshSignIn(page, '/#devices', '#devices'); // beside the button that was pressed, not at the top of the page
    });
    it('unlinking a sign-in', async () => {
      const page = await open('index.html', '/', signedInRoutes({ 'POST /v1/me/links/link_githubadaaaaaaaaaaaaaa/unlink': freshRefusal, ...signInAgain }));
      click(page.doc.querySelector('[data-action="unlink"][data-provider="github"]'));
      await flush();
      await expectFreshSignIn(page, '/#links', '#links');
    });
    it('linking a sign-in', async () => {
      const page = await open('index.html', '/', signedInRoutes({ 'GET /v1/me': { body: account('google') }, 'POST /api/auth/link-social': freshRefusal, ...signInAgain }));
      click(page.doc.querySelector('[data-action="link"][data-provider="github"]'));
      await flush();
      await expectFreshSignIn(page, '/#links', '#links', ['google']);
    });
    it('deleting the account (the dialog comes back open)', async () => {
      const page = await open('index.html', '/#delete', signedInRoutes({ 'DELETE /v1/me': freshRefusal, ...signInAgain }));
      const dialog = page.doc.getElementById('delete-dialog')!;
      const input = dialog.querySelector('#delete-confirmation') as HTMLInputElement;
      input.value = CONFIRMATION_KEYWORD;
      input.dispatchEvent(new page.win.Event('input'));
      (dialog.querySelector('.delete-account-button') as HTMLButtonElement).click();
      await flush();
      expect(page.navigations).toEqual([]);
      await expectFreshSignIn(page, '/#delete', '#delete-dialog');
    });
    it('offers only the sign-ins the account has', async () => {
      const page = await open('index.html', '/', signedInRoutes({ 'GET /v1/me': { body: account('google') }, 'POST /v1/devices/dev_darwinadaaaaaaaaaaaaaaa/revoke': freshRefusal }));
      click(page.doc.querySelector('[data-action="revoke-device"][data-device="dev_darwinadaaaaaaaaaaaaaaa"]'));
      await flush();
      expect(Array.from(page.doc.querySelectorAll('[data-fresh-provider]')).map((b) => b.getAttribute('data-fresh-provider'))).toEqual(['google']);
    });
  });

  it('a server-credential refusal is said in words', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes({ 'POST /v1/me/links/link_githubadaaaaaaaaaaaaaa/unlink': { status: 403, body: { error: 'browser_session_required' } } }));
    click(doc.querySelector('[data-action="unlink"][data-provider="github"]'));
    await flush();
    expect(doc.querySelector('#links [data-role="action-error"]')!.textContent).toMatch(/in a browser/);
  });

  it('a refused action is answered in its own section, one answer at a time', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes({
      'POST /v1/devices/dev_darwinadaaaaaaaaaaaaaaa/revoke': { status: 404, body: { error: 'not_found' } },
      'DELETE /v1/sessions/sess-browser-ada-2': { status: 404, body: { error: 'not_found' } },
      'POST /api/auth/sign-out': { throws: true },
    }));
    const shown = () => Array.from(doc.querySelectorAll<HTMLElement>('[data-role="action-error"]')).filter((e) => !e.hidden).map((e) => `${e.closest('section')!.id}: ${e.textContent}`);
    click(doc.querySelector('[data-action="revoke-device"][data-device="dev_darwinadaaaaaaaaaaaaaaa"]'));
    await flush();
    expect(shown()).toEqual([`devices: ${REFUSAL_MESSAGES.not_found}`]);
    click(doc.querySelector('li[data-session="sess-browser-ada-2"] [data-action="revoke-session"]'));
    await flush();
    expect(shown()).toEqual([`sessions: ${REFUSAL_MESSAGES.not_found}`]);
    click(doc.querySelector('[data-action="sign-out"]'));
    await flush();
    expect(shown()).toEqual(['actions: The account service did not answer.']);
  });

  it('a browser that turns out to be signed out is told so, with a way back in, on the page and in the dialog', async () => {
    const gone = { status: 401, body: { error: 'unauthorized' } };
    const page = await open('index.html', '/', signedInRoutes({ 'POST /v1/devices/dev_darwinadaaaaaaaaaaaaaaa/revoke': gone, 'DELETE /v1/me': gone, ...signInAgain }));
    click(page.doc.querySelector('[data-action="revoke-device"][data-device="dev_darwinadaaaaaaaaaaaaaaa"]'));
    await flush();
    const prompt = page.doc.querySelector('#devices [data-role="fresh-signin"]')!;
    expect(prompt.querySelector('p')!.textContent).toBe(SIGNED_OUT_TEXT);
    expect(page.doc.querySelector('main')!.textContent).not.toContain('unauthorized');
    click(page.doc.querySelector('[data-action="delete-account"]'));
    const dialog = page.doc.getElementById('delete-dialog')!;
    const input = dialog.querySelector('#delete-confirmation') as HTMLInputElement;
    input.value = CONFIRMATION_KEYWORD;
    input.dispatchEvent(new page.win.Event('input'));
    (dialog.querySelector('.delete-account-button') as HTMLButtonElement).click();
    await flush();
    expect(dialog.querySelector('[data-role="fresh-signin"] p')!.textContent).toBe(SIGNED_OUT_TEXT);
    expect(dialog.textContent).not.toContain('unauthorized');
    click(dialog.querySelector('[data-fresh-provider="github"]'));
    await flush();
    expect(posts(page.calls, '/api/auth/sign-in/social')[0].body).toMatchObject({ provider: 'github', callbackURL: '/#delete' });
  });

  it('no refusal shows its code: every code the service can answer with has words', async () => {
    const codes = ['invalid_request', 'unauthorized', 'device_revoked', 'session_revoked', 'forbidden', 'csrf', 'device_session_required', 'browser_session_required', 'not_found', 'link_conflict',
      'provider_already_linked', 'last_link', 'account_not_empty', 'precondition_failed', 'payload_too_large', 'plugin_rejected', 'precondition_required', 'too_many_requests', 'internal', 'a_code_nobody_planned'];
    for (const code of codes) {
      const status = code === 'internal' ? 500 : code === 'unauthorized' ? 400 : 409; // 401 has its own prompt, tested above
      const { doc } = await open('index.html', '/', signedInRoutes({ 'POST /v1/me/links/link_githubadaaaaaaaaaaaaaa/unlink': { status, body: { error: code } } }));
      click(doc.querySelector('[data-action="unlink"][data-provider="github"]'));
      await flush();
      const said = doc.querySelector('#links [data-role="action-error"]')!.textContent!;
      expect(said, code).toMatch(/^[A-Z].*\.$/);
      expect(said, code).not.toContain(code);
      expect(said, code).not.toMatch(/[a-z]_[a-z]/);
      expect(said, code).toBe(Object.hasOwn(REFUSAL_MESSAGES, code) ? REFUSAL_MESSAGES[code] : refusalFallback(status));
    }
  });

  it('coming back to /#devices after a sign-in goes to that section, which the browser could not find while the page was empty', async () => {
    const dom = loadPage('index.html', '/#devices');
    const scrolled: string[] = [];
    dom.window.Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    const f = fakeFetch(signedInRoutes());
    await mountPage(makeEnv(dom, f).env);
    await flush();
    allCalls.push(...f.calls);
    expect(scrolled).toEqual(['devices']);
  });

  it('a browser session is named as a person names a browser, not by its user-agent line', async () => {
    expect(browserName('Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0')).toBe('Firefox on Linux');
    expect(browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15')).toBe('Safari on macOS');
    expect(browserName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1')).toBe('Safari on iOS');
    expect(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0')).toBe('Edge on Windows');
    expect(browserName('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36')).toBe('Chrome on Android');
    expect(browserName('curl/8.9.1')).toBe('curl/8.9.1'); // not a browser the page knows: the line as it is
    expect(browserName(undefined)).toBe('Unknown browser');
    const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    const { doc } = await open('index.html', '/', signedInRoutes({ 'GET /v1/sessions': { body: sessions.map((s) => ({ ...s, userAgent: ua })) } }));
    expect(Array.from(doc.querySelectorAll('#sessions .session-agent')).map((e) => e.textContent)).toEqual(['Chrome on Linux', 'Chrome on Linux']);
    expect(doc.getElementById('sessions')!.textContent).not.toContain('Mozilla');
  });

  it('the words under Sign-in methods and on the sign-in card are plain: no "provider’s own id"', async () => {
    const { doc } = await open('index.html', '/', signedInRoutes());
    expect(doc.querySelector('#links > p')!.textContent).toBe(SIGNIN_METHODS_TEXT);
    const out = await open('signin.html', '/signin', signedOutRoutes());
    expect(out.doc.querySelector('[data-row="sign-in"] .description')!.textContent).toBe(SIGNIN_DESCRIPTION);
    for (const t of [SIGNIN_METHODS_TEXT, SIGNIN_DESCRIPTION]) {
      expect(t).not.toMatch(/own id|provider’s/);
      expect(t).toMatch(/two separate sign-ins, even when both use the same e-mail address/);
    }
  });

  it('the deletion dialog is an explicit "are you sure?" step: counts, and the keyword', async () => {
    const { doc, calls, navigations, win } = await open(
      'index.html',
      '/',
      signedInRoutes({ 'DELETE /v1/me': { body: { ok: true, devices: 2, links: 2, sessions: 3 } } }),
    );
    const dialog = doc.getElementById('delete-dialog')!;
    expect(dialog.hidden).toBe(true);
    click(doc.querySelector('[data-action="delete-account"]'));
    expect(dialog.hidden).toBe(false);
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.querySelector('h2')!.textContent).toMatch(/^Are you sure/);
    const counts = Object.fromEntries(Array.from(dialog.querySelectorAll('li[data-count]')).map((l) => [l.getAttribute('data-count'), l.textContent]));
    expect(counts.devices).toBe('2 signed-in servers (each is signed out)'); // the removed one is already gone
    expect(Object.keys(counts).sort()).toEqual(['devices', 'links', 'plugins', 'sessions']);
    expect(counts.links).toBe('2 sign-in methods (Google, GitHub)');
    expect(counts.sessions).toBe('2 browser sessions'); // a server's session is counted with its server
    expect(counts.plugins).toBe('Your plugin list (2 plugins)');
    expect(dialog.textContent).not.toMatch(/first-party|device session/);
    expect(dialog.querySelector('label[for="delete-confirmation"]')!.textContent).toBe('To confirm, type DELETE in capital letters');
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

  it('the deletion dialog names only the sign-ins the account has', async () => {
    const { doc } = await open('index.html', '/#delete', signedInRoutes({ 'GET /v1/me': { body: account('google') }, 'GET /v1/devices': { body: [] }, 'GET /v1/plugins': { body: { revision: 0, plugins: [] } } }));
    const counts = Object.fromEntries(Array.from(doc.querySelectorAll('#delete-dialog li[data-count]')).map((l) => [l.getAttribute('data-count'), l.textContent]));
    expect(counts).toEqual({ plugins: 'Your plugin list (0 plugins)', devices: '0 signed-in servers', links: '1 sign-in method (Google)', sessions: '2 browser sessions' });
    expect(deletionItems({ plugins: 1, devices: 1, links: 1, sessions: 1 }, ['github']).map((i) => i.text)).toEqual(['Your plugin list (1 plugin)', '1 signed-in server (it is signed out)', '1 sign-in method (GitHub)', '1 browser session']);
  });

  it('a failed deletion shows the error and re-enables the dialog', async () => {
    const { doc, calls, navigations, win } = await open(
      'index.html',
      '/#delete',
      signedInRoutes({ 'DELETE /v1/me': { status: 400, body: { code: 'SERVER_BUSY', message: 'Try again later' } } }),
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
    expect(dialog.querySelector('[data-role="deletion-error"]')!.textContent).toBe('Try again later');
    expect((dialog.querySelector('.delete-account-button') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('/ account page after a link whose sign-in another account holds', () => {
  const url = `/?error=${ALREADY_LINKED_ERROR}`;
  const other = {
    id: 'link_otherghaaaaaaaaaaaaaaa',
    accountId: 'acct_otherrrrrrrrrrrrrrrrrr',
    provider: 'github',
    subject: '4100002',
    providerLogin: 'other-gh',
    displayName: 'Other Person',
    linkedAt: '2026-11-05T10:00:00Z',
    lastSeenAt: '2026-11-05T10:00:00Z',
  };
  const offer = (over: Record<string, unknown> = {}, counts = { plugins: 0, devices: 0 }) => ({
    identity: other,
    account: { id: other.accountId, createdAt: '2026-11-05T10:00:00Z', displayName: 'Other Person', links: [other], ...counts },
    refusal: null,
    expiresAt: '2026-12-01T12:10:00Z',
    ...over,
  });
  const offerRoutes = (o: unknown, extra: Record<string, import('./helpers.ts').Route> = {}) =>
    signedInRoutes({ 'GET /v1/me': { body: account('google') }, 'GET /v1/me/takeover': { body: o }, ...extra });

  it('an empty account: asks "are you sure?", and Yes POSTs the takeover', async () => {
    const { doc, calls, navigations } = await open('index.html', url, offerRoutes(offer(), { 'POST /v1/me/takeover': { body: { ok: true, link: other } } }));
    expect(calls.some((c) => c.method === 'GET' && c.path === '/v1/me/takeover')).toBe(true);
    const card = doc.getElementById('takeover')!;
    expect(card.getAttribute('data-refusal')).toBe('none');
    expect(card.textContent).toContain('other-gh@github (GitHub)');
    expect(card.textContent).toContain('holds no plugins and no servers');
    expect(card.textContent).toContain('Are you sure?');
    expect(card.querySelector('[data-role="takeover-others"]')).toBeNull(); // that account has no other sign-in
    expect(posts(calls, '/v1/me/takeover')).toHaveLength(0); // nothing happens until the person says yes
    click(card.querySelector('[data-action="takeover-confirm"]'));
    await flush();
    expect(posts(calls, '/v1/me/takeover')).toHaveLength(1);
    expect(navigations).toEqual(['/#links']);
  });

  it('an empty account with a second sign-in: says that sign-in loses its account too', async () => {
    const second = { ...other, id: 'link_othergoaaaaaaaaaaaaaaa', provider: 'google', subject: '100000000000000000009', providerLogin: undefined, displayName: 'Other Person' };
    const o = offer();
    const { doc } = await open('index.html', url, offerRoutes({ ...o, account: { ...o.account, links: [other, second] } }));
    expect(doc.querySelector('#takeover [data-role="takeover-others"]')!.textContent).toBe(
      'That account also has Other Person (Google) as a sign-in. It is deleted with the account: signing in with it afterwards starts a new, empty account.',
    );
  });

  it('No cancels the offer with DELETE /v1/me/takeover and takes nothing over', async () => {
    const { doc, calls, navigations } = await open('index.html', url, offerRoutes(offer(), { 'DELETE /v1/me/takeover': { body: { ok: true } } }));
    click(doc.querySelector('[data-action="takeover-cancel"]'));
    await flush();
    expect(calls.filter((c) => c.method === 'DELETE' && c.path === '/v1/me/takeover')).toHaveLength(1);
    expect(posts(calls, '/v1/me/takeover')).toHaveLength(0);
    expect(navigations).toEqual(['/#links']);
  });

  it('an account that holds something: the plain refusal, no way to take it over', async () => {
    const { doc, calls } = await open('index.html', url, offerRoutes(offer({ refusal: 'account_not_empty' }, { plugins: 4, devices: 1 }), { 'DELETE /v1/me/takeover': { body: { ok: true } } }));
    const card = doc.getElementById('takeover')!;
    expect(card.getAttribute('data-refusal')).toBe('account_not_empty');
    expect(card.textContent).toContain('4 plugins and 1 signed-in server');
    expect(card.textContent).toContain('never merged');
    expect(card.querySelector('[data-action="takeover-confirm"]')).toBeNull();
    click(card.querySelector('[data-action="takeover-cancel"]'));
    await flush();
    expect(calls.filter((c) => c.method === 'DELETE' && c.path === '/v1/me/takeover')).toHaveLength(1);
  });

  it('a provider this account already has: said plainly, no takeover', async () => {
    const { doc } = await open('index.html', url, offerRoutes(offer({ refusal: 'provider_already_linked' })));
    const card = doc.getElementById('takeover')!;
    expect(card.textContent).toContain('already has a GitHub sign-in');
    expect(card.querySelector('[data-action="takeover-confirm"]')).toBeNull();
  });

  it('no offer (404): the plain message, no takeover card', async () => {
    const { doc } = await open('index.html', url, signedInRoutes({ 'GET /v1/me/takeover': { status: 404, body: { error: 'not_found' } } }));
    expect(doc.getElementById('takeover')).toBeNull();
    expect(doc.querySelector('[data-role="page-error"]')!.textContent).toMatch(/already belongs to a different account/);
  });

  it('confirming when the other account has filled up meanwhile: refused with its counts', async () => {
    const { doc, navigations } = await open('index.html', url, offerRoutes(offer(), { 'POST /v1/me/takeover': { status: 409, body: { error: 'account_not_empty', plugins: 2, devices: 0 } } }));
    click(doc.querySelector('[data-action="takeover-confirm"]'));
    await flush();
    expect(doc.querySelector('[data-role="takeover-error"]')!.textContent).toMatch(/2 plugins and 0 signed-in servers/);
    expect(navigations).toEqual([]);
  });

  it('confirming an offer that expired (404)', async () => {
    const { doc } = await open('index.html', url, offerRoutes(offer(), { 'POST /v1/me/takeover': { status: 404, body: { error: 'not_found' } } }));
    click(doc.querySelector('[data-action="takeover-confirm"]'));
    await flush();
    expect(doc.querySelector('[data-role="takeover-error"]')!.textContent).toMatch(/expired/);
  });

  it('confirming needs a recent sign-in: sign in again and come back to the offer', async () => {
    const page = await open('index.html', url, offerRoutes(offer(), { 'POST /v1/me/takeover': freshRefusal, ...signInAgain }));
    click(page.doc.querySelector('[data-action="takeover-confirm"]'));
    await flush();
    await expectFreshSignIn(page, `/?error=${ALREADY_LINKED_ERROR}`, '#takeover', ['google']); // the account's own sign-in is Google only
  });

  it('other ?error= codes on the account page: a known one in words, an unknown one never echoed', async () => {
    const known = await open('index.html', '/?error=access_denied', signedInRoutes());
    expect(known.doc.querySelector('[data-role="page-error"]')!.textContent).toBe('The provider did not approve the sign-in.');
    expect(known.calls.some((c) => c.path === '/v1/me/takeover')).toBe(false);
    const unknown = await open('index.html', `/?error=${encodeURIComponent('<b>call 555-0100</b>')}`, signedInRoutes());
    expect(unknown.doc.querySelector('[data-role="page-error"]')!.textContent).toBe(SIGNIN_ERROR_UNKNOWN);
  });
});

describe('/deleted', () => {
  it('says the account is gone and how to remove the access at GitHub and Google', async () => {
    const { doc } = await open('deleted.html', '/deleted', signedOutRoutes());
    expect(doc.querySelector('h1')!.textContent).toBe('Your account is deleted');
    const text = doc.querySelector('main')!.textContent!;
    // The steps as GitHub and Google give them, each with the address of the page where they start, and the name
    // the app has there.
    expect(text).toContain('GitHub: open Settings, Applications, Authorized GitHub Apps, find agency.agency and choose Revoke.');
    expect(text).toContain('Google: open your Google Account’s linked apps page, choose Sign in with Google, then agency.agency, then See details, then Stop using Sign in with Google.');
    expect(text).not.toContain('third-party connections');
    expect(text).not.toContain('the agency app');
    expect(doc.querySelector('main a[href="https://github.com/settings/apps/authorizations"]')!.textContent).toBe('Settings, Applications, Authorized GitHub Apps');
    expect(doc.querySelector('main a[href="https://myaccount.google.com/linkedapps"]')!.textContent).toBe('your Google Account’s linked apps page');
    expect(doc.querySelector('a[href="/signin"]')).not.toBeNull();
  });
});

describe('/privacy', () => {
  it('names who runs the service, the contact, what is and is not stored, how to delete, and the source', async () => {
    const { doc, calls } = await open('privacy.html', '/privacy', signedOutRoutes());
    const text = doc.querySelector('main')!.textContent!;
    expect(text).toContain('run by Thomas Mecattaf');
    expect(doc.querySelector('main a[href="mailto:support@agency.agency"]')).not.toBeNull();
    for (const stored of ['permanent id', 'login', 'display name', 'address of your profile picture', 'plugin list', 'host name', 'IP address', 'rough location', 'last registered', 'sessions']) expect(text, stored).toContain(stored);
    // The heartbeat writes nothing, so no last-seen time is stored or claimed.
    expect(text).not.toContain('last seen');
    for (const unstored of ['e-mail address', 'refresh or ID tokens', 'Keys', 'contents of your files']) expect(text, unstored).toContain(unstored);
    expect(text).toContain('Delete account');
    // What the first text left out: the records with a short life, the host's own log, and the second cookie.
    for (const said of [
      'versions of agency and Node.js',
      'the name of the browser or program',
      'A list of what happened to the account',
      'Every server stays on record until the account is deleted; one that was removed, or that logged out, is marked as removed.',
      '15 minutes at most',
      'A daily clean-up removes whatever has expired that nothing removed sooner.',
      // A sign-in that ran out unused is not signed out: its row keeps the secret until it is presented again.
      'A session that ran out after six months unused keeps its secret, its IP address and the name of the browser or program until it is presented again',
      // The rate limit counts requests by IP address.
      'a count of such requests from the same IP address, for one minute',
      // The host's log holds the request's headers, less the two Cloudflare hides.
      'the request’s headers, such as the name of the browser or program (Cloudflare hides the sign-in secret and the cookie)',
      'a fingerprint of its old credential, for 180 days',
      'for the 10 minutes the question waits',
      'The service runs on Cloudflare, which keeps a log of every request for 7 days',
      'The address requested can contain a server’s sign-in code',
      'The host’s log cannot be edited',
      'Everything under “What is stored” is removed at once, and with it the short-lived records that belong to the account.',
      'One cookie keeps you signed in. A second one lasts five minutes while you sign in with GitHub or Google',
    ]) expect(text, said).toContain(said);
    expect(text).not.toMatch(/One cookie, which/);
    expect(Array.from(doc.querySelectorAll('main h2')).map((h) => h.textContent)).toEqual(['What is stored', 'What is kept for a short time', 'What the host records', 'What is not stored', 'Cookies', 'Delete everything', 'Source']);
    expect(doc.querySelector('main a[href="https://github.com/agency-agency/agency"]')).not.toBeNull();
    expect(calls.map((c) => c.path)).toEqual(['/v1/health']);
  });
});

describe('the footer on every page', () => {
  const pages: Array<[string, string]> = [
    ['signin.html', '/signin'],
    ['device.html', '/device'],
    ['deleted.html', '/deleted'],
    ['index.html', '/'],
    ['privacy.html', '/privacy'],
  ];
  for (const [file, url] of pages) {
    it(`${url} has the one-line footer`, async () => {
      const { doc } = await open(file, url, signedInRoutes());
      const foot = doc.querySelectorAll('footer.site-footer');
      expect(foot).toHaveLength(1);
      expect(foot[0].textContent).toBe('agency.agency · run by Thomas Mecattaf · support@agency.agency · source on GitHub · privacy');
      expect(foot[0].querySelector('a[href="mailto:support@agency.agency"]')).not.toBeNull();
      expect(foot[0].querySelector('a[href="https://github.com/agency-agency/agency"]')).not.toBeNull();
      expect(foot[0].querySelector('a[href="/privacy"]')).not.toBeNull();
    });
  }
});

describe('privacy: no email on any page', () => {
  // signedInRoutes() deliberately returns an email in get-session, so the pages' filtering is tested.
  const pages: Array<[string, string]> = [
    ['signin.html', '/signin'],
    ['device.html', '/device?user_code=ABCD1234'],
    ['deleted.html', '/deleted'],
    ['index.html', '/'],
    ['privacy.html', '/privacy'],
  ];
  for (const [file, url] of pages) {
    it(`${url} prints no email`, async () => {
      const { doc } = await open(file, url, signedInRoutes({ 'GET /api/auth/device?user_code=ABCD1234': { body: { status: 'pending' } } }));
      expect(withoutOurAddresses(doc.documentElement.outerHTML)).not.toContain('@');
      expect(doc.documentElement.outerHTML).not.toContain(EMAIL);
      if (file === 'index.html') {
        click(doc.querySelector('[data-action="delete-account"]'));
        expect(withoutOurAddresses(doc.documentElement.outerHTML)).not.toContain('@');
      }
    });
  }

  it('the owner’s details view offers no email reveal: the service stores no email', async () => {
    const { doc, calls } = await open('index.html', '/', signedInRoutes());
    await flush();
    expect(doc.querySelector('[data-action="reveal-emails"]')).toBeNull();
    expect(doc.querySelector('[data-field="email"]')).toBeNull();
    expect([...new Set(calls.filter((c) => c.path.startsWith('/v1/me')).map((c) => c.path))]).toEqual(['/v1/me']);
    expect(withoutOurAddresses(doc.documentElement.outerHTML)).not.toContain('@');
  });
});

describe('pages call /v1/* and /api/auth/* only', () => {
  it('every recorded fetch in this file went to an allowed path', () => {
    expect(allCalls.length).toBeGreaterThan(50);
    for (const c of allCalls) expect(c.path).toMatch(/^\/(v1|api\/auth)\//);
  });
});
