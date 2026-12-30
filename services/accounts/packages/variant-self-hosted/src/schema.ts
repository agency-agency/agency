// The `ca_*` tables (our domain) and their migrations, written with Kysely's schema builder.
// Better Auth's own tables (user, session,
// account, verification, deviceCode) are created at runtime by Better Auth's migration API.
//
// Column conventions: ids and ISO timestamps are text; JSON documents (device report, event data)
// are text holding JSON; integers are `integer`.
import { sql, type Generated, type Kysely } from 'kysely';
import { SYNC_SCHEMA_SQL, SYNC_TABLES } from '@cordis-accounts/domain';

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
  display_name: string | null;
  avatar_url: string | null;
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
  revoked_at: string | null;
}
export interface EventTable {
  seq: Generated<number>;
  id: string;
  type: string;
  account_id: string;
  at: string;
  data: string;
}
export interface PluginListTable {
  account_id: string;
  revision: number;
  data: string;
  updated_at: string;
}
export interface RevokedTokenTable {
  token_hash: string;
  session_id: string;
  revoked_at: string;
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
  ca_event: EventTable;
  ca_revoked_token: RevokedTokenTable;
  ca_plugin_list: PluginListTable;
  ca_migration: MigrationTable;
}

export const CA_TABLES = [
  'ca_account',
  'ca_link',
  'ca_device',
  'ca_session',
  'ca_event',
  'ca_revoked_token',
  'ca_plugin_list',
] as const;

type Migration = (db: Kysely<any>) => Promise<void>;

// Nothing was ever deployed before the first migration; the second adds the synced agencies, skills and keys.
const MIGRATIONS: Migration[] = [
  // 1: domain tables
  async (db) => {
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
      .addColumn('display_name', 'text')
      .addColumn('avatar_url', 'text')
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
      .createTable('ca_event')
      .ifNotExists()
      .addColumn('seq', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('id', 'text', (c) => c.notNull().unique())
      .addColumn('type', 'text', (c) => c.notNull())
      .addColumn('account_id', 'text', (c) => c.notNull())
      .addColumn('at', 'text', (c) => c.notNull())
      .addColumn('data', 'text', (c) => c.notNull())
      .execute();
    // Revoked bearer tokens, so a revoked device hears `device_revoked` instead of a bare 401.
    await db.schema
      .createTable('ca_revoked_token')
      .ifNotExists()
      .addColumn('token_hash', 'text', (c) => c.primaryKey())
      .addColumn('session_id', 'text', (c) => c.notNull())
      .addColumn('revoked_at', 'text', (c) => c.notNull())
      .execute();
    // The plugin list: one row per account, the entries as JSON, written only over the revision read.
    await db.schema
      .createTable('ca_plugin_list')
      .ifNotExists()
      .addColumn('account_id', 'text', (c) => c.primaryKey())
      .addColumn('revision', 'integer', (c) => c.notNull())
      .addColumn('data', 'text', (c) => c.notNull())
      .addColumn('updated_at', 'text', (c) => c.notNull())
      .execute();
  },
  // 2: agencies, skills and keys an account syncs (the same statements as the D1 migration 0002_account_sync.sql)
  async (db) => {
    for (const statement of SYNC_SCHEMA_SQL) await sql.raw(statement).execute(db);
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Applies pending `ca_*` migrations in order, each with its version row in one transaction. Idempotent. */
export async function migrateDomain(db: Kysely<Database>): Promise<number> {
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
    await db.transaction().execute(async (tx) => {
      await MIGRATIONS[i](tx);
      await tx.insertInto('ca_migration').values({ version, applied_at: new Date().toISOString() }).execute();
    });
    applied++;
  }
  return applied;
}

/** Test helper: empties every `ca_*` table (keeps the schema). */
export async function truncateDomain(db: Kysely<Database>): Promise<void> {
  for (const t of [...CA_TABLES, ...SYNC_TABLES]) await sql`delete from ${sql.table(t)}`.execute(db);
}
