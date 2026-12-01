// Kysely implementation of the domain's AccountStore. One implementation for Postgres (pg or PGlite)
// and node:sqlite: only portable SQL (INSERT ... ON CONFLICT, UPDATE ... RETURNING, transactions).
import { sql, type Kysely } from 'kysely';
import type { DeviceCapabilityReport, Provider } from '@cordis-accounts/contracts';
import type {
  AccountRecord,
  FullStore,
  CascadeResult,
  DeviceRecord,
  DomainEvent,
  DomainEventType,
  LinkRecord,
  KeySlotRecord,
  PutKeySlotResult,
  PutSnapshotResult,
  SessionRecord,
  SigningKeyRecord,
  SnapshotRecord,
  WebhookDeliveryRecord,
  WebhookDeliveryState,
} from '@cordis-accounts/domain';
import type { Database, DeviceTable, LinkTable, ServiceDeliveryTable, ServiceKeySlotTable, SessionTable, SigningKeyTable, SnapshotTable } from './schema.ts';

/** Drops null/undefined optional fields so rows compare equal to the in-memory reference store. */
function opt<K extends string, V>(key: K, v: V | null | undefined): { [P in K]?: V } {
  return (v === null || v === undefined ? {} : { [key]: v }) as { [P in K]?: V };
}

const toLink = (r: LinkTable): LinkRecord => ({
  id: r.id,
  accountId: r.account_id,
  provider: r.provider as Provider,
  subject: r.subject,
  ...opt('providerLogin', r.provider_login),
  ...opt('emailAtLink', r.email_at_link),
  linkedAt: r.linked_at,
  lastSeenAt: r.last_seen_at,
});

const toDevice = (r: DeviceTable): DeviceRecord => ({
  id: r.id,
  accountId: r.account_id,
  alias: r.alias,
  sessionId: r.session_id,
  report: JSON.parse(r.report) as DeviceCapabilityReport,
  registeredAt: r.registered_at,
  lastContactAt: r.last_contact_at,
  ...opt('lastSnapshotApplied', r.last_snapshot_applied),
  ...opt('revokedAt', r.revoked_at),
});

const fromDevice = (d: DeviceRecord): DeviceTable => ({
  id: d.id,
  account_id: d.accountId,
  alias: d.alias,
  session_id: d.sessionId,
  report: JSON.stringify(d.report),
  registered_at: d.registeredAt,
  last_contact_at: d.lastContactAt,
  last_snapshot_applied: d.lastSnapshotApplied ?? null,
  revoked_at: d.revokedAt ?? null,
});

const toSession = (r: SessionTable): SessionRecord => ({
  id: r.id,
  accountId: r.account_id,
  kind: r.kind as SessionRecord['kind'],
  ...opt('deviceId', r.device_id),
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  ...opt('userAgent', r.user_agent),
  version: Number(r.version),
  ...opt('revokedAt', r.revoked_at),
});

const fromSession = (s: SessionRecord): SessionTable => ({
  id: s.id,
  account_id: s.accountId,
  kind: s.kind,
  device_id: s.deviceId ?? null,
  created_at: s.createdAt,
  expires_at: s.expiresAt,
  user_agent: s.userAgent ?? null,
  version: s.version ?? 1,
  revoked_at: s.revokedAt ?? null,
});

const toSnapshot = (r: SnapshotTable): SnapshotRecord => ({
  id: r.id,
  accountId: r.account_id,
  parentId: r.parent_id,
  manifest: JSON.parse(r.manifest) as SnapshotRecord['manifest'],
  createdByDeviceId: r.created_by_device_id,
  createdAt: r.created_at,
  bytes: Number(r.bytes),
  blobKey: r.blob_key,
});

const toKeySlot = (r: ServiceKeySlotTable): KeySlotRecord => ({
  accountId: r.account_id, service: r.service, keyName: r.key_name, keyMaterial: r.key_material,
  serialNumber: Number(r.serial_number), updatedAt: r.updated_at,
});

const toDelivery = (r: ServiceDeliveryTable): WebhookDeliveryRecord => ({
  id: r.id, service: r.service, url: r.url, event: r.event as 'account.deleted', eventId: r.event_id,
  accountId: r.account_id, createdAt: r.created_at, state: r.state as WebhookDeliveryState,
  attempts: JSON.parse(r.attempts) as WebhookDeliveryRecord['attempts'], nextAttemptAt: r.next_attempt_at,
});

const toSigningKey = (r: SigningKeyTable): SigningKeyRecord => ({
  kid: r.kid, publicJwk: JSON.parse(r.public_jwk) as SigningKeyRecord['publicJwk'],
  privateJwk: JSON.parse(r.private_jwk) as SigningKeyRecord['privateJwk'], createdAt: r.created_at,
});

export class KyselyAccountStore implements FullStore {
  readonly db: Kysely<Database>;
  constructor(db: Kysely<Database>) {
    this.db = db;
  }

  // ---------------------------------------------------------------- accounts
  async createAccount(a: AccountRecord): Promise<void> {
    await this.db
      .insertInto('ca_account')
      .values({ id: a.id, created_at: a.createdAt, display_name: a.displayName, avatar_url: a.avatarUrl ?? null })
      .execute();
  }

  async getAccount(id: string): Promise<AccountRecord | null> {
    const r = await this.db.selectFrom('ca_account').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? { id: r.id, createdAt: r.created_at, displayName: r.display_name, ...opt('avatarUrl', r.avatar_url) } : null;
  }

  async deleteAccountCascade(id: string): Promise<CascadeResult> {
    return this.db.transaction().execute(async (trx) => {
      // Match putKeySlot's lock order so deletion cannot leave a concurrently created orphan slot.
      await trx.updateTable('ca_account').set({ display_name: sql`display_name` }).where('id', '=', id).execute();
      const links = await trx.deleteFrom('ca_link').where('account_id', '=', id).returning('id').execute();
      const devices = await trx.deleteFrom('ca_device').where('account_id', '=', id).returning('id').execute();
      const sessions = await trx.deleteFrom('ca_session').where('account_id', '=', id).returning('id').execute();
      const snaps = await trx.deleteFrom('ca_snapshot').where('account_id', '=', id).returning('blob_key').execute();
      const keySlots = await trx.deleteFrom('ca_service_key_slot').where('account_id', '=', id).returning('key_name').execute();
      await trx.deleteFrom('ca_head').where('account_id', '=', id).execute();
      await trx.deleteFrom('ca_account').where('id', '=', id).execute();
      return {
        links: links.length,
        devices: devices.length,
        sessions: sessions.map((s) => s.id),
        snapshots: snaps.length,
        blobKeys: snaps.map((s) => s.blob_key),
        keySlots: keySlots.length,
      };
    });
  }

  // ---------------------------------------------------------------- links
  async insertLink(l: LinkRecord): Promise<boolean> {
    const rows = await this.db
      .insertInto('ca_link')
      .values({
        id: l.id,
        account_id: l.accountId,
        provider: l.provider,
        subject: l.subject,
        provider_login: l.providerLogin ?? null,
        email_at_link: l.emailAtLink ?? null,
        linked_at: l.linkedAt,
        last_seen_at: l.lastSeenAt,
      })
      .onConflict((oc) => oc.columns(['provider', 'subject']).doNothing())
      .returning('id')
      .execute();
    return rows.length === 1;
  }

  async findLink(provider: Provider, subject: string): Promise<LinkRecord | null> {
    const r = await this.db.selectFrom('ca_link').selectAll().where('provider', '=', provider).where('subject', '=', subject).executeTakeFirst();
    return r ? toLink(r) : null;
  }

  async listLinks(accountId: string): Promise<LinkRecord[]> {
    return (await this.db.selectFrom('ca_link').selectAll().where('account_id', '=', accountId).orderBy('linked_at').orderBy('id').execute()).map(toLink);
  }

  async updateLink(l: LinkRecord): Promise<void> {
    await this.db
      .updateTable('ca_link')
      .set({ provider_login: l.providerLogin ?? null, email_at_link: l.emailAtLink ?? null, last_seen_at: l.lastSeenAt })
      .where('id', '=', l.id)
      .execute();
  }

  async deleteLink(id: string): Promise<void> {
    await this.db.deleteFrom('ca_link').where('id', '=', id).execute();
  }

  // ---------------------------------------------------------------- devices
  async putDevice(d: DeviceRecord): Promise<void> {
    const row = fromDevice(d);
    const { id: _id, ...rest } = row;
    await this.db.insertInto('ca_device').values(row).onConflict((oc) => oc.column('id').doUpdateSet(rest)).execute();
  }

  async getDevice(id: string): Promise<DeviceRecord | null> {
    const r = await this.db.selectFrom('ca_device').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toDevice(r) : null;
  }

  async findDeviceBySession(sessionId: string): Promise<DeviceRecord | null> {
    const r = await this.db.selectFrom('ca_device').selectAll().where('session_id', '=', sessionId).executeTakeFirst();
    return r ? toDevice(r) : null;
  }

  async listDevices(accountId: string): Promise<DeviceRecord[]> {
    return (await this.db.selectFrom('ca_device').selectAll().where('account_id', '=', accountId).orderBy('registered_at').orderBy('id').execute()).map(toDevice);
  }

  // ---------------------------------------------------------------- sessions view
  async putSession(s: SessionRecord): Promise<void> {
    const row = fromSession(s);
    const { id: _id, ...rest } = row;
    await this.db.insertInto('ca_session').values(row).onConflict((oc) => oc.column('id').doUpdateSet(rest)).execute();
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    const r = await this.db.selectFrom('ca_session').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toSession(r) : null;
  }

  async listSessions(accountId: string): Promise<SessionRecord[]> {
    return (await this.db.selectFrom('ca_session').selectAll().where('account_id', '=', accountId).orderBy('created_at').orderBy('id').execute()).map(toSession);
  }

  // ---------------------------------------------------------------- snapshots
  /**
   * Atomic conditional head move. The head row is the lock: `UPDATE ... WHERE snapshot_id = expected`
   * (row lock on Postgres; the single serialized connection on SQLite/PGlite) or, for the first
   * snapshot, `INSERT ... ON CONFLICT DO NOTHING`. Exactly one concurrent writer sees a returned row.
   */
  async putSnapshotIfHead(s: SnapshotRecord, expectedHead: string | null): Promise<PutSnapshotResult> {
    return this.db.transaction().execute(async (trx) => {
      const moved =
        expectedHead === null
          ? await trx
              .insertInto('ca_head')
              .values({ account_id: s.accountId, snapshot_id: s.id })
              .onConflict((oc) => oc.column('account_id').doNothing())
              .returning('account_id')
              .execute()
          : await trx
              .updateTable('ca_head')
              .set({ snapshot_id: s.id })
              .where('account_id', '=', s.accountId)
              .where('snapshot_id', '=', expectedHead)
              .returning('account_id')
              .execute();
      if (moved.length !== 1) {
        const head = await trx.selectFrom('ca_head').select('snapshot_id').where('account_id', '=', s.accountId).executeTakeFirst();
        return { ok: false as const, head: head?.snapshot_id ?? null };
      }
      await trx
        .insertInto('ca_snapshot')
        .values({
          id: s.id,
          account_id: s.accountId,
          parent_id: s.parentId,
          manifest: JSON.stringify(s.manifest),
          created_by_device_id: s.createdByDeviceId,
          created_at: s.createdAt,
          bytes: s.bytes,
          blob_key: s.blobKey,
        })
        .execute(); // a duplicate id throws and rolls the head move back
      return { ok: true as const };
    });
  }

  async getSnapshot(id: string): Promise<SnapshotRecord | null> {
    const r = await this.db.selectFrom('ca_snapshot').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toSnapshot(r) : null;
  }

  async listSnapshots(accountId: string): Promise<SnapshotRecord[]> {
    return (await this.db.selectFrom('ca_snapshot').selectAll().where('account_id', '=', accountId).orderBy('created_at').orderBy('id').execute()).map(toSnapshot);
  }

  async getHead(accountId: string): Promise<string | null> {
    const r = await this.db.selectFrom('ca_head').select('snapshot_id').where('account_id', '=', accountId).executeTakeFirst();
    return r?.snapshot_id ?? null;
  }

  async deleteSnapshots(accountId: string): Promise<string[]> {
    return this.db.transaction().execute(async (trx) => {
      const rows = await trx.deleteFrom('ca_snapshot').where('account_id', '=', accountId).returning('blob_key').execute();
      await trx.deleteFrom('ca_head').where('account_id', '=', accountId).execute();
      return rows.map((r) => r.blob_key);
    });
  }

  // ---------------------------------------------------------------- events
  async appendEvent(e: DomainEvent): Promise<void> {
    await this.db.insertInto('ca_event').values({ id: e.id, type: e.type, account_id: e.accountId, at: e.at, data: JSON.stringify(e.data) }).execute();
  }

  async listEvents(filter: { accountId?: string; type?: DomainEventType } = {}): Promise<DomainEvent[]> {
    let q = this.db.selectFrom('ca_event').selectAll();
    if (filter.accountId !== undefined) q = q.where('account_id', '=', filter.accountId);
    if (filter.type !== undefined) q = q.where('type', '=', filter.type);
    const rows = await q.orderBy('seq').execute();
    return rows.map((r) => ({ id: r.id, type: r.type as DomainEventType, accountId: r.account_id, at: r.at, data: JSON.parse(r.data) as DomainEvent['data'] }));
  }

  // ---------------------------------------------------------------- durable service features
  async putKeySlot(slot: Omit<KeySlotRecord, 'serialNumber'>, max: number): Promise<PutKeySlotResult> {
    return this.db.transaction().execute(async (trx) => {
      // This harmless account update takes a row lock on Postgres and the writer lock on SQLite.
      // It serializes the count + write for all slots of this account, including distinct names.
      const account = await trx.updateTable('ca_account').set({ display_name: sql`display_name` })
        .where('id', '=', slot.accountId).returning('id').executeTakeFirst();
      if (!account) throw new Error('key slot account does not exist');
      const others = await trx.selectFrom('ca_service_key_slot').select(({ fn }) => fn.countAll<number>().as('count'))
        .where('account_id', '=', slot.accountId).where('service', '=', slot.service).where('key_name', '!=', slot.keyName).executeTakeFirstOrThrow();
      if (Number(others.count) >= max) return { ok: false as const, reason: 'full' as const };
      const row = await trx.insertInto('ca_service_key_slot').values({
        account_id: slot.accountId, service: slot.service, key_name: slot.keyName,
        key_material: slot.keyMaterial, serial_number: 1, updated_at: slot.updatedAt,
      }).onConflict((oc) => oc.columns(['account_id', 'service', 'key_name']).doUpdateSet({
        key_material: slot.keyMaterial, serial_number: sql`ca_service_key_slot.serial_number + 1`, updated_at: slot.updatedAt,
      })).returningAll().executeTakeFirstOrThrow();
      return { ok: true as const, slot: toKeySlot(row) };
    });
  }

  async getKeySlot(accountId: string, service: string, keyName: string): Promise<KeySlotRecord | null> {
    const row = await this.db.selectFrom('ca_service_key_slot').selectAll().where('account_id', '=', accountId)
      .where('service', '=', service).where('key_name', '=', keyName).executeTakeFirst();
    return row ? toKeySlot(row) : null;
  }

  async listKeySlots(accountId: string, service?: string): Promise<KeySlotRecord[]> {
    let query = this.db.selectFrom('ca_service_key_slot').selectAll().where('account_id', '=', accountId);
    if (service !== undefined) query = query.where('service', '=', service);
    return (await query.orderBy('service').orderBy('key_name').execute()).map(toKeySlot);
  }

  async deleteKeySlot(accountId: string, service: string, keyName: string): Promise<boolean> {
    const rows = await this.db.deleteFrom('ca_service_key_slot').where('account_id', '=', accountId)
      .where('service', '=', service).where('key_name', '=', keyName).returning('key_name').execute();
    return rows.length === 1;
  }

  async putDelivery(d: WebhookDeliveryRecord): Promise<void> {
    const row: ServiceDeliveryTable = {
      id: d.id, service: d.service, url: d.url, event: d.event, event_id: d.eventId, account_id: d.accountId,
      created_at: d.createdAt, state: d.state, attempts: JSON.stringify(d.attempts), next_attempt_at: d.nextAttemptAt,
    };
    const { id: _id, ...rest } = row;
    await this.db.insertInto('ca_service_delivery').values(row).onConflict((oc) => oc.column('id').doUpdateSet(rest)).execute();
  }

  async getDelivery(id: string): Promise<WebhookDeliveryRecord | null> {
    const row = await this.db.selectFrom('ca_service_delivery').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toDelivery(row) : null;
  }

  async listDeliveries(filter: { service?: string; accountId?: string; state?: WebhookDeliveryState; dueBy?: string } = {}): Promise<WebhookDeliveryRecord[]> {
    let query = this.db.selectFrom('ca_service_delivery').selectAll();
    if (filter.service !== undefined) query = query.where('service', '=', filter.service);
    if (filter.accountId !== undefined) query = query.where('account_id', '=', filter.accountId);
    if (filter.state !== undefined) query = query.where('state', '=', filter.state);
    if (filter.dueBy !== undefined) query = query.where('state', '=', 'pending').where('next_attempt_at', '<=', filter.dueBy);
    return (await query.orderBy('created_at').orderBy('id').execute()).map(toDelivery);
  }

  async getActiveSigningKey(): Promise<SigningKeyRecord | null> {
    const row = await this.db.selectFrom('ca_signing_key').innerJoin('ca_signing_key_head', 'ca_signing_key_head.kid', 'ca_signing_key.kid')
      .selectAll('ca_signing_key').where('ca_signing_key_head.id', '=', 'service').executeTakeFirst();
    return row ? toSigningKey(row) : null;
  }

  async getSigningKey(kid: string): Promise<SigningKeyRecord | null> {
    const row = await this.db.selectFrom('ca_signing_key').selectAll().where('kid', '=', kid).executeTakeFirst();
    return row ? toSigningKey(row) : null;
  }

  async listSigningKeys(): Promise<SigningKeyRecord[]> {
    return (await this.db.selectFrom('ca_signing_key').selectAll().orderBy('created_at').orderBy('kid').execute()).map(toSigningKey);
  }

  async rotateSigningKey(next: SigningKeyRecord, expectedKid: string | null): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const moved = expectedKid === null
        ? await trx.insertInto('ca_signing_key_head').values({ id: 'service', kid: next.kid })
          .onConflict((oc) => oc.column('id').doNothing()).returning('id').execute()
        : await trx.updateTable('ca_signing_key_head').set({ kid: next.kid }).where('id', '=', 'service')
          .where('kid', '=', expectedKid).returning('id').execute();
      if (moved.length !== 1) return false;
      await trx.insertInto('ca_signing_key').values({
        kid: next.kid, public_jwk: JSON.stringify(next.publicJwk), private_jwk: JSON.stringify(next.privateJwk), created_at: next.createdAt,
      }).execute();
      return true;
    });
  }
}
