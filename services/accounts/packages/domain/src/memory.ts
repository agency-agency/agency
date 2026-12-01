// In-memory AccountStore and BlobStore. The reference implementation for the conformance suite.
import type { Provider } from '@cordis-accounts/contracts';
import type {
  AccountRecord,
  AccountStore,
  BlobStore,
  CascadeResult,
  DeviceRecord,
  DomainEvent,
  DomainEventType,
  KeySlotRecord,
  LinkRecord,
  PutKeySlotResult,
  PutSnapshotResult,
  ServiceStore,
  SessionRecord,
  SigningKeyRecord,
  SigningKeyStore,
  SnapshotRecord,
  WebhookDeliveryRecord,
  WebhookDeliveryState,
} from './store.ts';

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStore implements AccountStore, ServiceStore, SigningKeyStore {
  #accounts = new Map<string, AccountRecord>();
  #links = new Map<string, LinkRecord>();
  #devices = new Map<string, DeviceRecord>();
  #sessions = new Map<string, SessionRecord>();
  #snapshots = new Map<string, SnapshotRecord>();
  #heads = new Map<string, string>();
  #events: DomainEvent[] = [];
  #keySlots = new Map<string, KeySlotRecord>(); // `${accountId}\u0000${service}\u0000${keyName}`
  #deliveries = new Map<string, WebhookDeliveryRecord>();
  #signingKeys = new Map<string, SigningKeyRecord>();
  #activeSigningKey: string | null = null;

  async createAccount(account: AccountRecord): Promise<void> {
    if (this.#accounts.has(account.id)) throw new Error(`account exists: ${account.id}`);
    this.#accounts.set(account.id, clone(account));
  }
  async getAccount(id: string): Promise<AccountRecord | null> {
    const a = this.#accounts.get(id);
    return a ? clone(a) : null;
  }
  async deleteAccountCascade(id: string): Promise<CascadeResult> {
    const out: CascadeResult = { links: 0, devices: 0, sessions: [], snapshots: 0, blobKeys: [] };
    for (const [k, l] of this.#links) if (l.accountId === id) (this.#links.delete(k), out.links++);
    for (const [k, d] of this.#devices) if (d.accountId === id) (this.#devices.delete(k), out.devices++);
    for (const [k, s] of this.#sessions) if (s.accountId === id) (this.#sessions.delete(k), out.sessions.push(k));
    out.blobKeys = await this.deleteSnapshots(id);
    out.snapshots = out.blobKeys.length;
    out.keySlots = 0;
    for (const [k, slot] of this.#keySlots) if (slot.accountId === id) (this.#keySlots.delete(k), out.keySlots++);
    this.#accounts.delete(id);
    return out;
  }

  async insertLink(link: LinkRecord): Promise<boolean> {
    for (const l of this.#links.values()) if (l.provider === link.provider && l.subject === link.subject) return false;
    this.#links.set(link.id, clone(link));
    return true;
  }
  async findLink(provider: Provider, subject: string): Promise<LinkRecord | null> {
    for (const l of this.#links.values()) if (l.provider === provider && l.subject === subject) return clone(l);
    return null;
  }
  async listLinks(accountId: string): Promise<LinkRecord[]> {
    return [...this.#links.values()].filter((l) => l.accountId === accountId).map(clone);
  }
  async updateLink(link: LinkRecord): Promise<void> {
    if (this.#links.has(link.id)) this.#links.set(link.id, clone(link));
  }
  async deleteLink(id: string): Promise<void> {
    this.#links.delete(id);
  }

  async putDevice(device: DeviceRecord): Promise<void> {
    this.#devices.set(device.id, clone(device));
  }
  async getDevice(id: string): Promise<DeviceRecord | null> {
    const d = this.#devices.get(id);
    return d ? clone(d) : null;
  }
  async findDeviceBySession(sessionId: string): Promise<DeviceRecord | null> {
    for (const d of this.#devices.values()) if (d.sessionId === sessionId) return clone(d);
    return null;
  }
  async listDevices(accountId: string): Promise<DeviceRecord[]> {
    return [...this.#devices.values()].filter((d) => d.accountId === accountId).map(clone);
  }

  async putSession(session: SessionRecord): Promise<void> {
    this.#sessions.set(session.id, clone(session));
  }
  async getSession(id: string): Promise<SessionRecord | null> {
    const s = this.#sessions.get(id);
    return s ? clone(s) : null;
  }
  async listSessions(accountId: string): Promise<SessionRecord[]> {
    return [...this.#sessions.values()].filter((s) => s.accountId === accountId).map(clone);
  }

  async putSnapshotIfHead(snapshot: SnapshotRecord, expectedHead: string | null): Promise<PutSnapshotResult> {
    // No await between the check and the write: atomic within the JS event loop.
    const head = this.#heads.get(snapshot.accountId) ?? null;
    if (head !== expectedHead) return { ok: false, head };
    if (this.#snapshots.has(snapshot.id)) throw new Error(`snapshot exists: ${snapshot.id}`);
    this.#snapshots.set(snapshot.id, clone(snapshot));
    this.#heads.set(snapshot.accountId, snapshot.id);
    return { ok: true };
  }
  async getSnapshot(id: string): Promise<SnapshotRecord | null> {
    const s = this.#snapshots.get(id);
    return s ? clone(s) : null;
  }
  async listSnapshots(accountId: string): Promise<SnapshotRecord[]> {
    return [...this.#snapshots.values()].filter((s) => s.accountId === accountId).map(clone);
  }
  async getHead(accountId: string): Promise<string | null> {
    return this.#heads.get(accountId) ?? null;
  }
  async deleteSnapshots(accountId: string): Promise<string[]> {
    const keys: string[] = [];
    for (const [k, s] of this.#snapshots) if (s.accountId === accountId) (this.#snapshots.delete(k), keys.push(s.blobKey));
    this.#heads.delete(accountId);
    return keys;
  }

  async appendEvent(event: DomainEvent): Promise<void> {
    this.#events.push(clone(event));
  }
  async listEvents(filter: { accountId?: string; type?: DomainEventType } = {}): Promise<DomainEvent[]> {
    return this.#events
      .filter((e) => (filter.accountId === undefined || e.accountId === filter.accountId) && (filter.type === undefined || e.type === filter.type))
      .map(clone);
  }

  // ---- ServiceStore
  async putKeySlot(slot: Omit<KeySlotRecord, 'serialNumber'>, max: number): Promise<PutKeySlotResult> {
    // No await between the count and the write: atomic within the JS event loop.
    const key = slotKey(slot.accountId, slot.service, slot.keyName);
    let others = 0;
    for (const [k, s] of this.#keySlots) if (k !== key && s.accountId === slot.accountId && s.service === slot.service) others++;
    if (others >= max) return { ok: false, reason: 'full' };
    const prev = this.#keySlots.get(key);
    const rec: KeySlotRecord = { ...slot, serialNumber: prev ? prev.serialNumber + 1 : 1 };
    this.#keySlots.set(key, clone(rec));
    return { ok: true, slot: clone(rec) };
  }
  async getKeySlot(accountId: string, service: string, keyName: string): Promise<KeySlotRecord | null> {
    const s = this.#keySlots.get(slotKey(accountId, service, keyName));
    return s ? clone(s) : null;
  }
  async listKeySlots(accountId: string, service?: string): Promise<KeySlotRecord[]> {
    return [...this.#keySlots.values()]
      .filter((s) => s.accountId === accountId && (service === undefined || s.service === service))
      .sort((a, b) => (a.service + '\u0000' + a.keyName < b.service + '\u0000' + b.keyName ? -1 : 1))
      .map(clone);
  }
  async deleteKeySlot(accountId: string, service: string, keyName: string): Promise<boolean> {
    return this.#keySlots.delete(slotKey(accountId, service, keyName));
  }

  async putDelivery(delivery: WebhookDeliveryRecord): Promise<void> {
    this.#deliveries.set(delivery.id, clone(delivery));
  }
  async getDelivery(id: string): Promise<WebhookDeliveryRecord | null> {
    const d = this.#deliveries.get(id);
    return d ? clone(d) : null;
  }
  async listDeliveries(
    filter: { service?: string; accountId?: string; state?: WebhookDeliveryState; dueBy?: string } = {},
  ): Promise<WebhookDeliveryRecord[]> {
    return [...this.#deliveries.values()]
      .filter(
        (d) =>
          (filter.service === undefined || d.service === filter.service) &&
          (filter.accountId === undefined || d.accountId === filter.accountId) &&
          (filter.state === undefined || d.state === filter.state) &&
          (filter.dueBy === undefined || (d.state === 'pending' && d.nextAttemptAt !== null && d.nextAttemptAt <= filter.dueBy)),
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .map(clone);
  }

  async getActiveSigningKey(): Promise<SigningKeyRecord | null> {
    return this.#activeSigningKey === null ? null : this.getSigningKey(this.#activeSigningKey);
  }
  async getSigningKey(kid: string): Promise<SigningKeyRecord | null> {
    const key = this.#signingKeys.get(kid);
    return key ? clone(key) : null;
  }
  async listSigningKeys(): Promise<SigningKeyRecord[]> {
    return [...this.#signingKeys.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.kid.localeCompare(b.kid)).map(clone);
  }
  async rotateSigningKey(next: SigningKeyRecord, expectedKid: string | null): Promise<boolean> {
    // No await between the check and write: one process wins initialization or a rotation race.
    if (this.#activeSigningKey !== expectedKid) return false;
    if (this.#signingKeys.has(next.kid)) throw new Error('signing key already exists');
    this.#signingKeys.set(next.kid, clone(next));
    this.#activeSigningKey = next.kid;
    return true;
  }
}

const slotKey = (accountId: string, service: string, keyName: string) => `${accountId}\u0000${service}\u0000${keyName}`;

export class MemoryBlobStore implements BlobStore {
  #blobs = new Map<string, Uint8Array>();
  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.#blobs.set(key, bytes.slice());
  }
  async get(key: string): Promise<Uint8Array | null> {
    const b = this.#blobs.get(key);
    return b ? b.slice() : null;
  }
  async delete(key: string): Promise<void> {
    this.#blobs.delete(key);
  }
  /** Test helper: number of stored blobs. */
  get size(): number {
    return this.#blobs.size;
  }
}
