/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// Adapted from brave/brave-core commit 84e90897bda2c9ef179c108ebe735ff066d93cf6
// components/brave_account/resources/brave_account_entry_dialog{.ts,.html.ts} and
// brave_account_logged_out_row.html.ts (Copyright (c) 2024-2026 The Brave Authors): the entry dialog's
// title + description + two stacked buttons, and the logged-out row's title / description / "Get started".
// Changes: the create-account and email/password sign-in buttons are replaced by "Continue with Google" and
// "Continue with GitHub", which start the provider flow; no OPAQUE, password or OTP pieces were taken.
import type { Provider } from '@cordis-accounts/contracts';
import { ApiError, getSession, postJson, redirectTarget } from './api.ts';
import { byId, h, redactEmails, safeNext, showError, type PageEnv } from './dom.ts';

export const PROVIDERS: ReadonlyArray<{ provider: Provider; label: string }> = [
  { provider: 'google', label: 'Continue with Google' },
  { provider: 'github', label: 'Continue with GitHub' },
];

/** Better Auth reports a failed callback as ?error=<code> on the error callback URL. */
export const SIGNIN_ERRORS: Readonly<Record<string, string>> = {
  account_already_linked_to_different_user: 'That sign-in is already linked to a different Agency account. Accounts are never merged.',
  state_mismatch: 'The sign-in did not complete (the request expired or was opened twice). Try again.',
  please_restart_the_process: 'The sign-in did not complete. Try again.',
  access_denied: 'The provider did not approve the sign-in.',
};

/** What an `?error=` code that is not one of SIGNIN_ERRORS shows: the code itself is never echoed. */
export const SIGNIN_ERROR_UNKNOWN = 'The sign-in did not complete. Try again.';

export async function startSignIn(env: PageEnv, provider: Provider, next: string): Promise<void> {
  const data = await postJson<unknown>(env, '/api/auth/sign-in/social', {
    provider,
    callbackURL: next,
    errorCallbackURL: '/signin',
  });
  const url = redirectTarget(data);
  if (!url) throw new ApiError(500, 'The service did not return a provider address.');
  env.navigate(url);
}

/** The logged-out row (used on the account page when there is no session). */
export function renderLoggedOutRow(doc: Document): HTMLElement {
  return h(
    doc,
    'section',
    { class: 'row logged-out-row', 'data-row': 'logged-out' },
    h(
      doc,
      'div',
      { class: 'title-and-description' },
      h(doc, 'h2', { class: 'title' }, 'Sign in or create an Agency account'),
      h(
        doc,
        'p',
        { class: 'description' },
        'One account follows you across your devices: your chosen plugins and preferences come with you. ' +
          'You can keep using the first-party tools without one.',
      ),
    ),
    h(doc, 'a', { class: 'button filled', href: '/signin', 'data-action': 'get-started' }, 'Get started'),
  );
}

export async function mountSignIn(env: PageEnv): Promise<void> {
  const doc = env.document;
  const params = new URLSearchParams(env.location.search);
  const next = safeNext(params.get('next'));
  const errorEl = byId(doc, 'signin-error');
  const buttons = byId(doc, 'signin-buttons');
  const already = byId(doc, 'signin-already');

  const err = params.get('error');
  if (err) showError(errorEl, Object.hasOwn(SIGNIN_ERRORS, err) ? SIGNIN_ERRORS[err] : SIGNIN_ERROR_UNKNOWN);

  let busy = false;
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
        startSignIn(env, provider, next).catch((e: unknown) => {
          showError(errorEl, e instanceof Error ? e.message : 'The sign-in could not start.');
          busy = false;
          setDisabled(false);
        });
      });
      return b;
    }),
  );

  try {
    const s = await getSession(env);
    if (s) {
      already.replaceChildren(
        `You are already signed in${s.user.name ? ` as ${redactEmails(s.user.name)}` : ''}. `,
        h(doc, 'a', { href: next }, next === '/' ? 'Go to your account' : 'Continue'),
      );
      already.hidden = false;
    }
  } catch {
    // The banner reports an unreachable service; the buttons stay usable.
  }
}
