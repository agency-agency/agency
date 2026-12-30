import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { AccountDomain } from '@cordis-accounts/domain';
import { ADA_GOOGLE, principal } from '@cordis-accounts/domain/conformance';
import { openDatabase, type OpenDatabase } from '../src/db.ts';
import { SCHEMA_VERSION, migrateDomain } from '../src/schema.ts';
import { KyselyAccountStore } from '../src/store.ts';

it('a reopened SQLite file keeps the account, its session and its user agent, and the migrations apply once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ca-service-persistence-'));
  const path = join(root, 'accounts.sqlite');
  let database: OpenDatabase | undefined;
  const start = async () => {
    database = await openDatabase({ path });
    const applied = await migrateDomain(database.db);
    const store = new KyselyAccountStore(database.db);
    return { applied, store, domain: new AccountDomain({ store }) };
  };
  try {
    const first = await start();
    expect(first.applied).toBeGreaterThan(0);
    const { account } = await first.domain.signIn(ADA_GOOGLE);
    const session = { ...principal(account.id, 'browser'), userAgent: 'Synthetic Linux test agent' };
    await first.domain.observeSession(session);
    await database!.close();
    database = undefined;

    const second = await start();
    expect(second.applied).toBe(0);
    expect(await second.store.getSession(session.sessionId)).toMatchObject({ userAgent: session.userAgent });
    expect((await second.domain.getAccount(account.id)).links).toHaveLength(1);
  } finally {
    try { await database?.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});

it('a migration that stops before its version row leaves nothing behind, and the next start applies it', async () => {
  const { db, close } = await openDatabase({ path: ':memory:' });
  const tables = async () => (await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name like 'account_%'`.execute(db)).rows.map((r) => r.name);
  try {
    await sql`create table ca_migration (version integer primary key, applied_at text not null)`.execute(db);
    await sql`create trigger stop before insert on ca_migration when new.version = 2 begin select raise(abort, 'stopped'); end`.execute(db);
    await expect(migrateDomain(db)).rejects.toThrow('stopped');
    expect(await tables()).toEqual([]);
    expect(await db.selectFrom('ca_migration').select('version').execute()).toEqual([{ version: 1 }]);
    await sql`drop trigger stop`.execute(db);
    expect(await migrateDomain(db)).toBe(SCHEMA_VERSION - 1);
    expect(await tables()).toContain('account_sync');
  } finally {
    await close();
  }
});
