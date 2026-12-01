// /device: approve or deny a host's RFC 8628 device-code request. The host opens
// /device?user_code=XXXX-XXXX[&platform=linux|darwin]; `platform` is what the requesting device declares
// (the device-code request itself carries no platform), so the page labels it "declared".
import type { Platform as PlatformT } from '@cordis-accounts/contracts';
import { ApiError, getJson, getSession, postJson } from './api.ts';
import { PLATFORM_LABELS, explainFromAny, renderExplain } from './capabilities.ts';
import { byId, h, redactEmails, showError, type PageEnv } from './dom.ts';

/** Codes are shown to people as XXXX-XXXX; the service stores them without separators. */
export function normalizeUserCode(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase();
}

export function parsePlatform(raw: string | null): PlatformT | null {
  return raw === 'linux' || raw === 'darwin' ? raw : null;
}

interface DeviceLookup {
  user_code?: string;
  status?: string;
}

export async function mountDevice(env: PageEnv): Promise<void> {
  const doc = env.document;
  const params = new URLSearchParams(env.location.search);
  const platform = parsePlatform(params.get('platform'));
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

  const explain = async (): Promise<HTMLElement> => {
    if (!platform) {
      return h(doc, 'p', { class: 'muted', 'data-role': 'no-platform' }, 'The device did not declare its platform. It reports what it can do when it registers.');
    }
    let data: unknown = null;
    try {
      data = await getJson<unknown>(env, `/v1/capabilities/${platform}`);
    } catch {
      data = null; // fall back to the contract's platform set
    }
    return h(
      doc,
      'div',
      {},
      h(doc, 'p', { 'data-role': 'declared-platform' }, `Declared platform: ${PLATFORM_LABELS[platform]} (${platform}).`),
      renderExplain(doc, explainFromAny(platform, data)),
    );
  };

  const decide = (code: string, approve: boolean) => async () => {
    for (const b of Array.from(panel.querySelectorAll('button'))) b.disabled = true;
    try {
      await postJson(env, approve ? '/api/auth/device/approve' : '/api/auth/device/deny', { userCode: code });
      result.textContent = approve
        ? 'Approved. Go back to your device; it finishes signing in by itself.'
        : 'Denied. The device was not signed in.';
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
      showError(errorEl, e instanceof ApiError && e.status < 500 ? 'That code is not valid or has expired. Start again on the device.' : 'The service could not check that code.');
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
      h(doc, 'h2', {}, 'A device wants to join your account'),
      h(doc, 'p', {}, 'Code ', h(doc, 'code', { 'data-role': 'code' }, code), '. Approve only if this is the code on your own device.'),
      await explain(),
      h(doc, 'div', { class: 'buttons' }, approve, deny),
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
