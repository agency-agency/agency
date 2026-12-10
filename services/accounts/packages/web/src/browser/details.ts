/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */
// Adapted from brave/brave-core commit 84e90897bda2c9ef179c108ebe735ff066d93cf6
// components/brave_account/resources/brave_account_row.html.ts (logged-in -> details, else logged-out row)
// and brave_account_details{.ts,.html.ts} (Copyright (c) 2024-2026 The Brave Authors): a details list
// followed by an "account actions" row with Log out and Delete account, the latter opening the deletion
// dialog. Changes: plain DOM; the email + change-password details are replaced by who the person is (each linked
// identity), the plugin list (read-only), servers (Remove), sign-in methods (Link/Unlink, with the takeover
// confirmation) and browser sessions. No email address is shown: the service stores none.
import type { Account, Device, PluginEntry, PluginList, Platform, Provider, ProviderLink, Session, TakeoverOffer } from '@cordis-accounts/contracts';
import { ApiError, deleteJson, getJson, getSession, postJson, redirectTarget, type SessionView } from './api.ts';
import { createDeletionDialog } from './deletion-dialog.ts';
import { byId, formatDate, h, plural, redactEmails, showError, type PageEnv } from './dom.ts';
import { SIGNED_OUT_TEXT, renderFreshPrompt, renderSignInCard, signInErrorText } from './signin.ts';

export const PROVIDER_LABELS: Readonly<Record<Provider, string>> = { google: 'Google', github: 'GitHub' };
/** Under "Sign-in methods": either one opens the account, and the same e-mail address at both does not join them. */
export const SIGNIN_METHODS_TEXT =
  'Either sign-in opens this account. GitHub and Google count as two separate sign-ins, even when both use the same e-mail address: to link one, sign in with it once.';
const PLATFORM_LABELS: Readonly<Record<Platform, string>> = { linux: 'Linux', darwin: 'macOS' };

/** Better Auth's `?error=` for a link whose sign-in another account holds; the page then asks the service for the offer. */
export const ALREADY_LINKED_ERROR = 'account_already_linked_to_different_user';

export interface AccountData {
  session: SessionView;
  account: Account;
  devices: Device[];
  sessions: Session[];
  plugins: PluginEntry[];
}

/** Lists may come bare or wrapped (`{devices:[…]}`); accept both. */
export function asArray<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  const v = (data as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

export async function loadAccount(env: PageEnv, session: SessionView): Promise<AccountData> {
  const [account, devices, sessions, plugins] = await Promise.all([
    getJson<Account>(env, '/v1/me'),
    getJson<unknown>(env, '/v1/devices').then((d) => asArray<Device>(d, 'devices')),
    getJson<unknown>(env, '/v1/sessions').then((d) => asArray<Session>(d, 'sessions')),
    getJson<PluginList>(env, '/v1/plugins').then((d) => asArray<PluginEntry>(d, 'plugins')),
  ]);
  return { session, account, devices, sessions, plugins };
}

/** One sign-in as the person knows it: `login@github` for GitHub, the name Google gave for Google. */
export function identityLabel(l: Pick<ProviderLink, 'provider' | 'providerLogin' | 'displayName'>): string {
  if (l.provider === 'github') {
    if (l.providerLogin) return `${l.providerLogin}@github`;
    return l.displayName ? `${redactEmails(l.displayName)} (GitHub)` : 'GitHub account';
  }
  return redactEmails(l.displayName ?? l.providerLogin ?? 'Google account');
}

/** What a plugin was installed as: its version (or range) from a registry, a shortened commit from Git. */
export function pluginVersion(p: PluginEntry): string {
  return p.source === 'git' ? `commit ${p.spec.slice(0, 12)}` : `version ${p.spec}`;
}

interface Ctx {
  /** Sign-ins the account has, for the fresh sign-in prompt. */
  providers: Provider[];
}

/**
 * Shows a refused action where the person is looking: a recent sign-in is asked for, and a browser that turned out to
 * be signed out is told so, each with buttons that sign in and come back to `returnTo`; anything else as text.
 */
export function showActionError(env: PageEnv, el: HTMLElement, e: unknown, ctx: Ctx, returnTo: string, fallback: string): void {
  if (e instanceof ApiError && (e.code === 'session_not_fresh' || e.status === 401)) {
    el.replaceChildren(e.status === 401 ? renderFreshPrompt(env, ctx.providers, returnTo, SIGNED_OUT_TEXT) : renderFreshPrompt(env, ctx.providers, returnTo));
    el.hidden = false;
  } else showError(el, e instanceof Error ? e.message : fallback);
  el.scrollIntoView?.({ block: 'nearest' });
}

/** The browser as a person names it ("Firefox on Windows"), from its user-agent line; the line itself when unknown. */
export function browserName(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  if (!ua) return 'Unknown browser';
  const browser = /\bEdg(?:e|A|iOS)?\//.test(ua) ? 'Edge' : /\bOPR\//.test(ua) ? 'Opera' : /\b(?:Firefox|FxiOS)\//.test(ua) ? 'Firefox'
    : /\b(?:Chrome|CriOS|HeadlessChrome)\//.test(ua) ? 'Chrome' : /\bSafari\//.test(ua) && /\bVersion\//.test(ua) ? 'Safari' : null;
  const system = /\b(?:iPhone|iPad|iPod)\b/.test(ua) ? 'iOS' : /\bAndroid\b/.test(ua) ? 'Android' : /\bWindows\b/.test(ua) ? 'Windows'
    : /\bMac OS X\b|\bMacintosh\b/.test(ua) ? 'macOS' : /\bCrOS\b/.test(ua) ? 'ChromeOS' : /\bLinux\b|\bX11\b/.test(ua) ? 'Linux' : null;
  if (!browser) return redactEmails(ua);
  return system ? `${browser} on ${system}` : browser;
}

export async function mountAccount(env: PageEnv): Promise<void> {
  const doc = env.document;
  const params = new URLSearchParams(env.location.search);
  const root = byId(doc, 'account-root');
  const dialogRoot = byId(doc, 'delete-dialog');
  const dialog = createDeletionDialog(env, dialogRoot);

  const session = await getSession(env).catch(() => null);
  if (!session) {
    root.replaceChildren(renderSignInCard(env, { next: '/', errorCode: params.get('error'), checkSession: false }));
    return;
  }

  const errorCode = params.get('error');
  let offer: TakeoverOffer | null = null;
  let pageError: string | null = null;
  if (errorCode === ALREADY_LINKED_ERROR) {
    try {
      offer = await getJson<TakeoverOffer>(env, '/v1/me/takeover');
    } catch (e) {
      // 404: nothing to offer. The person is told the plain reason.
      pageError = e instanceof ApiError && e.status === 404 ? signInErrorText(errorCode) : e instanceof Error ? e.message : signInErrorText(errorCode);
    }
  } else if (errorCode) pageError = signInErrorText(errorCode);

  const render = async (): Promise<void> => {
    let data: AccountData;
    try {
      data = await loadAccount(env, session);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        root.replaceChildren(renderSignInCard(env, { next: '/', errorCode: null, checkSession: false }));
        return;
      }
      const err = h(doc, 'p', { class: 'error', role: 'alert' });
      showError(err, e instanceof Error ? e.message : 'The account could not be loaded.');
      root.replaceChildren(err);
      return;
    }
    const details = renderDetails(env, data, { onChange: render, onDelete: openDelete, offer, onOfferDone: leaveOffer, pageError });
    root.replaceChildren(details);
  };
  // The offer is answered (taken, cancelled or dismissed): leave the ?error= address so a reload does not ask again.
  const leaveOffer = (): void => env.navigate('/#links');
  const openDelete = (d: AccountData) =>
    dialog.open(
      {
        devices: d.devices.filter((x) => !x.revokedAt).length,
        links: d.account.links.length,
        sessions: d.sessions.filter((s) => s.kind === 'browser').length,
        plugins: d.plugins.length,
      },
      d.account.links.map((l) => l.provider),
    );
  await render();
  if (env.location.hash === '#delete') {
    const btn = doc.querySelector<HTMLButtonElement>('[data-action="delete-account"]');
    btn?.click();
  } else if (/^#[a-z]+$/.test(env.location.hash)) {
    // The section did not exist when the browser looked for it (the page is built after the load): go there now.
    doc.getElementById(env.location.hash.slice(1))?.scrollIntoView?.();
  }
}

interface Handlers {
  onChange: () => Promise<void>;
  onDelete: (d: AccountData) => void;
  offer: TakeoverOffer | null;
  onOfferDone: () => void;
  pageError: string | null;
}

function actionButton(env: PageEnv, label: string, attrs: Record<string, string>, run: () => Promise<unknown>, fail: (e: unknown) => void, after: () => Promise<void>): HTMLButtonElement {
  const b = h(env.document, 'button', { type: 'button', class: 'button small', ...attrs }, label);
  b.addEventListener('click', () => {
    if (b.disabled) return;
    b.disabled = true;
    run()
      .then(after)
      .catch((e: unknown) => {
        fail(e);
        b.disabled = false;
      });
  });
  return b;
}

export function renderDetails(env: PageEnv, d: AccountData, hd: Handlers): HTMLElement {
  const doc = env.document;
  const errEl = h(doc, 'div', { class: 'error', role: 'alert', hidden: true, 'data-role': 'page-error' });
  const wrap = h(doc, 'div', { class: 'details' });
  const a = d.account;
  const ctx: Ctx = { providers: a.links.map((l) => l.provider) };
  /** Each section has its own place for a refused action, so the answer shows beside the button that was pressed. */
  const slots = new Map<string, HTMLElement>();
  const slot = (anchor: string): HTMLElement => {
    let el = slots.get(anchor);
    if (!el) slots.set(anchor, (el = h(doc, 'div', { class: 'error', role: 'alert', hidden: true, 'data-role': 'action-error', 'data-for': anchor })));
    return el;
  };
  /** A failing action reports into its section, and a sign-in it asks for comes back to `anchor`. */
  const failTo = (anchor: string, fallback: string) => (e: unknown) => {
    for (const el of slots.values()) el.hidden = true;
    showActionError(env, slot(anchor), e, ctx, `/#${anchor}`, fallback);
  };
  if (hd.pageError) showError(errEl, hd.pageError);

  // Who you are.
  wrap.append(
    h(
      doc,
      'section',
      { id: 'summary', class: 'card' },
      h(doc, 'h1', { 'data-field': 'display-name' }, redactEmails(a.displayName)),
      h(doc, 'p', { class: 'muted' }, `Signed in with:`),
      h(doc, 'ul', { class: 'rows identities', 'data-role': 'identities' },
        ...a.links.map((l) => h(doc, 'li', { 'data-identity': l.provider }, identityLabel(l)))),
      h(doc, 'p', { class: 'muted' }, `Account created ${formatDate(a.createdAt)}`),
      errEl,
    ),
  );

  // A sign-in another account holds, offered after a link.
  if (hd.offer) wrap.append(renderTakeover(env, hd.offer, ctx, hd));

  // Plugins: read-only. The list is changed from a server, by the plugin manager.
  const pluginList = h(doc, 'ul', { class: 'rows plugins' });
  if (d.plugins.length === 0) pluginList.append(h(doc, 'li', { class: 'muted', 'data-role': 'no-plugins' }, 'No plugins yet. They appear here when you install them on a server signed in to this account.'));
  for (const p of d.plugins) {
    pluginList.append(
      h(doc, 'li', { 'data-plugin': p.name, 'data-enabled': String(p.enabled) },
        h(doc, 'span', { class: 'row-main' }, h(doc, 'strong', {}, p.name), ` · ${pluginVersion(p)}`),
        h(doc, 'span', { class: 'badge', 'data-role': 'plugin-state' }, p.enabled ? 'on' : 'off')),
    );
  }
  wrap.append(h(doc, 'section', { id: 'plugins', class: 'card' }, h(doc, 'h2', {}, 'Plugins'), pluginList));

  // Servers.
  const live = d.devices.filter((x) => !x.revokedAt);
  const serverList = h(doc, 'ul', { class: 'rows devices' });
  if (live.length === 0) serverList.append(h(doc, 'li', { class: 'muted', 'data-role': 'no-servers' }, 'No servers yet. Run “agency login” on a server to add it.'));
  for (const dev of live) {
    serverList.append(
      h(doc, 'li', { 'data-device': dev.id },
        h(doc, 'div', { class: 'row-main' },
          h(doc, 'strong', {}, redactEmails(dev.alias)),
          ` · ${PLATFORM_LABELS[dev.report.platform]} ${dev.report.arch} · last registered ${formatDate(dev.lastContactAt)}`),
        actionButton(env, 'Remove', { 'data-action': 'revoke-device', 'data-device': dev.id }, () => postJson(env, `/v1/devices/${encodeURIComponent(dev.id)}/revoke`, {}), failTo('devices', 'Remove failed.'), hd.onChange)),
    );
  }
  wrap.append(h(doc, 'section', { id: 'devices', class: 'card' }, h(doc, 'h2', {}, 'Servers'),
    h(doc, 'p', { class: 'muted' }, 'Removing a server signs it out of this account. It keeps its plugins and its setup.'), serverList, slot('devices')));

  // Sign-in methods.
  const linksList = h(doc, 'ul', { class: 'rows' });
  const lastLink = a.links.length <= 1;
  for (const provider of ['github', 'google'] as const) {
    const links = a.links.filter((l) => l.provider === provider);
    if (links.length === 0) {
      linksList.append(
        h(doc, 'li', { 'data-provider': provider, 'data-linked': 'false' },
          h(doc, 'span', { class: 'row-main' }, `${PROVIDER_LABELS[provider]}: not linked`),
          actionButton(env, `Link ${PROVIDER_LABELS[provider]}`, { 'data-action': 'link', 'data-provider': provider },
            async () => {
              // A failed link comes back to / with ?error=…; a link whose sign-in another account holds then shows the offer.
              const r = await postJson<unknown>(env, '/api/auth/link-social', { provider, callbackURL: '/#links', errorCallbackURL: '/' });
              const url = redirectTarget(r);
              if (!url) throw new ApiError(500, 'The service did not return a provider address.');
              env.navigate(url);
            },
            failTo('links', 'Link failed.'),
            async () => {}),
        ),
      );
    }
    for (const l of links) linksList.append(renderLink(env, l, hd, lastLink, failTo('links', 'Unlink failed.')));
  }
  wrap.append(
    h(doc, 'section', { id: 'links', class: 'card' },
      h(doc, 'h2', {}, 'Sign-in methods'),
      h(doc, 'p', { class: 'muted' }, SIGNIN_METHODS_TEXT),
      linksList, slot('links')),
  );

  // Browser sessions (a server's own session is removed with the server).
  const browserSessions = d.sessions.filter((s) => s.kind === 'browser');
  const sesList = h(doc, 'ul', { class: 'rows sessions' });
  for (const s of browserSessions) {
    const current = s.current || s.id === d.session.session.id;
    sesList.append(
      h(doc, 'li', { 'data-session': s.id, 'data-current': String(current) },
        h(doc, 'div', { class: 'row-main' }, h(doc, 'strong', {}, current ? 'This browser' : 'Another browser'),
          h(doc, 'span', { class: 'session-agent' }, browserName(s.userAgent)),
          h(doc, 'span', { class: 'session-dates' }, `Started ${formatDate(s.createdAt)} · expires ${formatDate(s.expiresAt)}`)),
        current ? null : actionButton(env, 'Sign out', { 'data-action': 'revoke-session' }, () => deleteJson(env, `/v1/sessions/${encodeURIComponent(s.id)}`), failTo('sessions', 'Sign out failed.'), hd.onChange)),
    );
  }
  const others = browserSessions.filter((s) => !s.current && s.id !== d.session.session.id).length;
  if (browserSessions.length === 0) sesList.append(h(doc, 'li', { class: 'muted' }, 'No sessions.'));
  wrap.append(
    h(doc, 'section', { id: 'sessions', class: 'card' },
      h(doc, 'h2', {}, 'Browser sessions'),
      sesList,
      others > 0
        ? actionButton(env, 'Sign out all other browsers', { 'data-action': 'revoke-other-sessions' }, () => postJson(env, '/v1/sessions/revoke-others', { includeDevices: false }), failTo('sessions', 'Sign out failed.'), hd.onChange)
        : null,
      slot('sessions')),
  );

  // Account actions.
  const signOut = actionButton(env, 'Sign out', { 'data-action': 'sign-out', class: 'button plain' }, () => postJson(env, '/api/auth/sign-out', {}), failTo('actions', 'Sign out failed.'), async () => env.navigate('/signin'));
  const del = h(doc, 'button', { type: 'button', class: 'button plain danger', 'data-action': 'delete-account', id: 'delete' }, 'Delete account');
  del.addEventListener('click', () => hd.onDelete(d));
  wrap.append(h(doc, 'section', { id: 'actions', class: 'account-actions' }, slot('actions'), signOut, del));
  return wrap;
}

function renderLink(env: PageEnv, l: ProviderLink, hd: Handlers, lastLink: boolean, fail: (e: unknown) => void): HTMLElement {
  const doc = env.document;
  const main = h(doc, 'span', { class: 'row-main' }, `${PROVIDER_LABELS[l.provider]}: ${identityLabel(l)} · linked ${formatDate(l.linkedAt)}`);
  return h(doc, 'li', { 'data-provider': l.provider, 'data-linked': 'true', 'data-link': l.id },
    main,
    lastLink
      ? h(doc, 'span', { class: 'muted' }, ' Your last sign-in method cannot be removed.')
      : actionButton(env, 'Unlink', { 'data-action': 'unlink', 'data-provider': l.provider }, () => postJson(env, `/v1/me/links/${encodeURIComponent(l.id)}/unlink`, {}), fail, hd.onChange));
}

/**
 * After a link whose sign-in another account holds. When that account holds nothing, the person is asked "are you sure?"
 * and, if so, the empty account is deleted and the sign-in joins this one. Otherwise the plain reason is shown.
 */
export function renderTakeover(env: PageEnv, offer: TakeoverOffer, ctx: Ctx, hd: Pick<Handlers, 'onOfferDone'>): HTMLElement {
  const doc = env.document;
  const who = `${identityLabel(offer.identity)} (${PROVIDER_LABELS[offer.identity.provider]})`;
  const err = h(doc, 'div', { class: 'error', role: 'alert', hidden: true, 'data-role': 'takeover-error' });
  const done = () => hd.onOfferDone();
  const dismiss = actionButton(env, offer.refusal ? 'Dismiss' : 'No, cancel', { 'data-action': 'takeover-cancel' }, () => deleteJson(env, '/v1/me/takeover'), (e) => showError(err, e instanceof Error ? e.message : 'That did not work.'), async () => done());
  const card = h(doc, 'section', { id: 'takeover', class: 'card', 'data-role': 'takeover', 'data-refusal': offer.refusal ?? 'none' });
  if (offer.refusal === 'account_not_empty') {
    card.append(
      h(doc, 'h2', {}, 'That sign-in cannot be linked'),
      h(doc, 'p', {}, `${who} belongs to another account that holds ${plural(offer.account.plugins, 'plugin', 'plugins')} and ${plural(offer.account.devices, 'signed-in server', 'signed-in servers')}. Accounts that hold something are never merged.`),
      h(doc, 'p', { class: 'muted' }, 'Sign in with that account to empty it first, or keep using this one.'),
      err, h(doc, 'div', { class: 'buttons' }, dismiss));
  } else if (offer.refusal === 'provider_already_linked') {
    card.append(
      h(doc, 'h2', {}, 'That sign-in cannot be linked'),
      h(doc, 'p', {}, `This account already has a ${PROVIDER_LABELS[offer.identity.provider]} sign-in. Unlink it first if you want to use ${who} instead.`),
      err, h(doc, 'div', { class: 'buttons' }, dismiss));
  } else {
    const confirm = actionButton(env, 'Yes, take it over', { 'data-action': 'takeover-confirm', class: 'button small danger' },
      () => postJson(env, '/v1/me/takeover', {}),
      (e) => {
        if (e instanceof ApiError && e.code === 'account_not_empty') {
          const b = e.body ?? {};
          showError(err, `That account now holds ${plural(Number(b.plugins ?? 0), 'plugin', 'plugins')} and ${plural(Number(b.devices ?? 0), 'signed-in server', 'signed-in servers')}, so it was not taken over.`);
        } else if (e instanceof ApiError && e.status === 404) showError(err, 'This offer has expired. Link the sign-in again.');
        else showActionError(env, err, e, ctx, `/?error=${ALREADY_LINKED_ERROR}`, 'That did not work.');
      },
      async () => done());
    // The empty account's other sign-ins go with it: say which, so that nobody is surprised by a fresh account later.
    const others = offer.account.links.filter((l) => !(l.provider === offer.identity.provider && l.subject === offer.identity.subject))
      .map((l) => `${identityLabel(l)} (${PROVIDER_LABELS[l.provider]})`);
    card.append(
      h(doc, 'h2', {}, 'Link this sign-in to your account?'),
      h(doc, 'p', {}, `${who} already has an account of its own, made ${formatDate(offer.account.createdAt)}. It holds no plugins and no servers.`),
      h(doc, 'p', {}, 'If you go on, that empty account is deleted and this sign-in is added to yours. Are you sure?'),
      ...(others.length > 0
        ? [h(doc, 'p', { 'data-role': 'takeover-others' }, `That account also has ${others.join(' and ')} as a sign-in. It is deleted with the account: signing in with it afterwards starts a new, empty account.`)]
        : []),
      err, h(doc, 'div', { class: 'buttons' }, confirm, dismiss));
  }
  return card;
}
