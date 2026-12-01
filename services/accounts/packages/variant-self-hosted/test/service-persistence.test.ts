import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { AccountDomain } from '@cordis-accounts/domain';
import { ADA_GOOGLE, principal } from '@cordis-accounts/domain/conformance';
import { openDatabase, type OpenDatabase } from '../src/db.ts';
import { migrateDomain } from '../src/schema.ts';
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
