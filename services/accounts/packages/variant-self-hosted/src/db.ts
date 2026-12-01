// Database selection for the self-hosted variant. One Kysely instance serves both Better Auth
// (passed as `{ db, type }`) and our own `ca_*` tables.
//
//   postgres  production: Kysely PostgresDialect over a `pg` Pool (CA_DATABASE_URL)
//   pglite    Postgres compiled to WASM, in-process (tests in this VM; optional small host with a data dir)
//   sqlite    node:sqlite (DatabaseSync), the small-host option (CA_SQLITE_PATH)
import { DatabaseSync } from 'node:sqlite';
import { mkdir, open, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Kysely, PostgresDialect } from 'kysely';
import { NodeSqliteDialect } from '@better-auth/kysely-adapter/node-sqlite-dialect';
import type { Database } from './schema.ts';

export type DatabaseConfig =
  | { kind: 'postgres'; url: string; max?: number }
  | { kind: 'pglite'; dataDir?: string }
  | { kind: 'sqlite'; path: string };

export type SqlFamily = 'postgres' | 'sqlite';

export interface OpenDatabase {
  db: Kysely<Database>;
  family: SqlFamily;
  kind: DatabaseConfig['kind'];
  close(): Promise<void>;
}

export async function openDatabase(config: DatabaseConfig): Promise<OpenDatabase> {
  switch (config.kind) {
    case 'postgres': {
      const pg = await import('pg');
      const pool = new pg.default.Pool({ connectionString: config.url, max: config.max ?? 10 });
      const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
      return { db, family: 'postgres', kind: 'postgres', close: () => db.destroy() };
    }
    case 'pglite': {
      const { PGlite } = await import('@electric-sql/pglite');
      const { PGliteDialect } = await import('kysely-pglite-dialect');
      if (config.dataDir) await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
      const pglite = config.dataDir ? await PGlite.create(config.dataDir) : await PGlite.create();
      const db = new Kysely<Database>({ dialect: new PGliteDialect(pglite) });
      return { db, family: 'postgres', kind: 'pglite', close: () => db.destroy() };
    }
    case 'sqlite': {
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
      return { db, family: 'sqlite', kind: 'sqlite', close: () => db.destroy() };
    }
  }
}
