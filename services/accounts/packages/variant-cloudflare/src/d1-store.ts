// AccountStore over D1 through Kysely (the D1Dialect). The account cascade runs as one D1 batch, since D1 has no interactive transactions.
import type { D1Database } from '@cloudflare/workers-types';
import { Kysely, sql, type RawBuilder } from 'kysely';
import type { Provider } from '@cordis-accounts/contracts';
import { SYNC_HOLDING_TABLES, SYNC_TABLES, type SqlRunner } from '@cordis-accounts/domain';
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
} from '@cordis-accounts/domain';
import { D1Dialect, runBatch } from './d1-dialect.ts';

interface DomainTables {
  ca_accounts: { id: string; data: string };
  ca_links: { id: string; account_id: string; provider: string; subject: string; data: string };
  ca_devices: { id: string; account_id: string; session_id: string; data: string };
  ca_sessions: { id: string; account_id: string; data: string };
  ca_events: { seq: number | null; id: string; account_id: string; type: string; data: string };
  ca_plugin_lists: { account_id: string; revision: number; data: string; updated_at: string };
}

const parse = <T>(row: { data: string } | undefined): T | null => (row ? (JSON.parse(row.data) as T) : null);
const parseAll = <T>(rows: Array<{ data: string }>): T[] => rows.map((r) => JSON.parse(r.data) as T);

function isUniqueViolation(e: unknown): boolean {
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(String((e as Error)?.message ?? e));
}

export class D1AccountStore implements AccountStore {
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
  async updateAccount(account: AccountRecord): Promise<void> {
    await this.db.updateTable('ca_accounts').set({ data: JSON.stringify(account) }).where('id', '=', account.id).execute();
  }
  async deleteAccountCascade(id: string): Promise<CascadeResult> {
    return (await this.#cascade(id, null))!;
  }
  async deleteEmptyAccountCascade(id: string): Promise<CascadeResult | null> {
    // One batch, every statement under the same condition: it holds for all of them or for none, since the batch only
    // removes revoked devices, an empty list and sync rows the condition does not read (counters, assignments) when it
    // holds. An agency, a skill, a key or a vault holds the account as a plugin entry does.
    const holds = SYNC_HOLDING_TABLES.map((t) => sql`NOT EXISTS (SELECT 1 FROM ${sql.table(t)} WHERE account_id = ${id})`);
    const empty = sql<boolean>`NOT EXISTS (SELECT 1 FROM ca_plugin_lists WHERE account_id = ${id} AND json_array_length(data) > 0)
      AND NOT EXISTS (SELECT 1 FROM ca_devices WHERE account_id = ${id} AND json_extract(data, '$.revokedAt') IS NULL)
      AND ${sql.join(holds, sql` AND `)}`;
    return this.#cascade(id, empty);
  }
  async #cascade(id: string, only: RawBuilder<boolean> | null): Promise<CascadeResult | null> {
    const db = this.db;
    const when = only ?? sql<boolean>`1`;
    const res = await runBatch(this.#d1, [
      db.deleteFrom('ca_links').where('account_id', '=', id).where(when).returning('id').compile(),
      db.deleteFrom('ca_devices').where('account_id', '=', id).where(when).returning('id').compile(),
      db.deleteFrom('ca_sessions').where('account_id', '=', id).where(when).returning('id').compile(),
      db.deleteFrom('ca_plugin_lists').where('account_id', '=', id).where(when).compile(),
      db.deleteFrom('ca_events').where('account_id', '=', id).where(when).compile(),
      // The synced agencies, skills and keys go in the same batch.
      ...SYNC_TABLES.map((t) => sql`DELETE FROM ${sql.table(t)} WHERE account_id = ${id} AND ${when}`.compile(db)),
      db.deleteFrom('ca_accounts').where('id', '=', id).where(when).returning('id').compile(),
    ]);
    const [links, devices, sessions] = res;
    const account = res[res.length - 1];
    if (only && account.rows.length === 0) return null;
    return {
      links: links.rows.length,
      devices: devices.rows.length,
      sessions: (sessions.rows as Array<{ id: string }>).map((r) => r.id),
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
        oc.column('id').doUpdateSet({
          account_id: device.accountId,
          session_id: device.sessionId,
          // json_patch leaves out a key whose value is null.
          data: sql<string>`json_patch(excluded.data, json_object('revokedAt', coalesce(ca_devices.data ->> '$.revokedAt', excluded.data ->> '$.revokedAt')))`,
        }),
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
      .onConflict((oc) =>
        oc.column('id').doUpdateSet({
          account_id: session.accountId,
          data: sql<string>`json_patch(excluded.data, json_object(
            'deviceId', coalesce(excluded.data ->> '$.deviceId', ca_sessions.data ->> '$.deviceId'),
            'revokedAt', coalesce(ca_sessions.data ->> '$.revokedAt', excluded.data ->> '$.revokedAt')))`,
        }),
      )
      .execute();
  }
  async setSessionExpiry(id: string, expiresAt: string): Promise<void> {
    await this.db.updateTable('ca_sessions').set({ data: sql<string>`json_set(data, '$.expiresAt', ${expiresAt})` }).where('id', '=', id).execute();
  }
  async getSession(id: string): Promise<SessionRecord | null> {
    return parse(await this.db.selectFrom('ca_sessions').select('data').where('id', '=', id).executeTakeFirst());
  }
  async listSessions(accountId: string): Promise<SessionRecord[]> {
    return parseAll(await this.db.selectFrom('ca_sessions').select('data').where('account_id', '=', accountId).orderBy(sql`rowid`).execute());
  }

  // ---- plugin list
  async getPluginList(accountId: string): Promise<PluginListRecord | null> {
    const r = await this.db.selectFrom('ca_plugin_lists').selectAll().where('account_id', '=', accountId).executeTakeFirst();
    return r ? { accountId: r.account_id, revision: Number(r.revision), plugins: JSON.parse(r.data) as PluginListRecord['plugins'], updatedAt: r.updated_at } : null;
  }
  async putPluginListIfRevision(list: PluginListRecord, expected: number): Promise<boolean> {
    const data = JSON.stringify(list.plugins);
    // One statement each way, so a concurrent writer of the same revision cannot also succeed.
    const r = expected === 0
      ? await sql`INSERT INTO ca_plugin_lists (account_id, revision, data, updated_at)
          SELECT ${list.accountId}, ${list.revision}, ${data}, ${list.updatedAt} WHERE EXISTS (SELECT 1 FROM ca_accounts WHERE id = ${list.accountId})
          ON CONFLICT (account_id) DO NOTHING`.execute(this.db)
      : await sql`UPDATE ca_plugin_lists SET revision = ${list.revision}, data = ${data}, updated_at = ${list.updatedAt}
          WHERE account_id = ${list.accountId} AND revision = ${expected}`.execute(this.db);
    return Number(r.numAffectedRows ?? 0n) === 1;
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
}

/** The sync tables' SqlRunner over D1: each write is one D1 batch, which D1 runs as one transaction. */
export function d1SyncRunner(d1: D1Database): SqlRunner {
  return {
    async batch(statements) {
      if (statements.length === 0) return [];
      const res = await d1.batch(statements.map((s) => d1.prepare(s.sql).bind(...(s.parameters as unknown[]))));
      return res.map((r) => ({ rows: r.results ?? [], changes: r.meta?.changes ?? 0 }));
    },
  };
}
