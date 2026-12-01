// /device: approve or deny a server's RFC 8628 device-code request. The CLI prints /device?user_code=XXXX-XXXX.
import type { Account, DeviceRequest, ProviderLink } from '@cordis-accounts/contracts';
import { ApiError, getJson, getSession, postJson } from './api.ts';
import { PROVIDER_LABELS, identityLabel } from './details.ts';
import { agoText, byId, h, redactEmails, showError, type PageEnv } from './dom.ts';

/** Codes are shown to people as XXXX-XXXX; the service stores them without separators. */
export function normalizeUserCode(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase();
}

interface DeviceLookup {
  user_code?: string;
  status?: string;
  /** Sent only to the person the code is bound to: the first signed-in person who opened it. */
  client_id?: string;
  /** Which machine asked; null when the service kept nothing, or the code is not bound to this person. */
  request?: DeviceRequest | null;
}

export const APPROVED_TEXT = 'Approved. Return to your terminal: it finishes signing in by itself. You can close this page.';
export const DENIED_TEXT = 'Denied. The server was not signed in. You can close this page.';
export const NO_DETAILS_TEXT = 'The service has no details about which machine asked, so this request cannot be approved here. Deny it, then run “agency login” again on the server.';
/** Above the buttons: what approving gives, and that a link someone else sent is the sign of a trick. */
export const APPROVE_WARNING =
  'Approve only if you ran “agency login” on this machine yourself, just now. An approved server can change the plugins your servers install. If someone sent you this link, or you are not sure, choose Deny.';
/** A code the service does not hold as waiting: never issued, expired, or collected by its server after a decision. */
export const CODE_GONE_TEXT =
  'That code is not valid, has expired or was already used. If your terminal says “Success.”, the server is signed in and there is nothing more to do. Otherwise run “agency login” again on the server.';
/** A waiting code that another account opened first: the service lets only that account decide it. */
export const OTHER_ACCOUNT_TEXT =
  'This code was first opened by a different account, so only that account can approve or deny it. To use this account instead, run “agency login” again on the server and open the new link.';
export const ALREADY_DECIDED_TEXT: Readonly<Record<string, string>> = {
  approved: 'This code was already approved. Return to your terminal: it finishes signing in by itself.',
  denied: 'This code was already denied. To sign the server in, run “agency login” again on it.',
};

/** A sign-in as the approval page names it: `login@github`, or the Google name marked as Google's. */
export function signInName(l: Pick<ProviderLink, 'provider' | 'providerLogin' | 'displayName'>): string {
  return l.provider === 'github' ? identityLabel(l) : `${identityLabel(l)} (${PROVIDER_LABELS[l.provider]})`;
}

/** "City, Region, Country", whatever of it is known; null when none. */
export function locationText(loc: DeviceRequest['location']): string | null {
  const parts = [loc?.city, loc?.region, loc?.country].filter((x): x is string => typeof x === 'string' && x.length > 0);
  return parts.length > 0 ? parts.join(', ') : null;
}

function requestFacts(doc: Document, code: string, r: DeviceRequest | null | undefined): HTMLElement {
  const fact = (label: string, field: string, value: string | null) => [
    h(doc, 'dt', {}, label),
    h(doc, 'dd', { 'data-field': field }, value === null ? 'unknown' : redactEmails(value)),
  ];
  return h(doc, 'dl', { class: 'facts' },
    h(doc, 'dt', {}, 'Code'),
    h(doc, 'dd', {}, h(doc, 'code', { 'data-role': 'code' }, code)),
    ...(r
      ? [
          ...fact('Host name, as the machine reported it', 'hostname', r.hostname),
          ...fact('IP address', 'ip', r.ip),
          ...fact('Rough location', 'location', locationText(r.location)),
          ...fact('Asked', 'asked', agoText(r.requestedAt)),
        ]
      : []),
  );
}

export async function mountDevice(env: PageEnv): Promise<void> {
  const doc = env.document;
  const params = new URLSearchParams(env.location.search);
  const form = byId<HTMLFormElement>(doc, 'device-form');
  const input = byId<HTMLInputElement>(doc, 'user-code');
  const panel = byId(doc, 'device-request');
  const result = byId(doc, 'device-result');
  const errorEl = byId(doc, 'device-error');

  const session = await getSession(env).catch(() => null);
  const toSignIn = () => env.navigate(`/signin?next=${encodeURIComponent(env.location.pathname + env.location.search)}`);
  if (!session) return toSignIn();
  // Which account the server would join, named as the account page and `agency status` name it.
  const account = await getJson<Account>(env, '/v1/me').catch(() => null);
  const who = account && account.links.length > 0 ? account.links.map(signInName).join(' and ') : redactEmails(session.user.name || 'your account');
  byId(doc, 'device-account').textContent = `Signed in as ${who}.`;

  const decide = (code: string, approve: boolean) => async () => {
    for (const b of Array.from(panel.querySelectorAll('button'))) b.disabled = true;
    try {
      await postJson(env, approve ? '/api/auth/device/approve' : '/api/auth/device/deny', { userCode: code });
      result.textContent = approve
        ? APPROVED_TEXT
        : DENIED_TEXT;
      result.dataset.outcome = approve ? 'approved' : 'denied';
      result.hidden = false;
      panel.hidden = true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return toSignIn();
      // The code stopped waiting while the page was open (400), or another account holds it (403): nothing to decide.
      const gone = e instanceof ApiError && e.status === 400;
      if (gone || (e instanceof ApiError && e.status === 403 && e.code === 'access_denied')) {
        panel.hidden = true;
        showError(errorEl, gone ? CODE_GONE_TEXT : OTHER_ACCOUNT_TEXT);
        return;
      }
      showError(errorEl, e instanceof Error ? e.message : 'That did not work.');
      for (const b of Array.from(panel.querySelectorAll('button'))) b.disabled = false;
    }
  };

  const lookup = async (raw: string): Promise<void> => {
    const code = normalizeUserCode(raw);
    errorEl.hidden = true;
    result.hidden = true;
    panel.hidden = true;
    if (!/^[A-Z0-9]{4,16}$/.test(code)) {
      showError(errorEl, 'Enter the code shown in your terminal.');
      return;
    }
    let info: DeviceLookup;
    try {
      info = await getJson<DeviceLookup>(env, `/api/auth/device?user_code=${encodeURIComponent(code)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return toSignIn();
      showError(
        errorEl,
        e instanceof ApiError && (e.status === 429 || e.status === 0)
          ? e.message
          : e instanceof ApiError && e.status < 500
            ? CODE_GONE_TEXT
            : 'The service could not check that code. Try again in a moment.',
      );
      return;
    }
    if (info.status && info.status !== 'pending') {
      result.textContent = Object.hasOwn(ALREADY_DECIDED_TEXT, info.status) ? ALREADY_DECIDED_TEXT[info.status] : CODE_GONE_TEXT;
      result.dataset.outcome = info.status;
      result.hidden = false;
      return;
    }
    if (typeof info.client_id !== 'string') {
      showError(errorEl, OTHER_ACCOUNT_TEXT);
      return;
    }
    const approve = h(doc, 'button', { type: 'button', class: 'button filled', 'data-action': 'approve' }, 'Approve');
    const deny = h(doc, 'button', { type: 'button', class: 'button', 'data-action': 'deny' }, 'Deny');
    approve.addEventListener('click', () => void decide(code, true)());
    deny.addEventListener('click', () => void decide(code, false)());
    panel.replaceChildren(
      h(doc, 'h2', {}, 'A server wants to join your account'),
      requestFacts(doc, code, info.request),
      ...(info.request ? [] : [h(doc, 'p', { class: 'muted', 'data-role': 'no-details' }, NO_DETAILS_TEXT)]),
      ...(info.request ? [h(doc, 'p', { class: 'warning', 'data-role': 'warning' }, APPROVE_WARNING)] : []),
      h(doc, 'div', { class: 'buttons decision' }, ...(info.request ? [approve] : []), deny),
    );
    panel.hidden = false;
  };

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void lookup(input.value);
  });
  const prefilled = params.get('user_code');
  if (prefilled) {
    input.value = prefilled;
    await lookup(prefilled);
  }
}
