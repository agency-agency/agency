// The domain's store conformance suite (incl. the cross-user matrix and the deletion cascade)
// against D1 (Kysely D1Dialect), inside workerd.
import { runStoreConformance } from '@cordis-accounts/domain/conformance';
import { D1AccountStore } from '../../src/d1-store.ts';
import { freshDb, testEnv } from './helpers.ts';

runStoreConformance('d1 (workerd)', async () => {
  await freshDb();
  return { store: new D1AccountStore(testEnv.DB as never) };
});
