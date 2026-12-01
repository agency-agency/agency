// Storage interfaces for the account domain. Small and async so Kysely (Postgres / SQLite / D1)
// and R2-style blob adapters can implement them. Runtime-neutral: Web APIs only.
import type { Device, Provider, ProviderLink, Session, TreeManifest } from '@cordis-accounts/contracts';
import type { JWK } from 'jose';

/** Account row. Links, devices and snapshots are separate collections keyed by `accountId`. */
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
  /**
   * Session version ("phase" the session was issued in, after brave/accounts). Sessions below the
   * domain's `minSessionVersion` are refused and hidden from the list. Absent = 1.
   */
  version?: number;
  revokedAt?: string;
}

/** Snapshot metadata. The file bytes live in the BlobStore under `blobKey`, opaque to the store. */
export interface SnapshotRecord {
  id: string; // snap_…
  accountId: string;
  parentId: string | null;
  manifest: TreeManifest;
  createdByDeviceId: string;
  createdAt: string;
  bytes: number;
  blobKey: string;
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

export type PutSnapshotResult = { ok: true } | { ok: false; head: string | null };

export interface CascadeResult {
  links: number;
  devices: number;
  sessions: string[]; // session ids that belonged to the account
  snapshots: number;
  blobKeys: string[]; // blob keys the caller must delete from the BlobStore
  /** Per-service key slots removed (stores that implement ServiceStore). */
  keySlots?: number;
}

export interface AccountStore {
  // accounts
  createAccount(account: AccountRecord): Promise<void>;
  getAccount(id: string): Promise<AccountRecord | null>;
  /** Removes the account and every row it owns (links, devices, sessions view, snapshots, head). Events stay. */
  deleteAccountCascade(id: string): Promise<CascadeResult>;

  // provider links (+ display meta)
  /** Atomic: fails with `false` if (provider, subject) is already linked to any account. */
  insertLink(link: LinkRecord): Promise<boolean>;
  findLink(provider: Provider, subject: string): Promise<LinkRecord | null>;
  listLinks(accountId: string): Promise<LinkRecord[]>;
  updateLink(link: LinkRecord): Promise<void>;
  deleteLink(id: string): Promise<void>;

  // devices
  putDevice(device: DeviceRecord): Promise<void>;
  getDevice(id: string): Promise<DeviceRecord | null>;
  findDeviceBySession(sessionId: string): Promise<DeviceRecord | null>;
  listDevices(accountId: string): Promise<DeviceRecord[]>;

  // sessions view
  putSession(session: SessionRecord): Promise<void>;
  getSession(id: string): Promise<SessionRecord | null>;
  listSessions(accountId: string): Promise<SessionRecord[]>;

  // snapshots metadata + head pointer
  /**
   * Conditional put: inserts `snapshot` and moves the account head to it only if the current head
   * equals `expectedHead` (null = no snapshot yet). Must be atomic with respect to concurrent puts.
   */
  putSnapshotIfHead(snapshot: SnapshotRecord, expectedHead: string | null): Promise<PutSnapshotResult>;
  getSnapshot(id: string): Promise<SnapshotRecord | null>;
  listSnapshots(accountId: string): Promise<SnapshotRecord[]>; // ordered by createdAt ascending
  getHead(accountId: string): Promise<string | null>;
  /** Deletes every snapshot of the account and resets the head. Returns the blob keys to delete. */
  deleteSnapshots(accountId: string): Promise<string[]>;

  // event log
  appendEvent(event: DomainEvent): Promise<void>;
  listEvents(filter?: { accountId?: string; type?: DomainEventType }): Promise<DomainEvent[]>;
}

/** Opaque snapshot bytes. Keys are chosen by the domain; values are never parsed by the store. */
export interface BlobStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

// ---------------------------------------------------------------- service features

/**
 * Per-service key slot (after brave/accounts `user_keys`). At most two slots per (account, service);
 * the serial number starts at 1 and increments on every overwrite of the same slot. Reserved for
 * end-to-end encryption: the domain never puts anything here into `Account.e2eKeySlot` (stays null).
 */
export interface KeySlotRecord {
  accountId: string;
  service: string;
  keyName: string;
  keyMaterial: string; // base64, opaque to the service
  serialNumber: number;
  updatedAt: string;
}

export type PutKeySlotResult = { ok: true; slot: KeySlotRecord } | { ok: false; reason: 'full' };

export type WebhookDeliveryState = 'pending' | 'delivered' | 'failed';

/** One attempt of a webhook delivery. `status` is the HTTP status, or null when the request threw. */
export interface WebhookAttempt {
  at: string;
  status: number | null;
  error?: string; // short class of error ('network', 'timeout', 'http'), never a response body
}

/**
 * Delivery log row for a per-service deletion webhook. Carries opaque ids only. Survives account
 * deletion (it is the record that the services were told).
 */
export interface WebhookDeliveryRecord {
  id: string; // whk_…
  service: string;
  url: string;
  event: 'account.deleted';
  eventId: string; // evt_… of the domain event
  accountId: string;
  createdAt: string;
  state: WebhookDeliveryState;
  attempts: WebhookAttempt[];
  nextAttemptAt: string | null; // null once delivered or failed
}

/** Store extension for the brave/accounts-style service features. MemoryStore implements it. */
export interface ServiceStore {
  /**
   * Atomic upsert of (accountId, service, keyName). Refuses (`full`) when the account already holds
   * `max` other slots for the service. On overwrite the serial number becomes previous + 1.
   */
  putKeySlot(slot: Omit<KeySlotRecord, 'serialNumber'>, max: number): Promise<PutKeySlotResult>;
  getKeySlot(accountId: string, service: string, keyName: string): Promise<KeySlotRecord | null>;
  listKeySlots(accountId: string, service?: string): Promise<KeySlotRecord[]>;
  deleteKeySlot(accountId: string, service: string, keyName: string): Promise<boolean>;

  putDelivery(delivery: WebhookDeliveryRecord): Promise<void>;
  getDelivery(id: string): Promise<WebhookDeliveryRecord | null>;
  /** Ordered by createdAt ascending. `dueBy` selects pending deliveries with nextAttemptAt <= dueBy. */
  listDeliveries(filter?: { service?: string; accountId?: string; state?: WebhookDeliveryState; dueBy?: string }): Promise<WebhookDeliveryRecord[]>;
}

/** Private JWKs are service credentials. Keep them in the private database; never return or log them. */
export interface SigningKeyRecord {
  kid: string;
  publicJwk: JWK;
  privateJwk: JWK;
  createdAt: string;
}

export interface SigningKeyStore {
  getActiveSigningKey(): Promise<SigningKeyRecord | null>;
  getSigningKey(kid: string): Promise<SigningKeyRecord | null>;
  /** Includes previous keys so unexpired tokens remain verifiable after rotation. */
  listSigningKeys(): Promise<SigningKeyRecord[]>;
  /**
   * Atomic compare-and-swap: insert the immutable key and switch the active pointer only when its
   * current kid equals expectedKid (null means no active key). A concurrent winner returns false.
   * Initialization uses this too, so two processes cannot initialize different active keys.
   */
  rotateSigningKey(next: SigningKeyRecord, expectedKid: string | null): Promise<boolean>;
}

export type FullStore = AccountStore & ServiceStore & SigningKeyStore;
