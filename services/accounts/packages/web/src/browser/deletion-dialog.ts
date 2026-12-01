/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// Adapted from brave/brave-core commit 84e90897bda2c9ef179c108ebe735ff066d93cf6
// components/brave_account/resources/brave_account_deletion_dialog{.ts,.html.ts}
// (Copyright (c) 2026 The Brave Authors): title + description, a text field that must equal a confirmation
// keyword before the delete button enables, an empty field is not an error, a submitting guard, and
// "reset only on failure" (on success the page leaves). Changes: plain DOM instead of Lit, and the dialog
// lists what deletion removes from this service (the plugin list, and server, sign-in method and browser session
// counts); it asks for a sign-in when the service wants a recent one or the browser is signed out.
import type { Provider } from '@cordis-accounts/contracts';
import { ApiError, deleteJson } from './api.ts';
import { h, plural, showError, type PageEnv } from './dom.ts';
import { SIGNED_OUT_TEXT, renderFreshPrompt } from './signin.ts';

export const CONFIRMATION_KEYWORD = 'DELETE';
export const DELETION_TITLE = 'Are you sure you want to delete your account?';
export const DELETION_DESCRIPTION =
  'Deleting the account removes everything listed below from this service. Your servers are signed out; they keep ' +
  'their plugins and their setup, and agency keeps working on them without an account. This cannot be undone.';

const PROVIDER_NAMES: Readonly<Record<Provider, string>> = { github: 'GitHub', google: 'Google' };

export interface DeletionCounts {
  /** Entries on the plugin list. */
  plugins: number;
  /** Servers signed in. */
  devices: number;
  links: number;
  /** Browser sessions; a server's session is counted with its server. */
  sessions: number;
}

export function deletionItems(c: DeletionCounts, providers: readonly Provider[] = []): Array<{ key: keyof DeletionCounts; text: string }> {
  const names = [...new Set(providers)].map((p) => PROVIDER_NAMES[p]).join(', ');
  return [
    { key: 'plugins', text: `Your plugin list (${plural(c.plugins, 'plugin', 'plugins')})` },
    { key: 'devices', text: `${plural(c.devices, 'signed-in server', 'signed-in servers')}${c.devices > 0 ? (c.devices === 1 ? ' (it is signed out)' : ' (each is signed out)') : ''}` },
    { key: 'links', text: `${plural(c.links, 'sign-in method', 'sign-in methods')}${names ? ` (${names})` : ''}` },
    { key: 'sessions', text: plural(c.sessions, 'browser session', 'browser sessions') },
  ];
}

export interface DeletionDialog {
  root: HTMLElement;
  open(counts: DeletionCounts, providers?: readonly Provider[]): void;
  close(): void;
}

export function createDeletionDialog(env: PageEnv, root: HTMLElement): DeletionDialog {
  const doc = env.document;
  let confirmation = '';
  let isSubmitting = false;
  let previousFocus: HTMLElement | null = null;
  let providers: readonly Provider[] = [];

  const list = h(doc, 'ul', { class: 'deletion-list', 'data-role': 'deletion-list' });
  const label = h(doc, 'label', { class: 'label', for: 'delete-confirmation' }, `To confirm, type ${CONFIRMATION_KEYWORD} in capital letters`);
  const input = h(doc, 'input', { id: 'delete-confirmation', type: 'text', autocomplete: 'off', spellcheck: 'false' });
  const error = h(doc, 'div', { class: 'error', role: 'alert', hidden: true, 'data-role': 'deletion-error' });
  const deleteButton = h(doc, 'button', { type: 'button', class: 'button danger delete-account-button', disabled: true }, 'Delete account');
  const cancelButton = h(doc, 'button', { type: 'button', class: 'button plain' }, 'Cancel');

  const isConfirmed = () => confirmation === CONFIRMATION_KEYWORD;
  // An empty field is not an error yet: it is the starting state.
  const hasError = () => confirmation.length !== 0 && !isConfirmed();
  const sync = () => {
    deleteButton.disabled = !isConfirmed() || isSubmitting;
    input.disabled = isSubmitting;
    cancelButton.disabled = isSubmitting;
    label.classList.toggle('error', hasError());
  };

  input.addEventListener('input', () => {
    confirmation = input.value.trim();
    sync();
  });

  deleteButton.addEventListener('click', () => {
    if (isSubmitting || !isConfirmed()) return;
    isSubmitting = true;
    sync();
    deleteJson(env, '/v1/me')
      .then(() => env.navigate('/deleted'))
      .catch((e: unknown) => {
        // Reset only on failure: on success the page leaves.
        if (e instanceof ApiError && (e.code === 'session_not_fresh' || e.status === 401)) {
          // Sign in again and come back: /#delete opens this dialog.
          error.replaceChildren(e.status === 401 ? renderFreshPrompt(env, providers, '/#delete', SIGNED_OUT_TEXT) : renderFreshPrompt(env, providers, '/#delete'));
          error.hidden = false;
        } else showError(error, e instanceof Error ? e.message : 'The account could not be deleted.');
        isSubmitting = false;
        sync();
      });
  });

  const close = () => {
    if (isSubmitting) return;
    root.hidden = true;
    previousFocus?.focus();
  };
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Tab' && !root.hidden) {
      const focusable = Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'));
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });
  cancelButton.addEventListener('click', close);

  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'delete-dialog-title');
  root.replaceChildren(
    h(
      doc,
      'div',
      { class: 'dialog' },
      h(doc, 'h2', { id: 'delete-dialog-title' }, DELETION_TITLE),
      h(doc, 'p', { class: 'description' }, DELETION_DESCRIPTION),
      h(doc, 'h3', {}, 'What is deleted'),
      list,
      h(doc, 'div', { class: 'inputs' }, label, input),
      error,
      h(doc, 'div', { class: 'buttons' }, deleteButton, cancelButton),
    ),
  );
  root.hidden = true;

  return {
    root,
    open(counts, signIns = []) {
      providers = signIns;
      previousFocus = doc.activeElement as HTMLElement | null;
      list.replaceChildren(...deletionItems(counts, signIns).map((i) => h(doc, 'li', { 'data-count': i.key }, i.text)));
      confirmation = '';
      input.value = '';
      error.hidden = true;
      sync();
      root.hidden = false;
      input.focus();
    },
    close,
  };
}
