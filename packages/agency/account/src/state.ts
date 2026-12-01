// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/state.ts.
// Changed: everything from `sections` on (`toAccountState`, `unavailableState`, `etagOf`: the account-state/v1 projection of the browser-extension seam) and its imports left out; the "only on the admitted host page" remark left out; the imports of `@cordis-accounts/contracts` point at the contracts files beside this one; the comment on `SessionPayload` names the agency home. The restore parts left out with the restore: `SessionPayload` has no `lastSnapshotApplied` and is not strict, so a record the donor wrote (with that field) still reads and loses the field at its next write; the state has no `restartRequired`, `pendingRestore` or `lastSnapshotApplied`. Added: the state's `plugins`, what the plugin list sync shows (`PluginSyncView`). The `revoked` message names this server and the account, where the donor's named another device; `lapsedMessage` is the same error said of a sign-in the service no longer accepts (lapsed, or signed out elsewhere), where the server was not removed. The session record's schema, `CREDENTIAL_KEY`, the other messages and `safeDisplayName` are as written.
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
    since: z.string(),
  });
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

/** The plugin list sync as `status` shows it. */
export interface PluginSyncView {
  /** The revision of the account's list as last read or written; null until it has been read since sign-in or start. */
  revision: number | null;
  /** This server's plugins whose change the account does not have yet (sent on the next change or heartbeat). */
  pending: string[];
  /** Plugins of the account's list this server could not install, switch or replace, with why. They stay on the account. */
  failed: { name: string; reason: string }[];
  /** This server's plugins the list leaves out, with why: a spec carrying credentials, a Git spec not pinned to a commit, a tarball, an alias, or one the service refused. */
  notListed: { name: string; reason: string }[];
}

export interface HostState {
  state: AccountStateName;
  account: { id: string; displayName: string } | null;
  device: { id: string; label: string; platform: Platform } | null;
  lastError: HostStateError | null;
  updatedAt: string;
  signin: SigninView | null;
  /** The plugin list sync while signed in; null while signed out. */
  plugins: PluginSyncView | null;
}

export function initialState(now: Date): HostState {
  return {
    state: 'signed-out',
    account: null,
    device: null,
    lastError: null,
    updatedAt: isoSeconds(now),
    signin: null,
    plugins: null,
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
  revoked: 'This server was removed from the account. Log in again to add it back.',
  'code-expired': 'The sign-in code expired before it was approved. Start again.',
  denied: 'The sign-in request was denied.',
  'host-misconfigured': 'The accounts plugin is misconfigured on this host.',
  unknown: 'The accounts plugin hit an unexpected problem.',
};

/** The service no longer accepts this server's credential (it lapsed or was signed out elsewhere). */
export const lapsedMessage = 'The account service no longer accepts this server\'s sign-in. Log in again.';

export function stateError(code: AccountStateErrorCode, message?: string): HostStateError {
  return { code, message: (message ?? MESSAGES[code]).slice(0, 200) };
}
