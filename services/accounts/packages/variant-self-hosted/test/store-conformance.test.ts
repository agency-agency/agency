// The domain's store conformance suite (16 tests) over the Kysely AccountStore on PGlite and on
// node:sqlite, with snapshot blobs both in the database and on the filesystem.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { runStoreConformance } from '@cordis-accounts/domain/conformance';
import { openDatabase, type OpenDatabase } from '../src/db.ts';
import { migrateDomain, truncateDomain } from '../src/schema.ts';
import { KyselyAccountStore } from '../src/store.ts';
import { DbBlobStore, FsBlobStore } from '../src/blobs.ts';
import { postgresDatabase } from './postgres.ts';

// PGlite takes about two seconds to boot, so one instance serves the whole suite and each test
// starts from empty tables (tests in a file run sequentially).
let pglite: OpenDatabase;
let postgres: OpenDatabase | undefined;
let postgresFixture: Awaited<ReturnType<typeof postgresDatabase>> | undefined;
const tmpRoots: string[] = [];
beforeAll(async () => {
  pglite = await openDatabase({ kind: 'pglite' });
  await migrateDomain(pglite.db, pglite.family);
  if (process.env.CA_TEST_POSTGRES_URL) {
    postgresFixture = await postgresDatabase('store-conformance');
    postgres = await openDatabase(postgresFixture.config);
    await migrateDomain(postgres.db, postgres.family);
  }
}, 60_000);
afterAll(async () => {
  await pglite?.close();
  await postgres?.close();
  await postgresFixture?.close();
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

if (process.env.CA_TEST_POSTGRES_URL) {
  runStoreConformance('kysely + real PostgreSQL, blobs in the database', async () => {
    await truncateDomain(postgres!.db);
    return { store: new KyselyAccountStore(postgres!.db), blobs: new DbBlobStore(postgres!.db) };
  });
}

function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'ca-v1-blobs-'));
  tmpRoots.push(d);
  return d;
}

runStoreConformance('kysely + PGlite (Postgres), blobs in the database', async () => {
  await truncateDomain(pglite.db);
  return { store: new KyselyAccountStore(pglite.db), blobs: new DbBlobStore(pglite.db) };
});

runStoreConformance('kysely + node:sqlite, blobs in the database', async () => {
  const o = await openDatabase({ kind: 'sqlite', path: ':memory:' });
  await migrateDomain(o.db, o.family);
  return { store: new KyselyAccountStore(o.db), blobs: new DbBlobStore(o.db), close: () => o.close() };
});

runStoreConformance('kysely + node:sqlite file, blobs on the filesystem', async () => {
  const dir = tmpDir();
  const o = await openDatabase({ kind: 'sqlite', path: join(dir, 'accounts.sqlite') });
  await migrateDomain(o.db, o.family);
  return { store: new KyselyAccountStore(o.db), blobs: new FsBlobStore(join(dir, 'blobs')), close: () => o.close() };
});
