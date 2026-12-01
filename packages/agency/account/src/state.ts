// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/state.ts.
// Changed: everything from `sections` on (`toAccountState`, `unavailableState`, `etagOf`: the account-state/v1 projection of the browser-extension seam) and its imports left out; the "only on the admitted host page" remark left out; the imports of `@cordis-accounts/contracts` point at the contracts files beside this one; the comment on `SessionPayload` names the agency home. The session record's schema, `CREDENTIAL_KEY`, `SessionPayload` (with its `lastSnapshotApplied`, so a record is as the donor wrote it), the messages and `safeDisplayName` are as written.
// Host account state.
import { type AccountStateErrorCode, type AccountStateName } from './contracts-account-state.ts';
import { type Platform } from './contracts-capabilities.ts';
import { z } from 'zod';

export const CREDENTIAL_KEY = 'cordis-accounts/session';

/** What the plugin keeps in `ctx.credentials` (the credentials provider persists it in $AGENCY_HOME/.credentials.yaml, 0600). */
export const SessionPayload = z
  .object({
    schema: z.literal('cordis-accounts/session/1'),
    sessionToken: z.string().min(1),
    accountId: z.string().regex(/^acct_[A-Za-z0-9]{16,40}$/),
    displayName: z.string().min(1).max(80),
    deviceId: z.string().regex(/^dev_[A-Za-z0-9]{16,40}$/).nullable(),
    alias: z.string().max(80).nullable(),
    platform: z.enum(['linux', 'darwin']),
    lastSnapshotApplied: z.string().nullable(),
    since: z.string(),
  })
  .strict();
export type SessionPayload = z.infer<typeof SessionPayload>;

export interface HostStateError {
  code: AccountStateErrorCode;
  message: string;
}

export interface SigninView {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresAt: string;
}

export interface HostState {
  state: AccountStateName;
  account: { id: string; displayName: string } | null;
  device: { id: string; label: string; platform: Platform } | null;
  lastError: HostStateError | null;
  updatedAt: string;
  signin: SigninView | null;
  /** A restore was applied; the core loads the new plugin set on its next start (hot reload is not claimed). */
  restartRequired: boolean;
  /** The service head names a snapshot this host has not applied. */
  pendingRestore: boolean;
  lastSnapshotApplied: string | null;
}

export function initialState(now: Date): HostState {
  return {
    state: 'signed-out',
    account: null,
    device: null,
    lastError: null,
    updatedAt: isoSeconds(now),
    signin: null,
    restartRequired: false,
    pendingRestore: false,
    lastSnapshotApplied: null,
  };
}

export function isoSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** A display name that can never carry an email (the seam forbids '@' in what we emit). */
export function safeDisplayName(name: string, accountId: string): string {
  const trimmed = name.trim().slice(0, 80);
  if (trimmed.length === 0 || trimmed.includes('@')) return `Account ${accountId.slice(-4)}`;
  return trimmed;
}

const MESSAGES: Record<AccountStateErrorCode, string> = {
  'service-unreachable': 'The account service did not answer. This host keeps working without it.',
  revoked: 'This device was revoked from another device.',
  'code-expired': 'The sign-in code expired before it was approved. Start again.',
  denied: 'The sign-in request was denied.',
  'host-misconfigured': 'The accounts plugin is misconfigured on this host.',
  unknown: 'The accounts plugin hit an unexpected problem.',
};

export function stateError(code: AccountStateErrorCode, message?: string): HostStateError {
  return { code, message: (message ?? MESSAGES[code]).slice(0, 200) };
}
