// Opt-in only: every caller gets its own database on a disposable loopback cluster.
// Never truncate an existing database supplied by the caller.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { DatabaseConfig } from './db.ts';

export async function postgresDatabase(label: string): Promise<{
  config: DatabaseConfig;
  serverVersion: string;
  close(): Promise<void>;
}> {
  const address = process.env.CA_TEST_POSTGRES_URL;
  if (!address) throw new Error('Use the test:postgres launcher to supply CA_TEST_POSTGRES_URL');
  const url = new URL(address);
  // pg permits query parameters such as ?host=... to override the URL hostname.
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash ||
      !['127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('PostgreSQL conformance tests require a disposable loopback cluster');
  }
  const name = `ca_test_${label.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 20)}_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: address, max: 1 });
  let serverVersion: string;
  try {
    serverVersion = String((await admin.query('SELECT version() AS version')).rows[0].version);
    await admin.query(`CREATE DATABASE "${name}"`);
  } catch (error) {
    await admin.end();
    throw error;
  }
  url.pathname = `/${name}`;
  let closed = false;
  return {
    config: { kind: 'postgres', url: url.href, max: 10 },
    serverVersion,
    async close() {
      if (closed) return;
      closed = true;
      try {
        // Deliberately no FORCE: a leaked connection must fail the test teardown.
        await admin.query(`DROP DATABASE "${name}"`);
      } finally {
        await admin.end();
      }
    },
  };
}
