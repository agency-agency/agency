// /device: approve or deny a server's RFC 8628 device-code request. The CLI prints /device?user_code=XXXX-XXXX.
import type { DeviceRequest } from '@cordis-accounts/contracts';
import { ApiError, getJson, getSession, postJson } from './api.ts';
import { agoText, byId, h, redactEmails, showError, type PageEnv } from './dom.ts';

/** Codes are shown to people as XXXX-XXXX; the service stores them without separators. */
export function normalizeUserCode(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase();
}

interface DeviceLookup {
  user_code?: string;
  status?: string;
  /** Which machine asked; null when the service kept nothing, or the code is not bound to this person. */
  request?: DeviceRequest | null;
}

export const APPROVED_TEXT = 'Approved. Return to your terminal: it finishes signing in by itself. You can close this page.';
export const DENIED_TEXT = 'Denied. The server was not signed in.';
export const NO_DETAILS_TEXT = 'The service has no details about which machine asked, so this request cannot be approved here. Deny it, and start again on the server.';
export const APPROVE_WARNING = 'Approve only a request you started yourself, on the machine shown here. If you did not start it, choose Deny.';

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
  if (!session) {
    env.navigate(`/signin?next=${encodeURIComponent(env.location.pathname + env.location.search)}`);
    return;
  }
  byId(doc, 'device-account').textContent = `Signed in as ${redactEmails(session.user.name || 'your account')}.`;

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
      showError(errorEl, 'Enter the code your device shows.');
      return;
    }
    let info: DeviceLookup;
    try {
      info = await getJson<DeviceLookup>(env, `/api/auth/device?user_code=${encodeURIComponent(code)}`);
    } catch (e) {
      showError(
        errorEl,
        e instanceof ApiError && e.status === 429
          ? e.message
          : e instanceof ApiError && e.status < 500
            ? 'That code is not valid or has expired. Start again on the server.'
            : 'The service could not check that code.',
      );
      return;
    }
    if (info.status && info.status !== 'pending') {
      result.textContent = `This code was already ${info.status}.`;
      result.dataset.outcome = info.status;
      result.hidden = false;
      return;
    }
    const approve = h(doc, 'button', { type: 'button', class: 'button filled', 'data-action': 'approve' }, 'Approve');
    const deny = h(doc, 'button', { type: 'button', class: 'button plain', 'data-action': 'deny' }, 'Deny');
    approve.addEventListener('click', () => void decide(code, true)());
    deny.addEventListener('click', () => void decide(code, false)());
    panel.replaceChildren(
      h(doc, 'h2', {}, 'A server wants to join your account'),
      requestFacts(doc, code, info.request),
      ...(info.request ? [] : [h(doc, 'p', { class: 'muted', 'data-role': 'no-details' }, NO_DETAILS_TEXT)]),
      h(doc, 'p', { class: 'warning', 'data-role': 'warning' }, APPROVE_WARNING),
      h(doc, 'div', { class: 'buttons' }, ...(info.request ? [approve] : []), deny),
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
