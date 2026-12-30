// Kysely implementation of the domain's AccountStore over node:sqlite.
import { CompiledQuery, sql, type Kysely } from 'kysely';
import type { DeviceCapabilityReport, Provider } from '@cordis-accounts/contracts';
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
import type { Database, DeviceTable, LinkTable, SessionTable } from './schema.ts';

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
  ...opt('displayName', r.display_name),
  ...opt('avatarUrl', r.avatar_url),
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
  revoked_at: s.revokedAt ?? null,
});

export class KyselyAccountStore implements AccountStore {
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

  async updateAccount(a: AccountRecord): Promise<void> {
    await this.db.updateTable('ca_account').set({ display_name: a.displayName, avatar_url: a.avatarUrl ?? null }).where('id', '=', a.id).execute();
  }

  async deleteAccountCascade(id: string): Promise<CascadeResult> {
    return this.db.transaction().execute((trx) => cascade(trx, id));
  }

  async deleteEmptyAccountCascade(id: string): Promise<CascadeResult | null> {
    // One transaction on the one connection: no write lands between the look and the deletion.
    return this.db.transaction().execute(async (trx) => {
      if (!(await trx.selectFrom('ca_account').select('id').where('id', '=', id).executeTakeFirst())) return null;
      const list = await trx.selectFrom('ca_plugin_list').select('data').where('account_id', '=', id).executeTakeFirst();
      if (list && (JSON.parse(list.data) as unknown[]).length > 0) return null;
      const device = await trx.selectFrom('ca_device').select('id').where('account_id', '=', id).where('revoked_at', 'is', null).executeTakeFirst();
      if (device) return null;
      // An agency, a skill, a key or a vault holds the account as a plugin entry does.
      for (const t of SYNC_HOLDING_TABLES)
        if ((await sql`select 1 from ${sql.table(t)} where account_id = ${id} limit 1`.execute(trx)).rows.length > 0) return null;
      return cascade(trx, id);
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
        display_name: l.displayName ?? null,
        avatar_url: l.avatarUrl ?? null,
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
      .set({ provider_login: l.providerLogin ?? null, display_name: l.displayName ?? null, avatar_url: l.avatarUrl ?? null, last_seen_at: l.lastSeenAt })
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
    await this.db
      .insertInto('ca_device')
      .values(row)
      .onConflict((oc) => oc.column('id').doUpdateSet({ ...rest, revoked_at: sql<string | null>`coalesce(ca_device.revoked_at, excluded.revoked_at)` }))
      .execute();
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
    await this.db
      .insertInto('ca_session')
      .values(row)
      .onConflict((oc) =>
        oc.column('id').doUpdateSet({
          ...rest,
          device_id: sql<string | null>`coalesce(excluded.device_id, ca_session.device_id)`,
          revoked_at: sql<string | null>`coalesce(ca_session.revoked_at, excluded.revoked_at)`,
        }),
      )
      .execute();
  }

  async setSessionExpiry(id: string, expiresAt: string): Promise<void> {
    await this.db.updateTable('ca_session').set({ expires_at: expiresAt }).where('id', '=', id).execute();
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    const r = await this.db.selectFrom('ca_session').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toSession(r) : null;
  }

  async listSessions(accountId: string): Promise<SessionRecord[]> {
    return (await this.db.selectFrom('ca_session').selectAll().where('account_id', '=', accountId).orderBy('created_at').orderBy('id').execute()).map(toSession);
  }

  // ---------------------------------------------------------------- plugin list
  async getPluginList(accountId: string): Promise<PluginListRecord | null> {
    const r = await this.db.selectFrom('ca_plugin_list').selectAll().where('account_id', '=', accountId).executeTakeFirst();
    return r ? { accountId: r.account_id, revision: Number(r.revision), plugins: JSON.parse(r.data) as PluginListRecord['plugins'], updatedAt: r.updated_at } : null;
  }

  async putPluginListIfRevision(list: PluginListRecord, expected: number): Promise<boolean> {
    const data = JSON.stringify(list.plugins);
    // One statement each way, so a concurrent writer of the same revision cannot also succeed.
    const r = expected === 0
      ? await sql`insert into ca_plugin_list (account_id, revision, data, updated_at)
          select ${list.accountId}, ${list.revision}, ${data}, ${list.updatedAt} where exists (select 1 from ca_account where id = ${list.accountId})
          on conflict (account_id) do nothing`.execute(this.db)
      : await sql`update ca_plugin_list set revision = ${list.revision}, data = ${data}, updated_at = ${list.updatedAt}
          where account_id = ${list.accountId} and revision = ${expected}`.execute(this.db);
    return Number(r.numAffectedRows ?? 0n) === 1;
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
}

/** The cascade inside a transaction: every row of the account, the account last. */
async function cascade(trx: Kysely<Database>, id: string): Promise<CascadeResult> {
  const links = await trx.deleteFrom('ca_link').where('account_id', '=', id).returning('id').execute();
  const devices = await trx.deleteFrom('ca_device').where('account_id', '=', id).returning('id').execute();
  const sessions = await trx.deleteFrom('ca_session').where('account_id', '=', id).returning('id').execute();
  await trx.deleteFrom('ca_plugin_list').where('account_id', '=', id).execute();
  await trx.deleteFrom('ca_event').where('account_id', '=', id).execute();
  for (const t of SYNC_TABLES) await sql`delete from ${sql.table(t)} where account_id = ${id}`.execute(trx);
  await trx.deleteFrom('ca_account').where('id', '=', id).execute();
  return {
    links: links.length,
    devices: devices.length,
    sessions: sessions.map((s) => s.id),
  };
}

/** The sync tables' SqlRunner over Kysely: each write is one transaction on the one connection. */
export function kyselySyncRunner(db: Kysely<Database>): SqlRunner {
  return {
    batch: (statements) =>
      db.transaction().execute(async (trx) => {
        const out: Array<{ rows: unknown[]; changes: number }> = [];
        for (const s of statements) {
          const r = await trx.executeQuery(CompiledQuery.raw(s.sql, [...s.parameters]));
          out.push({ rows: r.rows as unknown[], changes: Number(r.numAffectedRows ?? 0n) });
        }
        return out;
      }),
  };
}
