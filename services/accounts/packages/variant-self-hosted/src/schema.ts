// The `ca_*` tables (our domain) and their migrations, written with Kysely's schema builder so the
// same code runs on Postgres/PGlite and node:sqlite. Better Auth's own tables (user, session,
// account, verification, deviceCode) are created at runtime by Better Auth's migration API.
//
// Column conventions: ids and ISO timestamps are text; JSON documents (manifest, device report,
// event data, webhook payload) are text holding JSON; integers are `integer`.
import { sql, type Generated, type Kysely } from 'kysely';
import type { SqlFamily } from './db.ts';

export interface AccountTable {
  id: string;
  created_at: string;
  display_name: string;
  avatar_url: string | null;
}
export interface LinkTable {
  id: string;
  account_id: string;
  provider: string;
  subject: string;
  provider_login: string | null;
  email_at_link: string | null;
  linked_at: string;
  last_seen_at: string;
}
export interface DeviceTable {
  id: string;
  account_id: string;
  alias: string;
  session_id: string;
  report: string;
  registered_at: string;
  last_contact_at: string;
  last_snapshot_applied: string | null;
  revoked_at: string | null;
}
export interface SessionTable {
  id: string;
  account_id: string;
  kind: string;
  device_id: string | null;
  created_at: string;
  expires_at: string;
  user_agent: string | null;
  version: number;
  revoked_at: string | null;
}
export interface SnapshotTable {
  id: string;
  account_id: string;
  parent_id: string | null;
  manifest: string;
  created_by_device_id: string;
  created_at: string;
  bytes: number;
  blob_key: string;
}
export interface HeadTable {
  account_id: string;
  snapshot_id: string;
}
export interface EventTable {
  seq: Generated<number>;
  id: string;
  type: string;
  account_id: string;
  at: string;
  data: string;
}
export interface BlobTable {
  key: string;
  bytes: Uint8Array;
}
export interface WebhookDeliveryTable {
  id: string;
  event_id: string;
  event_type: string;
  account_id: string;
  service: string;
  url: string;
  payload: string;
  status: string; // pending | delivered | failed
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  next_attempt_at: string;
  created_at: string;
  delivered_at: string | null;
}
export interface RevokedTokenTable {
  token_hash: string;
  session_id: string;
  revoked_at: string;
}
export interface ServiceKeySlotTable {
  account_id: string;
  service: string;
  key_name: string;
  key_material: string;
  serial_number: number;
  updated_at: string;
}
export interface ServiceDeliveryTable {
  id: string;
  service: string;
  url: string;
  event: string;
  event_id: string;
  account_id: string;
  created_at: string;
  state: string;
  attempts: string;
  next_attempt_at: string | null;
}
export interface SigningKeyTable {
  kid: string;
  public_jwk: string;
  private_jwk: string;
  created_at: string;
}
export interface SigningKeyHeadTable {
  id: string;
  kid: string;
}
export interface WaitlistTable {
  email: string;
  created_at: string;
}
export interface MigrationTable {
  version: number;
  applied_at: string;
}

export interface Database {
  ca_account: AccountTable;
  ca_link: LinkTable;
  ca_device: DeviceTable;
  ca_session: SessionTable;
  ca_snapshot: SnapshotTable;
  ca_head: HeadTable;
  ca_event: EventTable;
  ca_blob: BlobTable;
  ca_webhook_delivery: WebhookDeliveryTable;
  ca_revoked_token: RevokedTokenTable;
  ca_service_key_slot: ServiceKeySlotTable;
  ca_service_delivery: ServiceDeliveryTable;
  ca_signing_key: SigningKeyTable;
  ca_signing_key_head: SigningKeyHeadTable;
  ca_waitlist: WaitlistTable;
  ca_migration: MigrationTable;
}

export const CA_TABLES = [
  'ca_account',
  'ca_link',
  'ca_device',
  'ca_session',
  'ca_snapshot',
  'ca_head',
  'ca_event',
  'ca_blob',
  'ca_webhook_delivery',
  'ca_revoked_token',
  'ca_service_key_slot',
  'ca_service_delivery',
  'ca_signing_key',
  'ca_signing_key_head',
  'ca_waitlist',
] as const;

type Migration = (db: Kysely<any>, family: SqlFamily) => Promise<void>;

const MIGRATIONS: Migration[] = [
  // 1: domain tables
  async (db, family) => {
    await db.schema
      .createTable('ca_account')
      .ifNotExists()
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('display_name', 'text', (c) => c.notNull())
      .addColumn('avatar_url', 'text')
      .execute();
    await db.schema
      .createTable('ca_link')
      .ifNotExists()
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('provider', 'text', (c) => c.notNull())
      .addColumn('subject', 'text', (c) => c.notNull())
      .addColumn('provider_login', 'text')
      .addColumn('email_at_link', 'text')
      .addColumn('linked_at', 'text', (c) => c.notNull())
      .addColumn('last_seen_at', 'text', (c) => c.notNull())
      .addUniqueConstraint('ca_link_provider_subject', ['provider', 'subject'])
      .execute();
    await db.schema.createIndex('ca_link_account').ifNotExists().on('ca_link').column('account_id').execute();
    await db.schema
      .createTable('ca_device')
      .ifNotExists()
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('alias', 'text', (c) => c.notNull())
      .addColumn('session_id', 'text', (c) => c.notNull())
      .addColumn('report', 'text', (c) => c.notNull())
      .addColumn('registered_at', 'text', (c) => c.notNull())
      .addColumn('last_contact_at', 'text', (c) => c.notNull())
      .addColumn('last_snapshot_applied', 'text')
      .addColumn('revoked_at', 'text')
      .execute();
    await db.schema.createIndex('ca_device_account').ifNotExists().on('ca_device').column('account_id').execute();
    await db.schema.createIndex('ca_device_session').ifNotExists().on('ca_device').column('session_id').execute();
    await db.schema
      .createTable('ca_session')
      .ifNotExists()
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('device_id', 'text')
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('expires_at', 'text', (c) => c.notNull())
      .addColumn('user_agent', 'text')
      .addColumn('revoked_at', 'text')
      .execute();
    await db.schema.createIndex('ca_session_account').ifNotExists().on('ca_session').column('account_id').execute();
    await db.schema
      .createTable('ca_snapshot')
      .ifNotExists()
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('parent_id', 'text')
      .addColumn('manifest', 'text', (c) => c.notNull())
      .addColumn('created_by_device_id', 'text', (c) => c.notNull())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('bytes', 'integer', (c) => c.notNull())
      .addColumn('blob_key', 'text', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('ca_snapshot_account').ifNotExists().on('ca_snapshot').columns(['account_id', 'created_at']).execute();
    await db.schema
      .createTable('ca_head')
      .ifNotExists()
      .addColumn('account_id', 'text', (c) => c.primaryKey())
      .addColumn('snapshot_id', 'text', (c) => c.notNull())
      .execute();
    let events = db.schema.createTable('ca_event').ifNotExists();
    events =
      family === 'postgres'
        ? events.addColumn('seq', 'serial', (c) => c.primaryKey())
        : events.addColumn('seq', 'integer', (c) => c.primaryKey().autoIncrement());
    await events
      .addColumn('id', 'text', (c) => c.notNull().unique())
      .addColumn('type', 'text', (c) => c.notNull())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('at', 'text', (c) => c.notNull())
      .addColumn('data', 'text', (c) => c.notNull())
      .execute();
    await db.schema
      .createTable('ca_blob')
      .ifNotExists()
      .addColumn('key', 'text', (c) => c.primaryKey())
      .addColumn('bytes', family === 'postgres' ? 'bytea' : 'blob', (c) => c.notNull())
      .execute();
  },
  // 2: Brave-style per-service deletion webhooks (delivery log with retry state)
  async (db) => {
    await db.schema
      .createTable('ca_webhook_delivery')
      .ifNotExists()
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('event_id', 'text', (c) => c.notNull())
      .addColumn('event_type', 'text', (c) => c.notNull())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('service', 'text', (c) => c.notNull())
      .addColumn('url', 'text', (c) => c.notNull())
      .addColumn('payload', 'text', (c) => c.notNull())
      .addColumn('status', 'text', (c) => c.notNull())
      .addColumn('attempts', 'integer', (c) => c.notNull())
      .addColumn('last_status', 'integer')
      .addColumn('last_error', 'text')
      .addColumn('next_attempt_at', 'text', (c) => c.notNull())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('delivered_at', 'text')
      .addUniqueConstraint('ca_webhook_delivery_event_service', ['event_id', 'service'])
      .execute();
    await db.schema.createIndex('ca_webhook_delivery_due').ifNotExists().on('ca_webhook_delivery').columns(['status', 'next_attempt_at']).execute();
  },
  // 3: revoked bearer tokens, so a revoked device hears `device_revoked` instead of a bare 401
  async (db) => {
    await db.schema
      .createTable('ca_revoked_token')
      .ifNotExists()
      .addColumn('token_hash', 'text', (c) => c.primaryKey())
      .addColumn('session_id', 'text', (c) => c.notNull())
      .addColumn('revoked_at', 'text', (c) => c.notNull())
      .execute();
  },
  // 4: durable common-trunk service features. The earlier HMAC webhook table remains historical;
  // new JWT-authenticated deliveries use the same record shape as Workers and the domain.
  async (db) => {
    await db.schema.alterTable('ca_session').addColumn('version', 'integer', (c) => c.notNull().defaultTo(1)).execute();
    await db.schema.createTable('ca_service_key_slot')
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('service', 'text', (c) => c.notNull())
      .addColumn('key_name', 'text', (c) => c.notNull())
      .addColumn('key_material', 'text', (c) => c.notNull())
      .addColumn('serial_number', 'integer', (c) => c.notNull())
      .addColumn('updated_at', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('ca_service_key_slot_pk', ['account_id', 'service', 'key_name'])
      .execute();
    await db.schema.createTable('ca_service_delivery')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('service', 'text', (c) => c.notNull())
      .addColumn('url', 'text', (c) => c.notNull())
      .addColumn('event', 'text', (c) => c.notNull())
      .addColumn('event_id', 'text', (c) => c.notNull())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('state', 'text', (c) => c.notNull())
      .addColumn('attempts', 'text', (c) => c.notNull())
      .addColumn('next_attempt_at', 'text')
      .addUniqueConstraint('ca_service_delivery_event_service', ['event_id', 'service'])
      .execute();
    await db.schema.createIndex('ca_service_delivery_due').on('ca_service_delivery').columns(['state', 'next_attempt_at']).execute();
    await db.schema.createTable('ca_signing_key')
      .addColumn('kid', 'text', (c) => c.primaryKey())
      .addColumn('public_jwk', 'text', (c) => c.notNull())
      .addColumn('private_jwk', 'text', (c) => c.notNull())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .execute();
    await db.schema.createTable('ca_signing_key_head')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('kid', 'text', (c) => c.notNull())
      .execute();
  },
  // 5: waitlist
  async (db) => {
    await db.schema
      .createTable('ca_waitlist')
      .ifNotExists()
      // NOT NULL explicitly: SQLite, unlike PostgreSQL, admits NULL in a non-integer primary key.
      .addColumn('email', 'text', (c) => c.primaryKey().notNull())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .execute();
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Applies pending `ca_*` migrations in order. Idempotent. */
export async function migrateDomain(db: Kysely<Database>, family: SqlFamily): Promise<number> {
  await db.schema
    .createTable('ca_migration')
    .ifNotExists()
    .addColumn('version', 'integer', (c) => c.primaryKey())
    .addColumn('applied_at', 'text', (c) => c.notNull())
    .execute();
  const done = new Set((await db.selectFrom('ca_migration').select('version').execute()).map((r) => Number(r.version)));
  let applied = 0;
  for (let i = 0; i < MIGRATIONS.length; i++) {
    const version = i + 1;
    if (done.has(version)) continue;
    await MIGRATIONS[i](db, family);
    await db.insertInto('ca_migration').values({ version, applied_at: new Date().toISOString() }).execute();
    applied++;
  }
  return applied;
}

/** Test helper: empties every `ca_*` table (keeps the schema). */
export async function truncateDomain(db: Kysely<Database>): Promise<void> {
  for (const t of CA_TABLES) await sql`delete from ${sql.table(t)}`.execute(db);
}
