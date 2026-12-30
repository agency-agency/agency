// Tests only (Node): a SqlSyncStore over an in-memory node:sqlite database, for a store that keeps no SQL of its own
// (MemoryStore). It lives outside src, which stays runtime-neutral.
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { SYNC_SCHEMA_SQL, SqlSyncStore, type SqlRunner } from '../src/sync.ts';

export function nodeSqliteRunner(db: DatabaseSync): SqlRunner {
  return {
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => {
          const stmt = db.prepare(s.sql);
          const params = s.parameters as SQLInputValue[];
          if (/^\s*SELECT/i.test(s.sql)) return { rows: stmt.all(...params) as unknown[], changes: 0 };
          return { rows: [], changes: Number(stmt.run(...params).changes) };
        });
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

/** A fresh in-memory database holding only the sync tables. */
export function memorySqlSyncStore(): { sync: SqlSyncStore; db: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  for (const s of SYNC_SCHEMA_SQL) db.exec(s);
  return { sync: new SqlSyncStore(nodeSqliteRunner(db)), db };
}
