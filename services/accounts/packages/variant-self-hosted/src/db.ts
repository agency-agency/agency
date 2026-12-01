// Database for the self-hosted variant: node:sqlite (DatabaseSync). One Kysely instance serves both
// Better Auth (passed as `{ db, type: 'sqlite' }`) and our own `ca_*` tables.
import { DatabaseSync } from 'node:sqlite';
import { mkdir, open, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Kysely } from 'kysely';
import { NodeSqliteDialect } from '@better-auth/kysely-adapter/node-sqlite-dialect';
import type { Database } from './schema.ts';

export interface DatabaseConfig {
  /** The SQLite file, or ':memory:'. */
  path: string;
}

export interface OpenDatabase {
  db: Kysely<Database>;
  close(): Promise<void>;
}

export async function openDatabase(config: DatabaseConfig): Promise<OpenDatabase> {
  if (config.path !== ':memory:') {
    await mkdir(dirname(config.path), { recursive: true, mode: 0o700 });
    const file = await open(config.path, 'a', 0o600);
    await file.close();
    await chmod(config.path, 0o600);
  }
  const database = new DatabaseSync(config.path);
  database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (config.path !== ':memory:') database.exec('PRAGMA journal_mode = WAL;');
  const db = new Kysely<Database>({ dialect: new NodeSqliteDialect({ database }) });
  return { db, close: () => db.destroy() };
}
