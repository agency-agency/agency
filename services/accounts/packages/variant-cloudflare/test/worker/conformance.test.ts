// The domain's store conformance suite (incl. the cross-user matrix and the deletion cascade)
// against D1 (Kysely D1Dialect), inside workerd.
import { SqlSyncStore } from '@cordis-accounts/domain';
import { runStoreConformance } from '@cordis-accounts/domain/conformance';
import { runSyncConformance } from '@cordis-accounts/domain/sync-conformance';
import { D1AccountStore, d1SyncRunner } from '../../src/d1-store.ts';
import { freshDb, testEnv } from './helpers.ts';

runStoreConformance('d1 (workerd)', async () => {
  await freshDb();
  return { store: new D1AccountStore(testEnv.DB as never) };
});

// Agencies, skills and keys over the same D1 database: account deletion and the empty-account check cover them.
runSyncConformance('d1 (workerd)', async () => {
  await freshDb();
  const db = testEnv.DB as never;
  return { store: new D1AccountStore(db), sync: new SqlSyncStore(d1SyncRunner(db), { accountTable: 'ca_accounts' }), cascades: true };
});
