// Donor: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/state.ts.
// Changed: everything from `sections` on (`toAccountState`, `unavailableState`, `etagOf`: the account-state/v1 projection of the browser-extension seam) and its imports left out; the "only on the admitted host page" remark left out; the imports of `@cordis-accounts/contracts` point at the contracts files beside this one; the comment on `SessionPayload` names the agency home; `SessionPayload.synced` (the names the plugin list held when it last matched the account's, which a record written before does not have). The restore parts left out with the restore: `SessionPayload` has no `lastSnapshotApplied` and is not strict, so a record the donor wrote (with that field) still reads and loses the field at its next write; the state has no `restartRequired`, `pendingRestore` or `lastSnapshotApplied`. Added: the state's `plugins`, what the plugin list sync shows (`PluginSyncView`); the session record's and the state account's `identity` (`<login>@github`, for `status` and `login`), and `identityOf`, which reads it off the service's `/v1/me`. The `revoked` message names this server and the account, where the donor's named another device; `lapsedMessage` is the same error said of a sign-in the service no longer accepts (lapsed, or signed out elsewhere), where the server was not removed. `readSession` reads the record at start field by field when the whole does not parse: only the schema, the token and the account are needed, and any other field takes its default, so a field this build cannot read never signs the server out. The session record's schema, `CREDENTIAL_KEY`, the other messages and `safeDisplayName` are as written. The message for `too-many-requests` (the service's rate limit refused the sign-in) is new. `PluginSyncView` also carries `thirdParty`, `unchecked` and `index` (what `status` says of where plugins stand and of Git entries installed without their package.json read).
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
    /** How `status` names the person: `<login>@github`, or the display name when the account has no GitHub login. Absent in a record written before. */
    identity: z.string().min(1).max(120).optional(),
    deviceId: z.string().regex(/^dev_[A-Za-z0-9]{16,40}$/).nullable(),
    alias: z.string().max(80).nullable(),
    platform: z.enum(['linux', 'darwin']),
    since: z.string(),
    /** The plugins this server held when the account's list last matched it: a name here that this server no longer has was removed here. Absent in a record written before. */
    synced: z.array(z.string()).optional().catch(undefined),
  });
export type SessionPayload = z.infer<typeof SessionPayload>;

/**
 * The session record as the start reads it. The schema, the token and the account are needed; any other field this build
 * cannot read (written by another build, or by hand) takes its default instead of signing the server out: the display name
 * from the account id, no identity, no device (registered again, which the service answers with this session's device), no
 * alias, this machine's platform, the time read as `since`, no `synced`.
 * @param payload The record's payload.
 * @param platform This machine's platform.
 * @param now The time.
 * @returns The session, or null when the record is no sign-in.
 */
export function readSession(payload: unknown, platform: Platform, now: Date): SessionPayload | null {
  const whole = SessionPayload.safeParse(payload);
  if (whole.success) return whole.data;
  if (payload === null || typeof payload !== 'object') return null;
  const raw = payload as Record<string, unknown>;
  const shape = SessionPayload.shape;
  const read = <T>(schema: z.ZodType<T>, value: unknown): T | undefined => {
    const r = schema.safeParse(value);
    return r.success ? r.data : undefined;
  };
  const schema = read(shape.schema, raw.schema);
  const sessionToken = read(shape.sessionToken, raw.sessionToken);
  const accountId = read(shape.accountId, raw.accountId);
  if (schema === undefined || sessionToken === undefined || accountId === undefined) return null;
  const identity = read(shape.identity, raw.identity);
  const synced = read(shape.synced, raw.synced);
  const deviceId = read(shape.deviceId, raw.deviceId) ?? null;
  return {
    schema,
    sessionToken,
    accountId,
    displayName: read(shape.displayName, raw.displayName) ?? safeDisplayName(typeof raw.displayName === 'string' ? raw.displayName : '', accountId),
    ...(identity !== undefined ? { identity } : {}),
    deviceId,
    alias: deviceId === null ? null : read(shape.alias, raw.alias) ?? null,
    platform: read(shape.platform, raw.platform) ?? platform,
    since: read(shape.since, raw.since) ?? isoSeconds(now),
    ...(synced !== undefined ? { synced } : {}),
  };
}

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
  /** This server's plugins that are third-party: not a folder, and not a commit agency's index lists. Empty until agency's index has been read. */
  thirdParty: string[];
  /** Git entries of the account installed without their package.json read first (the repository could not be read), with why. */
  unchecked: { name: string; reason: string }[];
  /** Why agency's index could not be read, when it could not (then every plugin that is not a folder is third-party); else null. */
  index: string | null;
}

export interface HostState {
  state: AccountStateName;
  account: { id: string; displayName: string; identity?: string } | null;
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
  'too-many-requests': 'The account service has had too many sign-in requests from this address. Try again in a minute.',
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

/** A GitHub login as GitHub allows it: letters, digits and hyphens. Anything else is not trusted to print. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/**
 * How `status` names the person: `<login>@github` when the account has a GitHub sign-in with a login, else the account's
 * display name (which is the Google name for an account that began with Google).
 * @param me What `/v1/me` answered: the display name and the linked sign-ins.
 */
export function identityOf(me: { displayName: string; links?: ReadonlyArray<{ provider: string; providerLogin?: string | undefined }> }): string | undefined {
  const github = me.links?.find((l) => l.provider === 'github' && l.providerLogin !== undefined && GITHUB_LOGIN.test(l.providerLogin));
  return github ? `${github.providerLogin}@github` : undefined;
}
