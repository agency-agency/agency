/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// Adapted from brave/brave-core commit 84e90897bda2c9ef179c108ebe735ff066d93cf6
// components/brave_account/resources/brave_account_row.html.ts (logged-in -> details, else logged-out row)
// and brave_account_details{.ts,.html.ts} (Copyright (c) 2024-2026 The Brave Authors): a details list
// followed by an "account actions" row with Log out and Delete account, the latter opening the deletion
// dialog. Changes: plain DOM; the email + change-password details are replaced by display name, account id
// hint, provider links (Link/Unlink), devices (Revoke, capability lists), sessions (Revoke), the storage
// notice and what follows / stays local. Email addresses appear only here, and only after "Show email
// addresses" on the owner's own page.
import type { Account, Device, Provider, ProviderLink, Session, SnapshotSummary } from '@cordis-accounts/contracts';
import { ApiError, deleteJson, getJson, getSession, postJson, redirectTarget, type SessionView } from './api.ts';
import { PLATFORM_LABELS, explainFromReport, renderExplain } from './capabilities.ts';
import { renderFollows, renderStorageNotice } from './common.ts';
import { createDeletionDialog } from './deletion-dialog.ts';
import { byId, formatDate, h, idHint, plural, redactEmails, showError, type PageEnv } from './dom.ts';
import { renderLoggedOutRow } from './signin.ts';

export const PROVIDER_LABELS: Readonly<Record<Provider, string>> = { google: 'Google', github: 'GitHub' };

export interface AccountData {
  session: SessionView;
  account: Account;
  devices: Device[];
  sessions: Session[];
  snapshots: SnapshotSummary[];
}

/** Lists may come bare or wrapped (`{devices:[…]}`); accept both. */
export function asArray<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  const v = (data as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

export async function loadAccount(env: PageEnv, reveal: boolean, session: SessionView): Promise<AccountData> {
  const [account, devices, sessions, snapshots] = await Promise.all([
    getJson<Account>(env, reveal ? '/v1/me?reveal=1' : '/v1/me'),
    getJson<unknown>(env, '/v1/devices').then((d) => asArray<Device>(d, 'devices')),
    getJson<unknown>(env, '/v1/sessions').then((d) => asArray<Session>(d, 'sessions')),
    getJson<unknown>(env, '/v1/profile/snapshots').then((d) => asArray<SnapshotSummary>(d, 'snapshots')),
  ]);
  return { session, account, devices, sessions, snapshots };
}

export async function mountAccount(env: PageEnv): Promise<void> {
  const doc = env.document;
  const root = byId(doc, 'account-root');
  const dialogRoot = byId(doc, 'delete-dialog');
  const dialog = createDeletionDialog(env, dialogRoot);
  let reveal = false;

  const session = await getSession(env).catch(() => null);
  if (!session) {
    root.replaceChildren(renderLoggedOutRow(doc));
    return;
  }

  const render = async (): Promise<void> => {
    let data: AccountData;
    try {
      data = await loadAccount(env, reveal, session);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        root.replaceChildren(renderLoggedOutRow(doc));
        return;
      }
      const err = h(doc, 'p', { class: 'error', role: 'alert' });
      showError(err, e instanceof Error ? e.message : 'The account could not be loaded.');
      root.replaceChildren(err);
      return;
    }
    const details = renderDetails(env, data, { reveal, onChange: render, onReveal: toggleReveal, onDelete: openDelete });
    details.id = 'account-details';
    const toggle = h(doc, 'button', { type: 'button', class: 'button small', 'data-action': 'toggle-details', 'aria-controls': details.id, 'aria-expanded': 'true' }, 'Hide details');
    toggle.addEventListener('click', () => {
      details.hidden = !details.hidden;
      toggle.setAttribute('aria-expanded', String(!details.hidden));
      toggle.textContent = details.hidden ? 'Manage account' : 'Hide details';
    });
    const row = h(doc, 'section', { class: 'row account-row', 'data-row': 'signed-in' },
      h(doc, 'div', { class: 'title-and-description' },
        h(doc, 'h1', { class: 'title' }, redactEmails(data.account.displayName)),
        h(doc, 'p', { class: 'description' }, `Agency account · id ends in ${idHint(data.account.id)}`)), toggle);
    root.replaceChildren(row, details);
  };
  const toggleReveal = () => {
    reveal = !reveal;
    void render();
  };
  const openDelete = (d: AccountData) =>
    dialog.open({
      devices: d.devices.filter((x) => !x.revokedAt).length,
      snapshots: d.snapshots.length,
      links: d.account.links.length,
      sessions: d.sessions.length,
    });
  await render();
  if (env.location.hash === '#delete') {
    const btn = doc.querySelector<HTMLButtonElement>('[data-action="delete-account"]');
    btn?.click();
  }
}

interface Handlers {
  reveal: boolean;
  onChange: () => Promise<void>;
  onReveal: () => void;
  onDelete: (d: AccountData) => void;
}

function actionButton(env: PageEnv, label: string, attrs: Record<string, string>, run: () => Promise<unknown>, errEl: HTMLElement, after: () => Promise<void>): HTMLButtonElement {
  const b = h(env.document, 'button', { type: 'button', class: 'button small', ...attrs }, label);
  b.addEventListener('click', () => {
    if (b.disabled) return;
    b.disabled = true;
    run()
      .then(after)
      .catch((e: unknown) => {
        showError(errEl, e instanceof Error ? e.message : `${label} failed.`);
        b.disabled = false;
      });
  });
  return b;
}

export function renderDetails(env: PageEnv, d: AccountData, hd: Handlers): HTMLElement {
  const doc = env.document;
  const errEl = h(doc, 'p', { class: 'error', role: 'alert', hidden: true, 'data-role': 'page-error' });
  const wrap = h(doc, 'div', { class: 'details' });
  const a = d.account;

  // Summary.
  wrap.append(
    h(
      doc,
      'section',
      { id: 'summary', class: 'card' },
      h(doc, 'h2', {}, 'Account details'),
      h(
        doc,
        'dl',
        { class: 'facts' },
        h(doc, 'dt', {}, 'Name'),
        h(doc, 'dd', { 'data-field': 'display-name' }, redactEmails(a.displayName)),
        h(doc, 'dt', {}, 'Account id ends in'),
        h(doc, 'dd', { 'data-field': 'account-hint' }, idHint(a.id)),
        h(doc, 'dt', {}, 'Created'),
        h(doc, 'dd', {}, formatDate(a.createdAt)),
      ),
      errEl,
    ),
  );

  // Links.
  const linksList = h(doc, 'ul', { class: 'rows' });
  const lastLink = a.links.length <= 1;
  for (const provider of ['google', 'github'] as const) {
    const links = a.links.filter((l) => l.provider === provider);
    if (links.length === 0) {
      linksList.append(
        h(
          doc,
          'li',
          { 'data-provider': provider, 'data-linked': 'false' },
          h(doc, 'span', { class: 'row-main' }, `${PROVIDER_LABELS[provider]}: not linked`),
          actionButton(
            env,
            `Link ${PROVIDER_LABELS[provider]}`,
            { 'data-action': 'link', 'data-provider': provider },
            async () => {
              const r = await postJson<unknown>(env, '/api/auth/link-social', { provider, callbackURL: '/#links' });
              const url = redirectTarget(r);
              if (!url) throw new ApiError(500, 'The service did not return a provider address.');
              env.navigate(url);
            },
            errEl,
            async () => {},
          ),
        ),
      );
    }
    for (const l of links) linksList.append(renderLink(env, l, hd, lastLink, errEl));
  }
  const revealButton = h(doc, 'button', { type: 'button', class: 'button plain small', 'data-action': 'reveal-emails' }, hd.reveal ? 'Hide email addresses' : 'Show email addresses');
  revealButton.addEventListener('click', hd.onReveal);
  wrap.append(
    h(
      doc,
      'section',
      { id: 'links', class: 'card' },
      h(doc, 'h2', {}, 'Sign-in methods'),
      h(doc, 'p', { class: 'muted' }, 'Your account is found by the provider’s own id, never by email. Linking needs you to sign in with that provider.'),
      linksList,
      revealButton,
    ),
  );

  // Devices.
  const devList = h(doc, 'ul', { class: 'rows devices' });
  if (d.devices.length === 0) devList.append(h(doc, 'li', { class: 'muted' }, 'No devices yet. Sign in from a host with “Sign in on this device”.'));
  for (const dev of d.devices) {
    const revoked = Boolean(dev.revokedAt);
    devList.append(
      h(
        doc,
        'li',
        { 'data-device': dev.id, 'data-revoked': String(revoked) },
        h(
          doc,
          'div',
          { class: 'row-main' },
          h(doc, 'strong', {}, redactEmails(dev.alias)),
          ` · ${PLATFORM_LABELS[dev.report.platform]} ${dev.report.arch} · ${dev.report.provenance === 'measured' ? 'measured' : 'declared'} · registered ${formatDate(dev.registeredAt)} · last contact ${formatDate(dev.lastContactAt)}`,
          revoked ? h(doc, 'span', { class: 'badge' }, ` revoked ${formatDate(dev.revokedAt)}`) : null,
        ),
        revoked
          ? null
          : actionButton(env, 'Revoke', { 'data-action': 'revoke-device', 'data-device': dev.id }, () => postJson(env, `/v1/devices/${encodeURIComponent(dev.id)}/revoke`, {}), errEl, hd.onChange),
        renderExplain(doc, explainFromReport(dev.report)),
      ),
    );
  }
  wrap.append(h(doc, 'section', { id: 'devices', class: 'card' }, h(doc, 'h2', {}, 'Devices'), devList));

  // Sessions.
  const deviceBySession = new Map(d.devices.map((x) => [x.sessionId, x] as const));
  const sesList = h(doc, 'ul', { class: 'rows sessions' });
  for (const s of d.sessions) {
    const current = s.current || s.id === d.session.session.id;
    const dev = deviceBySession.get(s.id);
    const what = current ? 'This browser' : dev ? `Device ${redactEmails(dev.alias)}` : s.kind === 'device' ? 'Device session' : 'Browser session';
    sesList.append(
      h(
        doc,
        'li',
        { 'data-session': s.id, 'data-current': String(current) },
        h(doc, 'div', { class: 'row-main' }, h(doc, 'strong', {}, what), h(doc, 'span', { class: 'session-agent' }, redactEmails(s.userAgent || (s.kind === 'device' ? 'DSH host' : 'Unknown browser'))), h(doc, 'span', { class: 'session-dates' }, `Started ${formatDate(s.createdAt)} · expires ${formatDate(s.expiresAt)}`), s.kind === 'device' ? h(doc, 'span', { class: 'session-note' }, 'Revoking this session signs the device out.') : null),
        current
          ? null
          : actionButton(env, 'Revoke', { 'data-action': 'revoke-session' }, () => deleteJson(env, `/v1/sessions/${encodeURIComponent(s.id)}`), errEl, hd.onChange),
      ),
    );
  }
  const others = d.sessions.filter((s) => !s.current && s.id !== d.session.session.id).length;
  if (d.sessions.length === 0) sesList.append(h(doc, 'li', { class: 'muted' }, 'No sessions.'));
  wrap.append(
    h(
      doc,
      'section',
      { id: 'sessions', class: 'card' },
      h(doc, 'h2', {}, 'Sessions'),
      h(doc, 'p', { class: 'muted' }, 'Browsers and devices signed in to this account. Use Sign out to end this browser session.'),
      sesList,
      others > 0
        ? actionButton(env, 'Sign out all other sessions', { 'data-action': 'revoke-other-sessions' }, () => postJson(env, '/v1/sessions/revoke-others', { includeDevices: true }), errEl, hd.onChange)
        : null,
    ),
  );

  // Profile.
  wrap.append(
    h(
      doc,
      'section',
      { id: 'profile', class: 'card' },
      h(doc, 'h2', {}, 'Profile'),
      h(doc, 'p', {}, `${plural(d.snapshots.length, 'snapshot', 'snapshots')} stored. `, h(doc, 'a', { href: '/profile' }, 'See snapshots')),
      renderStorageNotice(doc),
      renderFollows(doc),
    ),
  );

  // Account actions.
  const signOut = actionButton(env, 'Sign out', { 'data-action': 'sign-out', class: 'button plain' }, () => postJson(env, '/api/auth/sign-out', {}), errEl, async () => env.navigate('/signin'));
  const del = h(doc, 'button', { type: 'button', class: 'button plain danger', 'data-action': 'delete-account', id: 'delete' }, 'Delete account');
  del.addEventListener('click', () => hd.onDelete(d));
  wrap.append(h(doc, 'section', { class: 'account-actions' }, signOut, del));
  return wrap;
}

function renderLink(env: PageEnv, l: ProviderLink, hd: Handlers, lastLink: boolean, errEl: HTMLElement): HTMLElement {
  const doc = env.document;
  const bits = [`${PROVIDER_LABELS[l.provider]}: linked ${formatDate(l.linkedAt)}`];
  if (l.providerLogin && !l.providerLogin.includes('@')) bits.push(redactEmails(l.providerLogin));
  const main = h(doc, 'span', { class: 'row-main' }, bits.join(' · '));
  if (hd.reveal && l.emailAtLink) main.append(' · ', h(doc, 'span', { 'data-field': 'email' }, l.emailAtLink));
  return h(
    doc,
    'li',
    { 'data-provider': l.provider, 'data-linked': 'true', 'data-link': l.id },
    main,
    lastLink
      ? h(doc, 'span', { class: 'muted' }, ' Your last sign-in method cannot be removed.')
      : actionButton(
          env,
          'Unlink',
          { 'data-action': 'unlink', 'data-provider': l.provider },
          () => postJson(env, `/v1/me/links/${encodeURIComponent(l.id)}/unlink`, {}),
          errEl,
          hd.onChange,
        ),
  );
}
