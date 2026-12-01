import { applyD1Migrations, env, reset } from 'cloudflare:test';
import type { D1Migration } from '@cloudflare/vitest-plugin';
import { mockProviders } from '@cordis-accounts/auth';
import { createService, type Env } from '../../src/service.ts';

export interface TestEnv {
  DB: D1Database;
  DEVICE_POLL: DurableObjectNamespace;
  RATE_LIMIT: { limit(o: { key: string }): Promise<{ success: boolean }> };
  TEST_MIGRATIONS: D1Migration[];
  CA_AUTH_SECRET: string;
  CA_BASE_URL: string;
  CA_MODE: string;
  MOCK_GOOGLE_ISSUER: string;
  MOCK_GITHUB_URL: string;
}

export const testEnv = env as unknown as TestEnv;

/** The service over `bindings` (the test bindings by default) with the mock Google and GitHub, as the local Worker composes it. */
export function mockService(bindings: Env = testEnv as unknown as Env) {
  return createService(bindings, mockProviders({ googleIssuer: testEnv.MOCK_GOOGLE_ISSUER, githubUrl: testEnv.MOCK_GITHUB_URL }));
}

/** Wipe every local binding and re-apply the D1 migrations: a fresh database per call. */
export async function freshDb(): Promise<void> {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
}

/**
 * The local D1 binding, except that the first batch holding a statement whose SQL contains `marker` fails as a D1
 * error would, and nothing of that batch applies. Every other statement and batch reaches the real binding.
 */
export function d1FailingOnce(db: D1Database, marker: string): D1Database {
  const sqlOf = new WeakMap<object, string>();
  let armed = true;
  // The service binds every statement before it runs or batches it, so the bound statement carries the SQL.
  const prepare = (query: string) => {
    const stmt = db.prepare(query);
    return {
      bind: (...values: unknown[]) => {
        const bound = stmt.bind(...values);
        sqlOf.set(bound, query);
        return bound;
      },
    };
  };
  const batch = async (stmts: D1PreparedStatement[]) => {
    if (armed && stmts.some((s) => (sqlOf.get(s) ?? '').includes(marker))) {
      armed = false;
      throw new Error('D1_ERROR: injected failure');
    }
    return db.batch(stmts);
  };
  return { prepare, batch, exec: (query: string) => db.exec(query) } as unknown as D1Database;
}
