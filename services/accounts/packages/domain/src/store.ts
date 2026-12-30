// Storage interfaces for the account domain. Small and async so Kysely (SQLite) and D1 adapters can
// implement them. Runtime-neutral: Web APIs only.
import type { Device, PluginEntry, Provider, ProviderLink, Session } from '@cordis-accounts/contracts';

/** Account row. Links and devices are separate collections keyed by `accountId`. */
export interface AccountRecord {
  id: string; // acct_…
  createdAt: string;
  displayName: string;
  avatarUrl?: string;
}

/** Provider link row: the contract `ProviderLink` (subject is `sub` / numeric id, never an email). */
export type LinkRecord = ProviderLink;

/** Device row: the contract `Device`. */
export type DeviceRecord = Device;

/**
 * Sessions view. The session itself is owned by the auth layer (Better Auth); the domain keeps a
 * projection so it knows the kind, the bound device and whether it was revoked by a domain action.
 */
export interface SessionRecord {
  id: string;
  accountId: string;
  kind: Session['kind'];
  deviceId?: string;
  createdAt: string;
  expiresAt: string;
  userAgent?: string;
  revokedAt?: string;
}

/** The account's plugin list: one row per account. Revision 0 is the list no one has written yet. */
export interface PluginListRecord {
  accountId: string;
  revision: number;
  plugins: PluginEntry[];
  updatedAt: string;
}

export const DOMAIN_EVENT_TYPES = [
  'account.created',
  'account.linked',
  'account.unlinked',
  'account.deleted',
  'device.revoked',
  'session.revoked',
] as const;
export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

/** Event log entry. Carries opaque ids only: never an email, a subject value or a token. */
export interface DomainEvent {
  id: string; // evt_…
  type: DomainEventType;
  accountId: string;
  at: string;
  data: Record<string, string | number | boolean | null>;
}

export interface CascadeResult {
  links: number;
  devices: number;
  sessions: string[]; // session ids that belonged to the account
}

export interface AccountStore {
  // accounts
  createAccount(account: AccountRecord): Promise<void>;
  getAccount(id: string): Promise<AccountRecord | null>;
  /** Replaces the display name and avatar of an existing account; a missing account is left missing. */
  updateAccount(account: AccountRecord): Promise<void>;
  /** Removes the account and every row it owns: links, devices, sessions view, plugin list and its events. */
  deleteAccountCascade(id: string): Promise<CascadeResult>;
  /**
   * The same, only if the account holds no plugin entry and no signed-in device, decided and done in one step: a
   * server that registers or writes the list meanwhile keeps the account. null, with nothing removed, otherwise and
   * when there is no such account.
   */
  deleteEmptyAccountCascade(id: string): Promise<CascadeResult | null>;

  // provider links (+ display meta)
  /** Atomic: fails with `false` if (provider, subject) is already linked to any account. */
  insertLink(link: LinkRecord): Promise<boolean>;
  findLink(provider: Provider, subject: string): Promise<LinkRecord | null>;
  listLinks(accountId: string): Promise<LinkRecord[]>;
  updateLink(link: LinkRecord): Promise<void>;
  deleteLink(id: string): Promise<void>;

  // devices
  /** Writes the row whole, but never takes back a revocation: a stored `revokedAt` stays, whatever `device` says. */
  putDevice(device: DeviceRecord): Promise<void>;
  getDevice(id: string): Promise<DeviceRecord | null>;
  findDeviceBySession(sessionId: string): Promise<DeviceRecord | null>;
  listDevices(accountId: string): Promise<DeviceRecord[]>;

  // sessions view
  /**
   * Writes the row whole, but never takes back a revocation or loses the bound device: a stored `revokedAt` stays, and
   * a stored `deviceId` stays unless `session` names one. The caller's copy may be older than either.
   */
  putSession(session: SessionRecord): Promise<void>;
  /** Sets one session's expiry and nothing else (a revocation written meanwhile stays). No-op for an unknown id. */
  setSessionExpiry(id: string, expiresAt: string): Promise<void>;
  getSession(id: string): Promise<SessionRecord | null>;
  listSessions(accountId: string): Promise<SessionRecord[]>;

  // plugin list
  getPluginList(accountId: string): Promise<PluginListRecord | null>;
  /**
   * Compare-and-swap: stores `list` (whose revision is `expected + 1`) only if the stored revision is `expected`
   * (0: no row yet) and the account exists. `false` when another write came first.
   */
  putPluginListIfRevision(list: PluginListRecord, expected: number): Promise<boolean>;

  // event log
  appendEvent(event: DomainEvent): Promise<void>;
  listEvents(filter?: { accountId?: string; type?: DomainEventType }): Promise<DomainEvent[]>;
}
