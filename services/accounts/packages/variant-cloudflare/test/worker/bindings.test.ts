// D1 dialect basics and atomic batch behaviour, inside workerd.
import { describe, expect, it } from 'vitest';
import { Kysely, sql } from 'kysely';
import { D1Dialect, runBatch } from '../../src/d1-dialect.ts';
import { freshDb, testEnv } from './helpers.ts';

describe('D1Dialect', () => {
  it('runs Kysely queries on D1 and refuses interactive transactions', async () => {
    await freshDb();
    const db = new Kysely<{ ca_accounts: { id: string; data: string } }>({ dialect: new D1Dialect({ database: testEnv.DB as never }) });
    const ins = await db.insertInto('ca_accounts').values({ id: 'acct_a', data: '{}' }).executeTakeFirst();
    expect(ins.numInsertedOrUpdatedRows).toBe(1n);
    expect(await db.selectFrom('ca_accounts').selectAll().execute()).toEqual([{ id: 'acct_a', data: '{}' }]);
    await expect(db.transaction().execute(async () => 1)).rejects.toThrow(/interactive transactions/);
  });

  it('runBatch is all-or-nothing', async () => {
    await freshDb();
    const db = new Kysely<{ ca_accounts: { id: string; data: string } }>({ dialect: new D1Dialect({ database: testEnv.DB as never }) });
    await expect(
      runBatch(testEnv.DB as never, [
        db.insertInto('ca_accounts').values({ id: 'acct_b', data: '{}' }).compile(),
        sql`INSERT INTO ca_accounts (id, data) VALUES (${'acct_b'}, ${'{}'})`.compile(db), // PK clash
      ]),
    ).rejects.toThrow();
    expect(await db.selectFrom('ca_accounts').selectAll().execute()).toEqual([]);
  });
});
