import { applyD1Migrations, env, reset } from 'cloudflare:test';
import type { D1Migration } from '@cloudflare/vitest-plugin';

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

/** Wipe every local binding and re-apply the D1 migrations: a fresh database per call. */
export async function freshDb(): Promise<void> {
  await reset();
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
}
