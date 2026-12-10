// The domain's store conformance suite over the Kysely AccountStore on node:sqlite, in memory and in a file.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { SqlSyncStore } from '@cordis-accounts/domain';
import { runStoreConformance } from '@cordis-accounts/domain/conformance';
import { runSyncConformance } from '@cordis-accounts/domain/sync-conformance';
import { openDatabase } from '../src/db.ts';
import { migrateDomain } from '../src/schema.ts';
import { KyselyAccountStore, kyselySyncRunner } from '../src/store.ts';

const tmpRoots: string[] = [];
afterAll(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

runStoreConformance('kysely + node:sqlite, in memory', async () => {
  const o = await openDatabase({ path: ':memory:' });
  await migrateDomain(o.db);
  return { store: new KyselyAccountStore(o.db), close: () => o.close() };
});

runStoreConformance('kysely + node:sqlite file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ca-v1-store-'));
  tmpRoots.push(dir);
  const o = await openDatabase({ path: join(dir, 'accounts.sqlite') });
  await migrateDomain(o.db);
  return { store: new KyselyAccountStore(o.db), close: () => o.close() };
});

runSyncConformance('kysely + node:sqlite, in memory', async () => {
  const o = await openDatabase({ path: ':memory:' });
  await migrateDomain(o.db);
  const sync = new SqlSyncStore(kyselySyncRunner(o.db), { accountTable: 'ca_account' });
  return { store: new KyselyAccountStore(o.db), sync, cascades: true, close: () => o.close() };
});
