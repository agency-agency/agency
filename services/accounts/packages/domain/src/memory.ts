// In-memory AccountStore. The reference implementation for the conformance suite.
import type { Provider } from '@cordis-accounts/contracts';
import type {
  AccountRecord,
  AccountStore,
  CascadeResult,
  DeviceRecord,
  DomainEvent,
  DomainEventType,
  LinkRecord,
  PluginListRecord,
  SessionRecord,
} from './store.ts';

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStore implements AccountStore {
  #accounts = new Map<string, AccountRecord>();
  #links = new Map<string, LinkRecord>();
  #devices = new Map<string, DeviceRecord>();
  #sessions = new Map<string, SessionRecord>();
  #plugins = new Map<string, PluginListRecord>();
  #events: DomainEvent[] = [];

  async createAccount(account: AccountRecord): Promise<void> {
    if (this.#accounts.has(account.id)) throw new Error(`account exists: ${account.id}`);
    this.#accounts.set(account.id, clone(account));
  }
  async getAccount(id: string): Promise<AccountRecord | null> {
    const a = this.#accounts.get(id);
    return a ? clone(a) : null;
  }
  async updateAccount(account: AccountRecord): Promise<void> {
    if (this.#accounts.has(account.id)) this.#accounts.set(account.id, clone(account));
  }
  async deleteAccountCascade(id: string): Promise<CascadeResult> {
    return this.#cascade(id);
  }
  async deleteEmptyAccountCascade(id: string): Promise<CascadeResult | null> {
    if (!this.#accounts.has(id)) return null;
    if ((this.#plugins.get(id)?.plugins.length ?? 0) > 0) return null;
    for (const d of this.#devices.values()) if (d.accountId === id && !d.revokedAt) return null;
    return this.#cascade(id);
  }
  #cascade(id: string): CascadeResult {
    const out: CascadeResult = { links: 0, devices: 0, sessions: [] };
    for (const [k, l] of this.#links) if (l.accountId === id) (this.#links.delete(k), out.links++);
    for (const [k, d] of this.#devices) if (d.accountId === id) (this.#devices.delete(k), out.devices++);
    for (const [k, s] of this.#sessions) if (s.accountId === id) (this.#sessions.delete(k), out.sessions.push(k));
    this.#plugins.delete(id);
    this.#events = this.#events.filter((e) => e.accountId !== id);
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
    const revokedAt = this.#devices.get(device.id)?.revokedAt;
    this.#devices.set(device.id, clone({ ...device, ...(revokedAt ? { revokedAt } : {}) }));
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
    const { revokedAt, deviceId } = this.#sessions.get(session.id) ?? {};
    this.#sessions.set(session.id, clone({ ...(deviceId ? { deviceId } : {}), ...session, ...(revokedAt ? { revokedAt } : {}) }));
  }
  async setSessionExpiry(id: string, expiresAt: string): Promise<void> {
    const s = this.#sessions.get(id);
    if (s) s.expiresAt = expiresAt;
  }
  async getSession(id: string): Promise<SessionRecord | null> {
    const s = this.#sessions.get(id);
    return s ? clone(s) : null;
  }
  async listSessions(accountId: string): Promise<SessionRecord[]> {
    return [...this.#sessions.values()].filter((s) => s.accountId === accountId).map(clone);
  }

  async getPluginList(accountId: string): Promise<PluginListRecord | null> {
    const l = this.#plugins.get(accountId);
    return l ? clone(l) : null;
  }
  async putPluginListIfRevision(list: PluginListRecord, expected: number): Promise<boolean> {
    if (!this.#accounts.has(list.accountId)) return false;
    if ((this.#plugins.get(list.accountId)?.revision ?? 0) !== expected) return false;
    this.#plugins.set(list.accountId, clone(list));
    return true;
  }

  async appendEvent(event: DomainEvent): Promise<void> {
    this.#events.push(clone(event));
  }
  async listEvents(filter: { accountId?: string; type?: DomainEventType } = {}): Promise<DomainEvent[]> {
    return this.#events
      .filter((e) => (filter.accountId === undefined || e.accountId === filter.accountId) && (filter.type === undefined || e.type === filter.type))
      .map(clone);
  }
}
