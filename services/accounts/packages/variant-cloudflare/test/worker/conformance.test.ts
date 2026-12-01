// The domain's store conformance suite (16 tests, incl. the cross-user matrix and the deletion
// cascade) against D1 (Kysely D1Dialect) + R2, inside workerd.
import { runStoreConformance } from '@cordis-accounts/domain/conformance';
import { runServiceConformance } from '@cordis-accounts/domain/service-conformance';
import { D1AccountStore } from '../../src/d1-store.ts';
import { R2BlobStore } from '../../src/r2-blobs.ts';
import { freshDb, testEnv } from './helpers.ts';

runStoreConformance('d1+r2 (workerd)', async () => {
  await freshDb();
  return { store: new D1AccountStore(testEnv.DB as never), blobs: new R2BlobStore(testEnv.BLOBS as never) };
});

runServiceConformance('d1+r2 (workerd)', async () => {
  await freshDb();
  return { store: new D1AccountStore(testEnv.DB as never), blobs: new R2BlobStore(testEnv.BLOBS as never) };
});
