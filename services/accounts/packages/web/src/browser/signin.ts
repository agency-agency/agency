/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// Adapted from brave/brave-core commit 84e90897bda2c9ef179c108ebe735ff066d93cf6
// components/brave_account/resources/brave_account_entry_dialog{.ts,.html.ts} and
// brave_account_logged_out_row.html.ts (Copyright (c) 2024-2026 The Brave Authors): the entry dialog's
// title + description + two stacked buttons, and the logged-out row's title / description / "Get started".
// Changes: the create-account and email/password sign-in buttons are replaced by "Sign in with GitHub" and
// "Sign in with Google", which start the provider flow; no OPAQUE, password or OTP pieces were taken. The card
// is built here for /signin and for the account page's signed-out view, and the prompt to sign in again (a recent
// sign-in is needed, or the browser was signed out) reuses its buttons.
import type { Provider } from '@cordis-accounts/contracts';
import { ApiError, getSession, postJson, redirectTarget } from './api.ts';
import { byId, h, redactEmails, safeNext, showError, type PageEnv } from './dom.ts';

export const PROVIDERS: ReadonlyArray<{ provider: Provider; label: string }> = [
  { provider: 'github', label: 'Sign in with GitHub' },
  { provider: 'google', label: 'Sign in with Google' },
];

/** The one line about two accounts: sign in with the first, then link the second from the account page. */
export const ALREADY_HAVE_ACCOUNT = 'Already have an account? Sign in with that one, then link the other from your account page.';

/** Under the title: the two ways in, and that the same e-mail address at both does not make them one. */
export const SIGNIN_DESCRIPTION = 'Sign in with GitHub or Google. They count as two separate sign-ins, even when both use the same e-mail address.';

/** Better Auth reports a failed callback as ?error=<code> on the error callback URL. */
export const SIGNIN_ERRORS: Readonly<Record<string, string>> = {
  account_already_linked_to_different_user: 'That sign-in already belongs to a different account. Accounts that hold something are never merged.',
  state_mismatch: 'The sign-in did not complete (the request expired or was opened twice). Try again.',
  please_restart_the_process: 'The sign-in did not complete. Try again.',
  access_denied: 'The provider did not approve the sign-in.',
};

/** What an `?error=` code that is not one of SIGNIN_ERRORS shows: the code itself is never echoed. */
export const SIGNIN_ERROR_UNKNOWN = 'The sign-in did not complete. Try again.';

/** The text for an `?error=` code: a known code's own, the fixed one for any other. */
export function signInErrorText(code: string): string {
  return Object.hasOwn(SIGNIN_ERRORS, code) ? SIGNIN_ERRORS[code] : SIGNIN_ERROR_UNKNOWN;
}

export async function startSignIn(env: PageEnv, provider: Provider, next: string, errorCallbackURL = '/signin'): Promise<void> {
  const data = await postJson<unknown>(env, '/api/auth/sign-in/social', {
    provider,
    callbackURL: next,
    errorCallbackURL,
  });
  const url = redirectTarget(data);
  if (!url) throw new ApiError(500, 'The service did not return a provider address.');
  env.navigate(url);
}

/** Said when the service answers `session_not_fresh` (the fresh sign-in rule is ten minutes: FRESH_SIGNIN_SECONDS). */
export const FRESH_SIGNIN_TEXT = 'This needs a sign-in from the last ten minutes. Sign in again: you come back here and can then do it.';
/** Said when the service answers 401: the browser was signed out (here, in another tab, or from another browser). */
export const SIGNED_OUT_TEXT = 'You are signed out. Sign in again: you come back here.';

/**
 * What an action that needs a recent sign-in shows when the service says `session_not_fresh`, and what any action
 * shows when the browser turns out to be signed out: a sentence and one button per sign-in the account has. The
 * button signs in again and returns to `returnTo`.
 */
export function renderFreshPrompt(env: PageEnv, providers: readonly Provider[], returnTo: string, sentence: string = FRESH_SIGNIN_TEXT): HTMLElement {
  const doc = env.document;
  const offered = PROVIDERS.filter((p) => providers.length === 0 || providers.includes(p.provider));
  const err = h(doc, 'span', { class: 'error', hidden: true, 'data-role': 'fresh-error' });
  const buttons = offered.map(({ provider, label }) => {
    const b = h(doc, 'button', { type: 'button', class: 'button small', 'data-fresh-provider': provider }, label);
    b.addEventListener('click', () => {
      b.disabled = true;
      startSignIn(env, provider, returnTo).catch((e: unknown) => {
        showError(err, e instanceof Error ? e.message : 'The sign-in could not start.');
        b.disabled = false;
      });
    });
    return b;
  });
  return h(doc, 'div', { 'data-role': 'fresh-signin' },
    h(doc, 'p', {}, sentence),
    h(doc, 'div', { class: 'buttons' }, ...buttons), err);
}

/** The sign-in card: two provider buttons, the line about two accounts, and a note when someone is already signed in. */
export function renderSignInCard(env: PageEnv, opts: { next: string; errorCode: string | null; checkSession?: boolean }): HTMLElement {
  const doc = env.document;
  const errorEl = h(doc, 'p', { id: 'signin-error', class: 'error', role: 'alert', hidden: true });
  const signedIn = h(doc, 'p', { id: 'signin-signed-in', class: 'note', hidden: true });
  if (opts.errorCode) showError(errorEl, signInErrorText(opts.errorCode));

  let busy = false;
  const buttons = h(doc, 'div', { id: 'signin-buttons', class: 'buttons stacked' });
  const setDisabled = (value: boolean) => {
    for (const x of Array.from(buttons.querySelectorAll('button'))) x.disabled = value;
  };
  buttons.replaceChildren(
    ...PROVIDERS.map(({ provider, label }) => {
      const b = h(doc, 'button', { type: 'button', class: `button provider provider-${provider}`, 'data-provider': provider }, label);
      b.addEventListener('click', () => {
        if (busy) return;
        busy = true;
        setDisabled(true);
        startSignIn(env, provider, opts.next).catch((e: unknown) => {
          showError(errorEl, e instanceof Error ? e.message : 'The sign-in could not start.');
          busy = false;
          setDisabled(false);
        });
      });
      return b;
    }),
  );

  (opts.checkSession === false ? Promise.resolve(null) : getSession(env))
    .then((s) => {
      if (!s) return;
      signedIn.replaceChildren(
        `You are already signed in${s.user.name ? ` as ${redactEmails(s.user.name)}` : ''}. `,
        h(doc, 'a', { href: opts.next }, opts.next === '/' ? 'Go to your account' : 'Continue'),
      );
      signedIn.hidden = false;
    })
    .catch(() => {
      // The banner reports an unreachable service; the buttons stay usable.
    });

  return h(doc, 'section', { class: 'card dialog entry-dialog', 'aria-labelledby': 'signin-title', 'data-row': 'sign-in' },
    h(doc, 'h1', { id: 'signin-title' }, 'Sign in'),
    h(doc, 'p', { class: 'description' }, SIGNIN_DESCRIPTION),
    errorEl,
    buttons,
    signedIn,
    h(doc, 'p', { id: 'signin-link-note', class: 'note' }, ALREADY_HAVE_ACCOUNT),
  );
}

export async function mountSignIn(env: PageEnv): Promise<void> {
  const params = new URLSearchParams(env.location.search);
  byId(env.document, 'signin-root').replaceChildren(renderSignInCard(env, { next: safeNext(params.get('next')), errorCode: params.get('error') }));
}
