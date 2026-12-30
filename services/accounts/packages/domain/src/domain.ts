// The account domain: operations that enforce the account rules over an AccountStore.
// Runtime-neutral (Web APIs only). Every read is scoped by the caller's accountId; a foreign id is
// indistinguishable from a missing one (not_found, never forbidden).
import {
  DeviceCapabilityReport,
  PLUGIN_LIST_MAX_ENTRIES,
  PluginEntry,
  checkPluginEntries,
  type Account,
  type Device,
  type PluginList,
  type Provider,
  type ProviderLink,
  type Session,
  type TakeoverOffer,
} from '@cordis-accounts/contracts';
import { DomainError } from './errors.ts';
import { deviceAlias, newId, opaqueId } from './ids.ts';
import type { AccountStore, CascadeResult, DomainEvent, DomainEventType, LinkRecord, SessionRecord } from './store.ts';
import { AccountSync, type SyncStore } from './sync.ts';

/** Receives every domain event after it is written to the store's event log (files, queues). */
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

/** The auth layer's own rows of an account (Better Auth's user, provider rows, sessions and device codes). */
export interface AuthAccounts {
  /**
   * Deletes all of them, sessions included, when the account is deleted. It runs before the domain removes its own
   * rows, which are still there; `links` and `sessions` are the account's, so the auth layer can find its user and
   * forget the sessions' revoked tokens.
   */
  remove(accountId: string, owned: { links: LinkRecord[]; sessions: string[] }): Promise<void>;
  /** Gives the account `identity` as a sign-in in the auth layer, whose hooks then link it in the domain. */
  add(accountId: string, identity: ProviderIdentity): Promise<void>;
}

export interface DomainDeps {
  store: AccountStore;
  events?: EventSink;
  sessionRevoker?: SessionRevoker;
  authLinkRemover?: AuthLinkRemover;
  authAccounts?: AuthAccounts;
  /** Agencies, skills and keys (sync.ts). Without it those routes answer not_found. */
  sync?: SyncStore;
  clock?: () => Date;
}

/** A session as the auth layer resolved it. */
export interface Principal {
  sessionId: string;
  accountId: string;
  kind: Session['kind'];
  createdAt: string;
  expiresAt: string;
  userAgent?: string;
}

/**
 * Identity proven by a provider callback. `subject` is google `sub` / String(github id). The display name,
 * the avatar and the GitHub login are refreshed at each sign-in. No e-mail address is ever taken.
 */
export interface ProviderIdentity {
  provider: Provider;
  subject: string;
  displayName: string;
  avatarUrl?: string;
  providerLogin?: string;
}

function checkSubject(subject: string): void {
  if (typeof subject !== 'string' || subject.length === 0 || subject.includes('@'))
    throw new DomainError('invalid_request', { reason: 'subject' });
}

const displayNameOf = (identity: ProviderIdentity): string => (identity.displayName || 'Agency user').slice(0, 80);

export class AccountDomain {
  readonly store: AccountStore;
  readonly #events: EventSink[];
  readonly #revoker?: SessionRevoker;
  readonly #linkRemover?: AuthLinkRemover;
  readonly #authAccounts?: AuthAccounts;
  readonly #unlinkTails = new Map<string, Promise<void>>();
  readonly #clock: () => Date;
  /** The account's agencies, skills and keys; null when the service keeps none. */
  readonly sync: AccountSync | null;

  constructor(deps: DomainDeps) {
    this.store = deps.store;
    this.#events = deps.events ? [deps.events] : [];
    this.#revoker = deps.sessionRevoker;
    this.#linkRemover = deps.authLinkRemover;
    this.#authAccounts = deps.authAccounts;
    this.#clock = deps.clock ?? (() => new Date());
    this.sync = deps.sync ? new AccountSync(deps.store, deps.sync, this.#clock) : null;
  }

  #now(): string {
    return this.#clock().toISOString();
  }

  async #emit(type: DomainEventType, accountId: string, data: DomainEvent['data'] = {}, opts: { keep?: boolean } = {}): Promise<void> {
    const event: DomainEvent = { id: opaqueId('evt'), type, accountId, at: this.#now(), data };
    if (opts.keep !== false) await this.store.appendEvent(event);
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
      await this.#refresh(existing, identity);
      return { account: await this.getAccount(existing.accountId), created: false };
    }
    const now = this.#now();
    const accountId = newId('acct');
    await this.store.createAccount({
      id: accountId,
      createdAt: now,
      displayName: displayNameOf(identity),
      ...(identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}),
    });
    const inserted = await this.store.insertLink(this.#linkRecord(accountId, identity, now));
    if (!inserted) {
      // Lost a race with a concurrent first sign-in for the same subject: drop ours, use theirs.
      await this.store.deleteAccountCascade(accountId);
      return this.signIn(identity);
    }
    await this.#emit('account.created', accountId, { provider: identity.provider });
    return { account: await this.getAccount(accountId), created: true };
  }

  /**
   * Refreshes the stored login, display name and avatar of an identity that is already linked, as a sign-in
   * does, and answers whether it was linked. Never creates an account.
   */
  async refreshIdentity(identity: ProviderIdentity): Promise<boolean> {
    checkSubject(identity.subject);
    const existing = await this.store.findLink(identity.provider, identity.subject);
    if (existing) await this.#refresh(existing, identity);
    return existing !== null;
  }

  /** The link takes the identity's fresh details; the account takes the display name and avatar of its latest sign-in. */
  async #refresh(link: LinkRecord, identity: ProviderIdentity): Promise<void> {
    const now = this.#now();
    await this.store.updateLink({ ...this.#linkRecord(link.accountId, identity, link.linkedAt), id: link.id, lastSeenAt: now });
    const account = await this.store.getAccount(link.accountId);
    if (!account) return;
    const { avatarUrl: _a, ...rest } = account;
    await this.store.updateAccount({ ...rest, displayName: displayNameOf(identity), ...(identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}) });
  }

  #linkRecord(accountId: string, identity: ProviderIdentity, now: string): ProviderLink {
    return {
      id: newId('link'),
      accountId,
      provider: identity.provider,
      subject: identity.subject,
      ...(identity.providerLogin ? { providerLogin: identity.providerLogin } : {}),
      displayName: displayNameOf(identity),
      ...(identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}),
      linkedAt: now,
      lastSeenAt: now,
    };
  }

  async getAccount(accountId: string): Promise<Account> {
    const a = await this.store.getAccount(accountId);
    if (!a) throw new DomainError('not_found');
    return {
      id: a.id,
      createdAt: a.createdAt,
      displayName: a.displayName,
      ...(a.avatarUrl ? { avatarUrl: a.avatarUrl } : {}),
      links: await this.listLinks(accountId),
    };
  }

  async listLinks(accountId: string): Promise<ProviderLink[]> {
    const links = await this.store.listLinks(accountId);
    return links.sort((x, y) => (x.linkedAt < y.linkedAt ? -1 : x.linkedAt > y.linkedAt ? 1 : 0));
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

  /**
   * Deletion cascade: first the auth layer's own rows (its user, provider rows and every session), or without an auth
   * layer each session revoked; then links, devices, sessions, the plugin list and the account's events. In that order
   * a deletion that fails half way leaves the account in place: the next sign-in creates the auth rows again, reaches
   * the account and can delete it. `account.deleted` goes to the event sinks only: nothing of the account stays.
   */
  async deleteAccount(accountId: string): Promise<{ devices: number; links: number; sessions: number }> {
    if (!(await this.store.getAccount(accountId))) throw new DomainError('not_found');
    const links = await this.store.listLinks(accountId);
    const sessions = (await this.store.listSessions(accountId)).map((s) => s.id);
    await this.#removeAuth(accountId, links, sessions);
    return this.#deleted(accountId, await this.store.deleteAccountCascade(accountId));
  }

  /** The auth layer's rows of an account: its user, provider rows and every session; without an auth layer, each session revoked. */
  async #removeAuth(accountId: string, links: LinkRecord[], sessions: string[]): Promise<void> {
    if (this.#authAccounts) await this.#authAccounts.remove(accountId, { links, sessions });
    else for (const sid of sessions) await this.#revoker?.revoke(sid);
  }

  /** What follows the store's cascade: the sinks hear of it. */
  async #deleted(accountId: string, r: CascadeResult): Promise<{ devices: number; links: number; sessions: number }> {
    await this.#emit('account.deleted', accountId, { devices: r.devices, links: r.links }, { keep: false });
    return { devices: r.devices, links: r.links, sessions: r.sessions.length };
  }

  // ---------------------------------------------------------------- taking over an empty account

  /**
   * A sign-in this account proved while linking, which another account holds: that account, what it holds, and
   * whether the link may take it over. It may only when the other account holds no plugin entries and no devices,
   * and when this account has no sign-in of that provider yet. not_found when no other account holds it.
   */
  async takeoverCheck(accountId: string, provider: Provider, subject: string): Promise<Omit<TakeoverOffer, 'expiresAt'>> {
    const identity = await this.store.findLink(provider, subject);
    if (!identity || identity.accountId === accountId) throw new DomainError('not_found');
    const other = await this.getAccount(identity.accountId);
    const plugins = (await this.store.getPluginList(other.id))?.plugins.length ?? 0;
    const devices = (await this.store.listDevices(other.id)).filter((d) => !d.revokedAt).length; // signed-in devices only
    const mine = await this.store.listLinks(accountId);
    // Synced agencies, skills and keys hold an account too (the store's empty-account check counts them).
    const holds = plugins > 0 || devices > 0 || ((await this.sync?.holds(other.id)) ?? false);
    const refusal = mine.some((l) => l.provider === provider) ? 'provider_already_linked' : holds ? 'account_not_empty' : null;
    return {
      identity,
      account: { id: other.id, createdAt: other.createdAt, displayName: other.displayName, links: other.links, plugins, devices },
      refusal,
    };
  }

  /**
   * Takes over the other account that holds `provider`/`subject`, after the person confirmed it: deletes that account
   * (it must hold nothing) and gives this account the sign-in. Two accounts that both hold something never merge.
   */
  async takeOver(accountId: string, provider: Provider, subject: string): Promise<ProviderLink> {
    if (!(await this.store.getAccount(accountId))) throw new DomainError('not_found');
    const check = await this.takeoverCheck(accountId, provider, subject);
    if (check.refusal === 'account_not_empty') throw new DomainError('account_not_empty', { plugins: check.account.plugins, devices: check.account.devices });
    if (check.refusal) throw new DomainError(check.refusal);
    const { identity: held } = check;
    const identity: ProviderIdentity = {
      provider,
      subject,
      displayName: held.displayName ?? check.account.displayName,
      ...(held.avatarUrl ? { avatarUrl: held.avatarUrl } : {}),
      ...(held.providerLogin ? { providerLogin: held.providerLogin } : {}),
    };
    // The check above is advice; the store decides again as it deletes, so a server that registered or wrote the list
    // since keeps that account.
    const links = await this.store.listLinks(check.account.id);
    const gone = await this.store.deleteEmptyAccountCascade(check.account.id);
    if (!gone) {
      const now = await this.takeoverCheck(accountId, provider, subject);
      throw new DomainError('account_not_empty', { plugins: now.account.plugins, devices: now.account.devices });
    }
    // Here the store decides first, so an account a server holds meanwhile keeps its sign-ins; the auth rows follow.
    await this.#removeAuth(check.account.id, links, gone.sessions);
    await this.#deleted(check.account.id, gone);
    if (this.#authAccounts) await this.#authAccounts.add(accountId, identity);
    else await this.linkProvider(accountId, identity);
    const link = await this.store.findLink(provider, subject);
    if (!link || link.accountId !== accountId) throw new DomainError('link_conflict');
    return link;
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
      };
      await this.store.putSession(rec);
    } else if (Date.parse(p.expiresAt) > Date.parse(rec.expiresAt)) {
      // The auth layer renewed the session (each use does): keep the view's expiry with it, so the session list
      // never drops a session that is still in use. Only the expiry is written: a revocation racing this stays.
      await this.store.setSessionExpiry(rec.id, p.expiresAt);
      rec = { ...rec, expiresAt: p.expiresAt };
    }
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
      .filter((s) => !s.revokedAt && Date.parse(s.expiresAt) > now)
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

  /** One of the account's sessions that is not revoked; a foreign, unknown or revoked id is not_found. */
  async getSession(accountId: string, sessionId: string): Promise<SessionRecord> {
    const s = await this.store.getSession(sessionId);
    if (!s || s.accountId !== accountId || s.revokedAt) throw new DomainError('not_found');
    return s;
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
    const deviceId = await this.#endUnboundSession(accountId, sessionId);
    return { revoked: sessionId, ...(deviceId ? { deviceId } : {}) };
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
      else await this.#endUnboundSession(accountId, s.id);
      out.push(s.id);
    }
    return { revoked: out };
  }

  /**
   * Revokes a session read without a device. Its server may have registered since: then that device, returned, is
   * revoked too.
   */
  async #endUnboundSession(accountId: string, sessionId: string): Promise<string | undefined> {
    await this.#revokeSession(sessionId);
    const deviceId = (await this.store.getSession(sessionId))?.deviceId;
    if (deviceId) await this.revokeDevice(accountId, deviceId);
    else await this.#emit('session.revoked', accountId, { sessionId });
    return deviceId;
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
    // The session may have been revoked since it was read above: its device is not left signed in.
    if ((await this.store.getSession(p.sessionId))?.revokedAt) {
      await this.revokeDevice(p.accountId, device.id);
      throw new DomainError('device_revoked');
    }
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

  /**
   * A device signing itself out: it removes itself from the account. A device's credential cannot remove another
   * device; that needs a browser session.
   */
  async signOutDevice(p: Principal, deviceId: string): Promise<Device> {
    const d = await this.#ownDevice(p.accountId, deviceId);
    if (p.kind !== 'device' || d.sessionId !== p.sessionId) throw new DomainError('browser_session_required');
    return this.revokeDevice(p.accountId, deviceId);
  }

  /**
   * Device heartbeat: only the device's own session may call it. It is the revocation check and writes nothing: a
   * server's presence is Tailscale's to tell, so no last-seen time is kept (lastContactAt stays its registration's).
   */
  async heartbeat(p: Principal, deviceId: string): Promise<Device> {
    const d = await this.#ownDevice(p.accountId, deviceId);
    if (d.revokedAt) throw new DomainError('device_revoked');
    if (p.kind !== 'device' || d.sessionId !== p.sessionId) throw new DomainError('forbidden', { reason: 'not_this_device' });
    return d;
  }

  // ---------------------------------------------------------------- plugin list

  /** The account's plugin list; revision 0 and no entries before the first write. */
  async getPluginList(accountId: string): Promise<PluginList> {
    const l = await this.store.getPluginList(accountId);
    return l ? { revision: l.revision, plugins: l.plugins } : { revision: 0, plugins: [] };
  }

  /**
   * Replaces the whole list when `ifMatch` (the If-Match header, `"<revision>"`) names the stored revision. Only
   * the server's credential writes. `written: false` (412) carries the stored list, so the writer can merge and retry.
   */
  async putPluginList(p: Principal, ifMatch: string | null | undefined, body: unknown): Promise<{ written: boolean; list: PluginList }> {
    if (p.kind !== 'device') throw new DomainError('device_session_required');
    if (ifMatch === null || ifMatch === undefined) throw new DomainError('precondition_required');
    if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'plugins'))
      throw new DomainError('invalid_request', { reason: 'body' });
    const entries = (body as { plugins?: unknown }).plugins;
    if (!Array.isArray(entries)) throw new DomainError('invalid_request', { reason: 'plugins' });
    if (entries.length > PLUGIN_LIST_MAX_ENTRIES) throw new DomainError('payload_too_large', { limit: 'entries', max: PLUGIN_LIST_MAX_ENTRIES });
    const refusal = checkPluginEntries(entries);
    if (refusal) throw new DomainError('plugin_rejected', { entry: refusal.entry, name: refusal.name, check: refusal.check });
    const expected = Number(/^"(0|[1-9][0-9]*)"$/.exec(ifMatch.trim())?.[1] ?? Number.NaN);
    if (Number.isSafeInteger(expected)) {
      const plugins = entries.map((e) => PluginEntry.parse(e));
      const list = { accountId: p.accountId, revision: expected + 1, plugins, updatedAt: this.#now() };
      if (await this.store.putPluginListIfRevision(list, expected)) return { written: true, list: { revision: list.revision, plugins } };
    }
    return { written: false, list: await this.getPluginList(p.accountId) };
  }
}
