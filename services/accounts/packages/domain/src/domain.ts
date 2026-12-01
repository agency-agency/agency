// The account domain: operations that enforce the PLAN §3 rules over an AccountStore + BlobStore.
// Runtime-neutral (Web APIs only). Every read is scoped by the caller's accountId; a foreign id is
// indistinguishable from a missing one (not_found, never forbidden).
import {
  DeviceCapabilityReport,
  ProfileSnapshotUpload,
  SnapshotId,
  type Account,
  type Device,
  type ProfileSnapshot,
  type Provider,
  type ProviderLink,
  type Session,
  type SnapshotSummary,
} from '@cordis-accounts/contracts';
import { DomainError } from './errors.ts';
import { deviceAlias, newId, opaqueId } from './ids.ts';
import type { AccountStore, BlobStore, DomainEvent, DomainEventType, LinkRecord, SessionRecord, SnapshotRecord } from './store.ts';
import { integrityValidator, type SnapshotValidator } from './validator.ts';

/** Receives every domain event after it is written to the store's event log (webhooks, files, queues). */
export interface EventSink {
  emit(event: DomainEvent): Promise<void>;
}

/** Revokes a session in the auth layer (Better Auth) when the domain revokes it. */
export interface SessionRevoker {
  revoke(sessionId: string): Promise<void>;
}

/** Remove the identity in the auth layer before removing its domain projection. */
export interface AuthLinkRemover {
  remove(link: LinkRecord): Promise<void>;
}

export interface DomainDeps {
  store: AccountStore;
  blobs: BlobStore;
  validator?: SnapshotValidator;
  events?: EventSink;
  sessionRevoker?: SessionRevoker;
  authLinkRemover?: AuthLinkRemover;
  clock?: () => Date;
  /** Upper bound on decoded snapshot bytes. Default 8 MiB. */
  maxSnapshotBytes?: number;
  /** Version stamped on sessions first observed without one (after brave/accounts). Default 1. */
  sessionVersion?: number;
  /** Sessions below this version are refused (`session_outdated`) and hidden from lists. Default 1. */
  minSessionVersion?: number;
}

/** A session as the auth layer resolved it. */
export interface Principal {
  sessionId: string;
  accountId: string;
  kind: Session['kind'];
  createdAt: string;
  expiresAt: string;
  userAgent?: string;
  /** Session version as issued by the auth layer, when it tracks one. */
  version?: number;
}

/** Identity proven by a provider callback. `subject` is google `sub` / String(github id). */
export interface ProviderIdentity {
  provider: Provider;
  subject: string;
  displayName: string;
  avatarUrl?: string;
  providerLogin?: string;
  /** Stored for display only. Never matched on. */
  email?: string;
}

export interface Heartbeat {
  lastSnapshotApplied?: string;
}

const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeBase64(s: string): Uint8Array | null {
  if (!B64.test(s)) return null;
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function checkSubject(subject: string): void {
  if (typeof subject !== 'string' || subject.length === 0 || subject.includes('@'))
    throw new DomainError('invalid_request', { reason: 'subject' });
}

export class AccountDomain {
  readonly store: AccountStore;
  readonly blobs: BlobStore;
  readonly validator: SnapshotValidator;
  readonly #events: EventSink[];
  readonly #revoker?: SessionRevoker;
  readonly #linkRemover?: AuthLinkRemover;
  readonly #unlinkTails = new Map<string, Promise<void>>();
  readonly #clock: () => Date;
  readonly maxSnapshotBytes: number;
  readonly sessionVersion: number;
  readonly minSessionVersion: number;

  constructor(deps: DomainDeps) {
    this.store = deps.store;
    this.blobs = deps.blobs;
    this.validator = deps.validator ?? integrityValidator;
    this.#events = deps.events ? [deps.events] : [];
    this.#revoker = deps.sessionRevoker;
    this.#linkRemover = deps.authLinkRemover;
    this.#clock = deps.clock ?? (() => new Date());
    this.maxSnapshotBytes = deps.maxSnapshotBytes ?? 8 * 1024 * 1024;
    this.sessionVersion = deps.sessionVersion ?? 1;
    this.minSessionVersion = deps.minSessionVersion ?? 1;
    if (![this.sessionVersion, this.minSessionVersion].every((v) => Number.isSafeInteger(v) && v > 0)) throw new Error('session versions must be positive integers');
    if (this.sessionVersion < this.minSessionVersion) throw new Error('sessionVersion must be >= minSessionVersion');
  }

  /** Add an event sink after construction (the service features attach their webhook sink here). */
  addEventSink(sink: EventSink): void {
    this.#events.push(sink);
  }

  /** Current domain clock (shared with the service features). */
  now(): Date {
    return this.#clock();
  }

  #now(): string {
    return this.#clock().toISOString();
  }

  async #emit(type: DomainEventType, accountId: string, data: DomainEvent['data'] = {}): Promise<void> {
    const event: DomainEvent = { id: opaqueId('evt'), type, accountId, at: this.#now(), data };
    await this.store.appendEvent(event);
    for (const sink of this.#events) await sink.emit(event);
  }

  // ---------------------------------------------------------------- accounts and links

  /**
   * Sign-in by provider identity. Looks up (provider, subject) only. Never matches or merges by email:
   * two people with the same email on different providers get two accounts.
   */
  async signIn(identity: ProviderIdentity): Promise<{ account: Account; created: boolean }> {
    checkSubject(identity.subject);
    const existing = await this.store.findLink(identity.provider, identity.subject);
    if (existing) {
      await this.store.updateLink({ ...existing, lastSeenAt: this.#now() });
      return { account: await this.getAccount(existing.accountId, { reveal: true }), created: false };
    }
    const now = this.#now();
    const accountId = newId('acct');
    await this.store.createAccount({
      id: accountId,
      createdAt: now,
      displayName: (identity.displayName || 'Agency user').slice(0, 80),
      ...(identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}),
    });
    const inserted = await this.store.insertLink(this.#linkRecord(accountId, identity, now));
    if (!inserted) {
      // Lost a race with a concurrent first sign-in for the same subject: drop ours, use theirs.
      await this.store.deleteAccountCascade(accountId);
      return this.signIn(identity);
    }
    await this.#emit('account.created', accountId, { provider: identity.provider });
    return { account: await this.getAccount(accountId, { reveal: true }), created: true };
  }

  #linkRecord(accountId: string, identity: ProviderIdentity, now: string): ProviderLink {
    return {
      id: newId('link'),
      accountId,
      provider: identity.provider,
      subject: identity.subject,
      ...(identity.providerLogin ? { providerLogin: identity.providerLogin } : {}),
      ...(identity.email ? { emailAtLink: identity.email } : {}),
      linkedAt: now,
      lastSeenAt: now,
    };
  }

  async getAccount(accountId: string, opts: { reveal?: boolean } = {}): Promise<Account> {
    const a = await this.store.getAccount(accountId);
    if (!a) throw new DomainError('not_found');
    return {
      id: a.id,
      createdAt: a.createdAt,
      displayName: a.displayName,
      ...(a.avatarUrl ? { avatarUrl: a.avatarUrl } : {}),
      links: await this.listLinks(accountId, opts),
      e2eKeySlot: null,
    };
  }

  async listLinks(accountId: string, opts: { reveal?: boolean } = {}): Promise<ProviderLink[]> {
    const links = await this.store.listLinks(accountId);
    links.sort((x, y) => (x.linkedAt < y.linkedAt ? -1 : x.linkedAt > y.linkedAt ? 1 : 0));
    return opts.reveal ? links : links.map(({ emailAtLink: _e, ...rest }) => rest);
  }

  /** Link another provider identity to a signed-in account. Refuses one already bound elsewhere. */
  async linkProvider(accountId: string, identity: ProviderIdentity): Promise<ProviderLink> {
    checkSubject(identity.subject);
    if (!(await this.store.getAccount(accountId))) throw new DomainError('not_found');
    const existing = await this.store.findLink(identity.provider, identity.subject);
    if (existing) {
      if (existing.accountId === accountId) return existing; // idempotent re-link
      throw new DomainError('link_conflict');
    }
    const mine = await this.store.listLinks(accountId);
    if (mine.some((l) => l.provider === identity.provider)) throw new DomainError('provider_already_linked');
    const link = this.#linkRecord(accountId, identity, this.#now());
    if (!(await this.store.insertLink(link))) throw new DomainError('link_conflict');
    await this.#emit('account.linked', accountId, { provider: identity.provider, linkId: link.id });
    return link;
  }

  /** Unlink a provider. Refuses the last link; a foreign link id is not_found. */
  async unlinkProvider(accountId: string, linkId: string): Promise<void> {
    // Serialize the in-memory trunk; durable adapters additionally guard their auth+projection
    // deletion atomically so independent service processes cannot remove both final identities.
    const previous = this.#unlinkTails.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.#unlinkTails.set(accountId, tail);
    await previous;
    try { await this.#unlinkProvider(accountId, linkId); }
    finally {
      release();
      if (this.#unlinkTails.get(accountId) === tail) this.#unlinkTails.delete(accountId);
    }
  }

  async #unlinkProvider(accountId: string, linkId: string): Promise<void> {
    const mine = await this.store.listLinks(accountId);
    const link = mine.find((l) => l.id === linkId);
    if (!link) throw new DomainError('not_found');
    if (mine.length <= 1) throw new DomainError('last_link');
    // Better Auth decides future sign-in from its own account rows. Removing only the projection
    // leaves the identity able to authenticate as this account. Fail closed if removal fails.
    await this.#linkRemover?.remove(link);
    await this.store.deleteLink(linkId);
    await this.#emit('account.unlinked', accountId, { provider: link.provider, linkId });
  }

  /** Deletion cascade: links, devices, sessions (revoked in the auth layer too), snapshots and blobs. */
  async deleteAccount(accountId: string): Promise<{ devices: number; snapshots: number; links: number; sessions: number }> {
    if (!(await this.store.getAccount(accountId))) throw new DomainError('not_found');
    const r = await this.store.deleteAccountCascade(accountId);
    for (const key of r.blobKeys) await this.blobs.delete(key);
    for (const sid of r.sessions) await this.#revoker?.revoke(sid);
    await this.#emit('account.deleted', accountId, { devices: r.devices, snapshots: r.snapshots, links: r.links });
    return { devices: r.devices, snapshots: r.snapshots, links: r.links, sessions: r.sessions.length };
  }

  // ---------------------------------------------------------------- sessions view

  /**
   * Record (or refresh) the domain's view of a resolved session and refuse revoked ones.
   * Called by the app's authz middleware on every authenticated request.
   */
  async observeSession(p: Principal): Promise<SessionRecord> {
    if (Date.parse(p.expiresAt) <= this.#clock().getTime()) throw new DomainError('unauthorized');
    if (!(await this.store.getAccount(p.accountId))) throw new DomainError('unauthorized');
    let rec = await this.store.getSession(p.sessionId);
    if (rec && rec.accountId !== p.accountId) throw new DomainError('unauthorized');
    if (rec?.revokedAt) throw new DomainError(rec.kind === 'device' ? 'device_revoked' : 'session_revoked');
    if (!rec) {
      rec = {
        id: p.sessionId,
        accountId: p.accountId,
        kind: p.kind,
        createdAt: p.createdAt,
        expiresAt: p.expiresAt,
        ...(p.userAgent ? { userAgent: p.userAgent.slice(0, 512) } : {}),
        version: p.version ?? this.sessionVersion,
      };
      await this.store.putSession(rec);
    }
    if ((rec.version ?? 1) < this.minSessionVersion) throw new DomainError('session_outdated');
    if (rec.deviceId) {
      const d = await this.store.getDevice(rec.deviceId);
      if (!d || d.revokedAt) throw new DomainError('device_revoked');
    }
    return rec;
  }

  async listSessions(accountId: string, currentSessionId?: string): Promise<Session[]> {
    const rows = await this.store.listSessions(accountId);
    const now = this.#clock().getTime();
    return rows
      .filter((s) => !s.revokedAt && (s.version ?? 1) >= this.minSessionVersion && Date.parse(s.expiresAt) > now)
      .sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0))
      .map((s) => ({
        id: s.id,
        accountId: s.accountId,
        kind: s.kind,
        ...(s.deviceId ? { deviceId: s.deviceId } : {}),
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        ...(s.userAgent ? { userAgent: s.userAgent } : {}),
        current: s.id === currentSessionId,
      }));
  }

  /**
   * Revoke one of the caller's sessions (brave/accounts `DELETE /sessions/{id}`). A foreign or unknown
   * id is not_found. Revoking a device's session revokes the device too, so the two never disagree.
   */
  async revokeSession(accountId: string, sessionId: string): Promise<{ revoked: string; deviceId?: string }> {
    const s = await this.store.getSession(sessionId);
    if (!s || s.accountId !== accountId || s.revokedAt) throw new DomainError('not_found');
    if (s.deviceId) {
      await this.revokeDevice(accountId, s.deviceId);
      return { revoked: sessionId, deviceId: s.deviceId };
    }
    await this.#revokeSession(sessionId);
    await this.#emit('session.revoked', accountId, { sessionId });
    return { revoked: sessionId };
  }

  /**
   * Revoke every other browser session of the account. Device sessions stay unless `includeDevices`
   * (a device is revoked from the devices list, where the person sees which machine it is).
   */
  async revokeOtherSessions(accountId: string, currentSessionId: string, opts: { includeDevices?: boolean } = {}): Promise<{ revoked: string[] }> {
    const out: string[] = [];
    for (const s of await this.store.listSessions(accountId)) {
      if (s.id === currentSessionId || s.revokedAt) continue;
      if (s.kind === 'device' && !opts.includeDevices) continue;
      if (s.deviceId) await this.revokeDevice(accountId, s.deviceId);
      else {
        await this.#revokeSession(s.id);
        await this.#emit('session.revoked', accountId, { sessionId: s.id });
      }
      out.push(s.id);
    }
    return { revoked: out };
  }

  async #revokeSession(sessionId: string): Promise<void> {
    const s = await this.store.getSession(sessionId);
    if (s && !s.revokedAt) await this.store.putSession({ ...s, revokedAt: this.#now() });
    await this.#revoker?.revoke(sessionId);
  }

  // ---------------------------------------------------------------- devices

  /** Register the calling device session. Only a device-kind session may register; idempotent per session. */
  async registerDevice(p: Principal, report: unknown): Promise<Device> {
    if (p.kind !== 'device') throw new DomainError('device_session_required');
    const parsed = DeviceCapabilityReport.safeParse(report);
    if (!parsed.success) throw new DomainError('invalid_request', { reason: 'report' });
    const session = await this.observeSession(p);
    const now = this.#now();
    const existing = await this.store.findDeviceBySession(p.sessionId);
    if (existing) {
      if (existing.revokedAt) throw new DomainError('device_revoked');
      const updated: Device = { ...existing, report: parsed.data, lastContactAt: now };
      await this.store.putDevice(updated);
      return updated;
    }
    const device: Device = {
      id: newId('dev'),
      accountId: p.accountId,
      alias: deviceAlias(),
      sessionId: p.sessionId,
      report: parsed.data,
      registeredAt: now,
      lastContactAt: now,
    };
    await this.store.putDevice(device);
    await this.store.putSession({ ...session, deviceId: device.id });
    return device;
  }

  async listDevices(accountId: string): Promise<Device[]> {
    const ds = await this.store.listDevices(accountId);
    return ds.sort((x, y) => (x.registeredAt < y.registeredAt ? -1 : x.registeredAt > y.registeredAt ? 1 : 0));
  }

  async #ownDevice(accountId: string, deviceId: string): Promise<Device> {
    const d = await this.store.getDevice(deviceId);
    if (!d || d.accountId !== accountId) throw new DomainError('not_found');
    return d;
  }

  /** Revoke a device and the session that is its credential. Idempotent. */
  async revokeDevice(accountId: string, deviceId: string): Promise<Device> {
    const d = await this.#ownDevice(accountId, deviceId);
    if (d.revokedAt) return d;
    const revoked: Device = { ...d, revokedAt: this.#now() };
    await this.store.putDevice(revoked);
    await this.#revokeSession(d.sessionId);
    await this.#emit('device.revoked', accountId, { deviceId });
    return revoked;
  }

  /** Device heartbeat: only the device's own session may call it. */
  async heartbeat(p: Principal, deviceId: string, body: Heartbeat = {}): Promise<Device> {
    const d = await this.#ownDevice(p.accountId, deviceId);
    if (d.revokedAt) throw new DomainError('device_revoked');
    if (p.kind !== 'device' || d.sessionId !== p.sessionId) throw new DomainError('forbidden', { reason: 'not_this_device' });
    const updated: Device = { ...d, lastContactAt: this.#now() };
    if (body.lastSnapshotApplied !== undefined) {
      if (!SnapshotId.safeParse(body.lastSnapshotApplied).success) throw new DomainError('invalid_request', { reason: 'lastSnapshotApplied' });
      const s = await this.store.getSnapshot(body.lastSnapshotApplied);
      if (!s || s.accountId !== p.accountId) throw new DomainError('invalid_request', { reason: 'lastSnapshotApplied' });
      updated.lastSnapshotApplied = body.lastSnapshotApplied;
    }
    await this.store.putDevice(updated);
    return updated;
  }

  // ---------------------------------------------------------------- snapshots

  /**
   * Conditional snapshot put. `ifMatch` is the If-Match header: the expected head id, or "" for none.
   * Validates (structure + injected validator), stores bytes opaque, then moves the head atomically.
   */
  async putSnapshot(p: Principal, upload: unknown, ifMatch: string | null | undefined): Promise<SnapshotSummary> {
    if (ifMatch === null || ifMatch === undefined) throw new DomainError('precondition_required');
    const expected = ifMatch.replace(/^W\//, '').replace(/^"(.*)"$/, '$1') || null;
    const parsed = ProfileSnapshotUpload.safeParse(upload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new DomainError('invalid_request', { reason: 'schema', path: issue ? issue.path.join('.') : null });
    }
    const u = parsed.data;
    if (u.parentId !== expected) throw new DomainError('parent_mismatch');
    if (u.manifest.accountId !== p.accountId) throw new DomainError('manifest_account_mismatch');

    const device = await this.store.getDevice(u.createdByDeviceId);
    if (!device || device.accountId !== p.accountId) throw new DomainError('invalid_request', { reason: 'createdByDeviceId' });
    if (device.revokedAt) throw new DomainError('device_revoked');
    if (p.kind === 'device' && device.sessionId !== p.sessionId) throw new DomainError('forbidden', { reason: 'not_this_device' });

    const head = await this.store.getHead(p.accountId);
    if (head !== expected) throw new DomainError('precondition_failed', { head });

    const files = new Map<string, Uint8Array>();
    let bytes = 0;
    for (const [path, b64] of Object.entries(u.files)) {
      const decoded = decodeBase64(b64);
      if (!decoded) throw new DomainError('snapshot_rejected', { rule: 'file.base64', path });
      bytes += decoded.byteLength;
      if (bytes > this.maxSnapshotBytes) throw new DomainError('payload_too_large');
      files.set(path, decoded);
    }
    const verdict = await this.validator.validate({ accountId: p.accountId, manifest: u.manifest, files });
    if (!verdict.ok) throw new DomainError('snapshot_rejected', { rule: verdict.rule, path: verdict.path ?? null });

    const id = newId('snap');
    const blobKey = `${p.accountId}/${id}`;
    await this.blobs.put(blobKey, new TextEncoder().encode(JSON.stringify(u.files)));
    const record: SnapshotRecord = {
      id,
      accountId: p.accountId,
      parentId: expected,
      manifest: u.manifest,
      createdByDeviceId: u.createdByDeviceId,
      createdAt: this.#now(),
      bytes,
      blobKey,
    };
    const r = await this.store.putSnapshotIfHead(record, expected);
    if (!r.ok) {
      await this.blobs.delete(blobKey);
      throw new DomainError('precondition_failed', { head: r.head });
    }
    return summary(record);
  }

  async listSnapshots(accountId: string): Promise<SnapshotSummary[]> {
    return (await this.store.listSnapshots(accountId)).map(summary);
  }

  async getHead(accountId: string): Promise<{ snapshotId: string | null }> {
    return { snapshotId: await this.store.getHead(accountId) };
  }

  /** Full snapshot; a foreign or unknown id is not_found. */
  async getSnapshot(accountId: string, id: string): Promise<ProfileSnapshot> {
    const s = await this.store.getSnapshot(id);
    if (!s || s.accountId !== accountId) throw new DomainError('not_found');
    const blob = await this.blobs.get(s.blobKey);
    if (!blob) throw new DomainError('not_found');
    const files = JSON.parse(new TextDecoder().decode(blob)) as Record<string, string>;
    return {
      id: s.id,
      accountId: s.accountId,
      parentId: s.parentId,
      manifest: s.manifest,
      files,
      createdByDeviceId: s.createdByDeviceId,
      createdAt: s.createdAt,
      bytes: s.bytes,
    };
  }

  async deleteSnapshots(accountId: string): Promise<{ deleted: number }> {
    const keys = await this.store.deleteSnapshots(accountId);
    for (const k of keys) await this.blobs.delete(k);
    return { deleted: keys.length };
  }
}

function summary(s: SnapshotRecord): SnapshotSummary {
  return { id: s.id, parentId: s.parentId, createdAt: s.createdAt, bytes: s.bytes, createdByDeviceId: s.createdByDeviceId };
}
