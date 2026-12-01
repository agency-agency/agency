// /signin renders from GET /v1/signin-options. GitHub is the live button; Google on the
// waitlist becomes a "join the waitlist" button that reveals an email form posting to /v1/waitlist.
// The form is built by the script only in that state (pages.test.ts still asserts the fallback page
// has no input at all). #signin-invite and #waitlist-done are static, hidden <p> elements in
// public/signin.html. jsdom + the fake fetch from ./helpers.ts; no service runs.
import { describe, expect, it } from 'vitest';
import { mountPage } from '../src/browser/main.ts';
import { fakeFetch, flush, loadPage, makeEnv, signedOutRoutes, type Call } from './helpers.ts';

const WAITLIST = { providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'waitlist' }], inviteOnly: true };
const OPEN = { providers: [{ provider: 'github', state: 'enabled' }, { provider: 'google', state: 'enabled' }], inviteOnly: false };

async function open(url: string, routes: Parameters<typeof fakeFetch>[0]) {
  const dom = loadPage('signin.html', url);
  const f = fakeFetch(routes);
  const t = makeEnv(dom, f);
  await mountPage(t.env);
  await flush();
  return { ...t, calls: f.calls };
}
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);

describe('/signin with Google on the waitlist', () => {
  it('shows GitHub as the only provider button and a Google waitlist button, GitHub first', async () => {
    const { doc } = await open('/signin', signedOutRoutes({ 'GET /v1/signin-options': { body: WAITLIST } }));
    const buttons = Array.from(doc.querySelectorAll('#signin-buttons button'));
    expect(buttons.map((b) => b.getAttribute('data-provider') ?? `waitlist:${b.getAttribute('data-waitlist')}`)).toEqual(['github', 'waitlist:google']);
    expect(buttons[0].textContent).toBe('Continue with GitHub');
    expect(buttons[1].textContent).toBe('Join the Google sign-in waitlist');
  });

  it('keeps the waitlist form hidden until the button is pressed, then posts the address once', async () => {
    const { doc, calls } = await open('/signin', signedOutRoutes({
      'GET /v1/signin-options': { body: WAITLIST },
      'POST /v1/waitlist': { status: 202, body: { ok: true } },
    }));
    const form = doc.getElementById('waitlist-form') as HTMLFormElement;
    expect(form.hidden).toBe(true);
    (doc.querySelector('button[data-waitlist="google"]') as HTMLButtonElement).click();
    expect(form.hidden).toBe(false);
    const input = form.querySelector('input[type="email"][name="email"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.required).toBe(true);
    input.value = 'shared-person@example.invalid';
    form.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('submit', { cancelable: true, bubbles: true }));
    await flush();
    expect(posts(calls, '/v1/waitlist')).toEqual([{ method: 'POST', path: '/v1/waitlist', body: { email: 'shared-person@example.invalid' } }]);
    expect(form.hidden).toBe(true);
    const done = doc.getElementById('waitlist-done')!;
    expect(done.hidden).toBe(false);
    expect(done.textContent).toBe("You're on the list. We'll let you know when Google sign-in opens.");
  });

  it('reports a refused address in the error line and keeps the form open', async () => {
    const { doc } = await open('/signin', signedOutRoutes({
      'GET /v1/signin-options': { body: WAITLIST },
      'POST /v1/waitlist': { status: 400, body: { error: 'invalid_request' } },
    }));
    (doc.querySelector('button[data-waitlist="google"]') as HTMLButtonElement).click();
    const form = doc.getElementById('waitlist-form') as HTMLFormElement;
    (form.querySelector('input[name="email"]') as HTMLInputElement).value = 'not-an-address';
    form.dispatchEvent(new (doc.defaultView as Window & typeof globalThis).Event('submit', { cancelable: true, bubbles: true }));
    await flush();
    const err = doc.getElementById('signin-error')!;
    expect(err.hidden).toBe(false);
    expect(err.textContent).toBe('That address could not be added to the waitlist. Check it and try again.');
    expect(form.hidden).toBe(false);
    expect(doc.getElementById('waitlist-done')!.hidden).toBe(true);
  });

  it('says the beta is invite-only when the service says so', async () => {
    const invite = await open('/signin', signedOutRoutes({ 'GET /v1/signin-options': { body: WAITLIST } }));
    const note = invite.doc.getElementById('signin-invite')!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe('Agency is in an invite-only beta. Sign-in works for invited GitHub accounts.');
    const openBeta = await open('/signin', signedOutRoutes({ 'GET /v1/signin-options': { body: OPEN } }));
    expect(openBeta.doc.getElementById('signin-invite')!.hidden).toBe(true);
  });
});

describe('/signin other states', () => {
  it('with both providers enabled shows two provider buttons, GitHub first, and no waitlist button', async () => {
    const { doc } = await open('/signin', signedOutRoutes({ 'GET /v1/signin-options': { body: OPEN } }));
    expect(Array.from(doc.querySelectorAll('#signin-buttons button[data-provider]')).map((b) => b.getAttribute('data-provider'))).toEqual(['github', 'google']);
    expect(doc.querySelectorAll('button[data-waitlist]').length).toBe(0);
  });

  it('explains not_invited from the callback', async () => {
    const { doc } = await open('/signin?error=not_invited', signedOutRoutes({ 'GET /v1/signin-options': { body: WAITLIST } }));
    expect(doc.getElementById('signin-error')!.textContent).toBe('This GitHub account is not on the invite list for the Agency beta yet.');
  });

  it('when /v1/signin-options is unavailable, falls back to both provider buttons and builds no form', async () => {
    const { doc } = await open('/signin', signedOutRoutes());
    expect(Array.from(doc.querySelectorAll('#signin-buttons button[data-provider]')).map((b) => b.getAttribute('data-provider'))).toEqual(['google', 'github']);
    expect(doc.getElementById('waitlist-form')).toBeNull(); // the form exists only while Google is on the waitlist
    expect(doc.querySelectorAll('input').length).toBe(0);
    expect(doc.getElementById('signin-invite')!.hidden).toBe(true);
  });
});
