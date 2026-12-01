// AccountStore over D1 through Kysely (the D1Dialect). Atomic steps (conditional head move,
// account cascade) run as one D1 batch, since D1 has no interactive transactions.
import type { D1Database } from '@cloudflare/workers-types';
import { Kysely, sql } from 'kysely';
import type { Provider } from '@cordis-accounts/contracts';
import type {
  AccountRecord,
  FullStore,
  CascadeResult,
  DeviceRecord,
  DomainEvent,
  DomainEventType,
  LinkRecord,
  PutSnapshotResult,
  SessionRecord,
  SnapshotRecord,
  KeySlotRecord,
  PutKeySlotResult,
  WebhookDeliveryRecord,
  WebhookDeliveryState,
  SigningKeyRecord,
} from '@cordis-accounts/domain';
import { D1Dialect, runBatch } from './d1-dialect.ts';

interface DomainTables {
  ca_accounts: { id: string; data: string };
  ca_links: { id: string; account_id: string; provider: string; subject: string; data: string };
  ca_devices: { id: string; account_id: string; session_id: string; data: string };
  ca_sessions: { id: string; account_id: string; data: string };
  ca_snapshots: { seq: number | null; id: string; account_id: string; created_at: string; blob_key: string; data: string };
  ca_heads: { account_id: string; head: string };
  ca_events: { seq: number | null; id: string; account_id: string; type: string; data: string };
  ca_key_slots: { account_id: string; service: string; key_name: string; key_material: string; serial_number: number; updated_at: string };
  ca_webhook_deliveries: { id: string; service: string; account_id: string; state: WebhookDeliveryState; created_at: string; next_attempt_at: string | null; data: string };
  ca_signing_keys: { kid: string; created_at: string; data: string };
  ca_active_signing_key: { singleton: number; kid: string };
}

const parse = <T>(row: { data: string } | undefined): T | null => (row ? (JSON.parse(row.data) as T) : null);
const parseAll = <T>(rows: Array<{ data: string }>): T[] => rows.map((r) => JSON.parse(r.data) as T);

function isUniqueViolation(e: unknown): boolean {
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(String((e as Error)?.message ?? e));
}

export class D1AccountStore implements FullStore {
  readonly db: Kysely<DomainTables>;
  readonly #d1: D1Database;

  constructor(d1: D1Database) {
    this.#d1 = d1;
    this.db = new Kysely<DomainTables>({ dialect: new D1Dialect({ database: d1 }) });
  }

  // ---- accounts
  async createAccount(account: AccountRecord): Promise<void> {
    await this.db.insertInto('ca_accounts').values({ id: account.id, data: JSON.stringify(account) }).execute();
  }
  async getAccount(id: string): Promise<AccountRecord | null> {
    return parse(await this.db.selectFrom('ca_accounts').select('data').where('id', '=', id).executeTakeFirst());
  }
  async deleteAccountCascade(id: string): Promise<CascadeResult> {
    const db = this.db;
    const [links, devices, sessions, snapshots, keySlots] = await runBatch(this.#d1, [
      db.deleteFrom('ca_links').where('account_id', '=', id).returning('id').compile(),
      db.deleteFrom('ca_devices').where('account_id', '=', id).returning('id').compile(),
      db.deleteFrom('ca_sessions').where('account_id', '=', id).returning('id').compile(),
      db.deleteFrom('ca_snapshots').where('account_id', '=', id).returning(['blob_key', 'seq']).compile(),
      db.deleteFrom('ca_key_slots').where('account_id', '=', id).returning('key_name').compile(),
      db.deleteFrom('ca_heads').where('account_id', '=', id).compile(),
      db.deleteFrom('ca_accounts').where('id', '=', id).compile(),
    ]);
    const snaps = (snapshots.rows as Array<{ blob_key: string; seq: number }>).sort((a, b) => a.seq - b.seq);
    return {
      links: links.rows.length,
      devices: devices.rows.length,
      sessions: (sessions.rows as Array<{ id: string }>).map((r) => r.id),
      snapshots: snaps.length,
      blobKeys: snaps.map((r) => r.blob_key),
      keySlots: keySlots.rows.length,
    };
  }

  // ---- provider links
  async insertLink(link: LinkRecord): Promise<boolean> {
    try {
      const r = await this.db
        .insertInto('ca_links')
        .values({ id: link.id, account_id: link.accountId, provider: link.provider, subject: link.subject, data: JSON.stringify(link) })
        .onConflict((oc) => oc.columns(['provider', 'subject']).doNothing())
        .executeTakeFirst();
      return Number(r.numInsertedOrUpdatedRows ?? 0n) === 1;
    } catch (e) {
      if (isUniqueViolation(e)) return false;
      throw e;
    }
  }
  async findLink(provider: Provider, subject: string): Promise<LinkRecord | null> {
    return parse(
      await this.db.selectFrom('ca_links').select('data').where('provider', '=', provider).where('subject', '=', subject).executeTakeFirst(),
    );
  }
  async listLinks(accountId: string): Promise<LinkRecord[]> {
    return parseAll(await this.db.selectFrom('ca_links').select('data').where('account_id', '=', accountId).orderBy(sql`rowid`).execute());
  }
  async updateLink(link: LinkRecord): Promise<void> {
    // provider/subject/account are immutable for a link id; only the record body changes.
    await this.db.updateTable('ca_links').set({ data: JSON.stringify(link) }).where('id', '=', link.id).execute();
  }
  async deleteLink(id: string): Promise<void> {
    await this.db.deleteFrom('ca_links').where('id', '=', id).execute();
  }

  // ---- devices
  async putDevice(device: DeviceRecord): Promise<void> {
    await this.db
      .insertInto('ca_devices')
      .values({ id: device.id, account_id: device.accountId, session_id: device.sessionId, data: JSON.stringify(device) })
      .onConflict((oc) =>
        oc.column('id').doUpdateSet({ account_id: device.accountId, session_id: device.sessionId, data: JSON.stringify(device) }),
      )
      .execute();
  }
  async getDevice(id: string): Promise<DeviceRecord | null> {
    return parse(await this.db.selectFrom('ca_devices').select('data').where('id', '=', id).executeTakeFirst());
  }
  async findDeviceBySession(sessionId: string): Promise<DeviceRecord | null> {
    return parse(await this.db.selectFrom('ca_devices').select('data').where('session_id', '=', sessionId).executeTakeFirst());
  }
  async listDevices(accountId: string): Promise<DeviceRecord[]> {
    return parseAll(await this.db.selectFrom('ca_devices').select('data').where('account_id', '=', accountId).orderBy(sql`rowid`).execute());
  }

  // ---- sessions view
  async putSession(session: SessionRecord): Promise<void> {
    await this.db
      .insertInto('ca_sessions')
      .values({ id: session.id, account_id: session.accountId, data: JSON.stringify(session) })
      .onConflict((oc) => oc.column('id').doUpdateSet({ account_id: session.accountId, data: JSON.stringify(session) }))
      .execute();
  }
  async getSession(id: string): Promise<SessionRecord | null> {
    return parse(await this.db.selectFrom('ca_sessions').select('data').where('id', '=', id).executeTakeFirst());
  }
  async listSessions(accountId: string): Promise<SessionRecord[]> {
    return parseAll(await this.db.selectFrom('ca_sessions').select('data').where('account_id', '=', accountId).orderBy(sql`rowid`).execute());
  }

  // ---- snapshots + head
  async putSnapshotIfHead(snapshot: SnapshotRecord, expectedHead: string | null): Promise<PutSnapshotResult> {
    const a = snapshot.accountId;
    // One batch = one implicit D1 transaction, and D1 serializes all statements per database, so the
    // head check, the insert and the head move cannot interleave with another put.
    const [ins] = await runBatch(this.#d1, [
      sql`INSERT INTO ca_snapshots (id, account_id, created_at, blob_key, data)
          SELECT ${snapshot.id}, ${a}, ${snapshot.createdAt}, ${snapshot.blobKey}, ${JSON.stringify(snapshot)}
          WHERE (SELECT head FROM ca_heads WHERE account_id = ${a}) IS ${expectedHead}
            AND EXISTS (SELECT 1 FROM ca_accounts WHERE id = ${a})`.compile(this.db),
      sql`INSERT INTO ca_heads (account_id, head)
          SELECT ${a}, ${snapshot.id} WHERE EXISTS (SELECT 1 FROM ca_snapshots WHERE id = ${snapshot.id} AND account_id = ${a})
          ON CONFLICT (account_id) DO UPDATE SET head = excluded.head`.compile(this.db),
    ]);
    if (ins.changes === 1) return { ok: true };
    return { ok: false, head: await this.getHead(a) };
  }
  async getSnapshot(id: string): Promise<SnapshotRecord | null> {
    return parse(await this.db.selectFrom('ca_snapshots').select('data').where('id', '=', id).executeTakeFirst());
  }
  async listSnapshots(accountId: string): Promise<SnapshotRecord[]> {
    return parseAll(
      await this.db.selectFrom('ca_snapshots').select('data').where('account_id', '=', accountId).orderBy('created_at').orderBy('seq').execute(),
    );
  }
  async getHead(accountId: string): Promise<string | null> {
    const r = await this.db.selectFrom('ca_heads').select('head').where('account_id', '=', accountId).executeTakeFirst();
    return r?.head ?? null;
  }
  async deleteSnapshots(accountId: string): Promise<string[]> {
    const [snaps] = await runBatch(this.#d1, [
      this.db.deleteFrom('ca_snapshots').where('account_id', '=', accountId).returning(['blob_key', 'seq']).compile(),
      this.db.deleteFrom('ca_heads').where('account_id', '=', accountId).compile(),
    ]);
    return (snaps.rows as Array<{ blob_key: string; seq: number }>).sort((x, y) => x.seq - y.seq).map((r) => r.blob_key);
  }

  // ---- event log
  async appendEvent(event: DomainEvent): Promise<void> {
    await this.db.insertInto('ca_events').values({ id: event.id, account_id: event.accountId, type: event.type, data: JSON.stringify(event) }).execute();
  }
  async listEvents(filter: { accountId?: string; type?: DomainEventType } = {}): Promise<DomainEvent[]> {
    let q = this.db.selectFrom('ca_events').select('data');
    if (filter.accountId !== undefined) q = q.where('account_id', '=', filter.accountId);
    if (filter.type !== undefined) q = q.where('type', '=', filter.type);
    return parseAll(await q.orderBy('seq').execute());
  }

  // ---- brave/accounts-style service features. A single conditional statement enforces the slot
  // count and increments the serial number, including concurrent requests through different Workers.
  async putKeySlot(slot: Omit<KeySlotRecord, 'serialNumber'>, max: number): Promise<PutKeySlotResult> {
    const r = await sql<{ account_id: string; service: string; key_name: string; key_material: string; serial_number: number; updated_at: string }>`
      INSERT INTO ca_key_slots (account_id, service, key_name, key_material, serial_number, updated_at)
      SELECT ${slot.accountId}, ${slot.service}, ${slot.keyName}, ${slot.keyMaterial}, 1, ${slot.updatedAt}
      WHERE (EXISTS (SELECT 1 FROM ca_key_slots WHERE account_id=${slot.accountId} AND service=${slot.service} AND key_name=${slot.keyName})
         OR (SELECT COUNT(*) FROM ca_key_slots WHERE account_id=${slot.accountId} AND service=${slot.service}) < ${max})
        AND EXISTS (SELECT 1 FROM ca_accounts WHERE id=${slot.accountId})
      ON CONFLICT (account_id, service, key_name) DO UPDATE SET
        key_material=excluded.key_material, serial_number=ca_key_slots.serial_number+1, updated_at=excluded.updated_at
      RETURNING *`.execute(this.db);
    return r.rows[0] ? { ok: true, slot: keySlot(r.rows[0]) } : { ok: false, reason: 'full' };
  }
  async getKeySlot(accountId: string, service: string, keyName: string): Promise<KeySlotRecord | null> {
    const row = await this.db.selectFrom('ca_key_slots').selectAll().where('account_id', '=', accountId).where('service', '=', service).where('key_name', '=', keyName).executeTakeFirst();
    return row ? keySlot(row) : null;
  }
  async listKeySlots(accountId: string, service?: string): Promise<KeySlotRecord[]> {
    let q = this.db.selectFrom('ca_key_slots').selectAll().where('account_id', '=', accountId);
    if (service !== undefined) q = q.where('service', '=', service);
    return (await q.orderBy('service').orderBy('key_name').execute()).map(keySlot);
  }
  async deleteKeySlot(accountId: string, service: string, keyName: string): Promise<boolean> {
    const r = await this.db.deleteFrom('ca_key_slots').where('account_id', '=', accountId).where('service', '=', service).where('key_name', '=', keyName).executeTakeFirst();
    return Number(r.numDeletedRows) > 0;
  }
  async putDelivery(delivery: WebhookDeliveryRecord): Promise<void> {
    const row = { id: delivery.id, service: delivery.service, account_id: delivery.accountId, state: delivery.state, created_at: delivery.createdAt, next_attempt_at: delivery.nextAttemptAt, data: JSON.stringify(delivery) };
    await this.db.insertInto('ca_webhook_deliveries').values(row).onConflict((oc) => oc.column('id').doUpdateSet(row)).execute();
  }
  async getDelivery(id: string): Promise<WebhookDeliveryRecord | null> {
    return parse(await this.db.selectFrom('ca_webhook_deliveries').select('data').where('id', '=', id).executeTakeFirst());
  }
  async listDeliveries(filter: { service?: string; accountId?: string; state?: WebhookDeliveryState; dueBy?: string } = {}): Promise<WebhookDeliveryRecord[]> {
    let q = this.db.selectFrom('ca_webhook_deliveries').select('data');
    if (filter.service !== undefined) q = q.where('service', '=', filter.service);
    if (filter.accountId !== undefined) q = q.where('account_id', '=', filter.accountId);
    if (filter.state !== undefined) q = q.where('state', '=', filter.state);
    if (filter.dueBy !== undefined) q = q.where('state', '=', 'pending').where('next_attempt_at', '<=', filter.dueBy);
    return parseAll(await q.orderBy('created_at').orderBy('id').execute());
  }

  // ---- durable signing keys. The immutable key row and active pointer switch share one D1 batch.
  async getActiveSigningKey(): Promise<SigningKeyRecord | null> {
    return parse(await this.db.selectFrom('ca_signing_keys').innerJoin('ca_active_signing_key', 'ca_active_signing_key.kid', 'ca_signing_keys.kid').select('data').where('singleton', '=', 1).executeTakeFirst());
  }
  async getSigningKey(kid: string): Promise<SigningKeyRecord | null> {
    return parse(await this.db.selectFrom('ca_signing_keys').select('data').where('kid', '=', kid).executeTakeFirst());
  }
  async listSigningKeys(): Promise<SigningKeyRecord[]> {
    return parseAll(await this.db.selectFrom('ca_signing_keys').select('data').orderBy('created_at').orderBy('kid').execute());
  }
  async rotateSigningKey(next: SigningKeyRecord, expectedKid: string | null): Promise<boolean> {
    const [insert] = await runBatch(this.#d1, [
      sql`INSERT INTO ca_signing_keys (kid, created_at, data)
        SELECT ${next.kid}, ${next.createdAt}, ${JSON.stringify(next)}
        WHERE (SELECT kid FROM ca_active_signing_key WHERE singleton=1) IS ${expectedKid}`.compile(this.db),
      sql`INSERT INTO ca_active_signing_key (singleton, kid)
        SELECT 1, ${next.kid} WHERE EXISTS (SELECT 1 FROM ca_signing_keys WHERE kid=${next.kid})
        ON CONFLICT (singleton) DO UPDATE SET kid=excluded.kid
        WHERE ca_active_signing_key.kid IS ${expectedKid}`.compile(this.db),
    ]);
    return insert.changes === 1;
  }
}

function keySlot(row: DomainTables['ca_key_slots']): KeySlotRecord {
  return { accountId: row.account_id, service: row.service, keyName: row.key_name, keyMaterial: row.key_material, serialNumber: row.serial_number, updatedAt: row.updated_at };
}
