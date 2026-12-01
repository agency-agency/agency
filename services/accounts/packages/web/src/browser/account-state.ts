// Renders an account-state/v1 document (docs/EXTENSION-SEAM.md) as a status card. Account state belongs to a
// host, not to the service, so no service page fetches one; this is the shared renderer the host plugin's
// /account page can serve, tested here against every fixture state.
import type { AccountStateV1 } from '@cordis-accounts/contracts';
import { PLATFORM_LABELS } from './capabilities.ts';
import { h, idHint, redactEmails } from './dom.ts';

export const STATE_HEADLINES: Readonly<Record<AccountStateV1['state'], string>> = {
  'signed-out': 'Not signed in',
  'signing-in': 'Signing in on this device',
  'signed-in': 'Signed in',
  'device-registered': 'Signed in on this device',
  error: 'Account needs attention',
};

const ACCOUNT_STATE_CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  'account.manage': 'Manage the account',
  'profile.restore': 'Restore the profile',
  'desktop.wlroots': 'Desktop control (Domicile)',
};

export function stateDescription(s: AccountStateV1): string {
  switch (s.state) {
    case 'signed-out':
      return s.lastError
        ? redactEmails(s.lastError.message)
        : 'This device is not signed in. Everything first-party keeps working without an account.';
    case 'signing-in':
      return 'Waiting for you to approve this device from a signed-in browser.';
    case 'signed-in':
      return 'The account is signed in; this device has not registered yet.';
    case 'device-registered':
      return 'This device is registered to the account.';
    case 'error':
      return s.lastError ? redactEmails(s.lastError.message) : 'Something went wrong.';
  }
}

export function renderAccountState(doc: Document, s: AccountStateV1): HTMLElement {
  const card = h(doc, 'section', { class: `account-state state-${s.state}`, 'data-state': s.state });
  card.append(h(doc, 'h3', { class: 'state-headline' }, STATE_HEADLINES[s.state]));
  card.append(h(doc, 'p', { class: 'state-description' }, stateDescription(s)));
  const dl = h(doc, 'dl', { class: 'state-facts' });
  const fact = (k: string, v: string, key: string) => dl.append(h(doc, 'dt', {}, k), h(doc, 'dd', { 'data-fact': key }, v));
  if (s.account) {
    fact('Account', redactEmails(s.account.displayName), 'account');
    fact('Account id ends in', idHint(s.account.id), 'account-hint');
  }
  if (s.device) {
    fact('Device', redactEmails(s.device.label), 'device');
    fact('Device platform', PLATFORM_LABELS[s.device.platform], 'device-platform');
  }
  fact('Host', `${PLATFORM_LABELS[s.host.platform]}, version ${s.host.version}`, 'host');
  if (s.lastError) fact('Reason', s.lastError.code, 'error-code');
  card.append(dl);
  if (s.capabilities.length > 0) {
    card.append(
      h(
        doc,
        'ul',
        { class: 'state-capabilities' },
        ...s.capabilities.map((c) => h(doc, 'li', { 'data-capability': c }, ACCOUNT_STATE_CAPABILITY_LABELS[c] ?? c)),
      ),
    );
  }
  return card;
}
