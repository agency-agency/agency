// A Kysely dialect over a Cloudflare D1 binding. One dialect serves Better Auth (passed as
// `{ dialect, type: 'sqlite', transaction: false }`) and the D1 AccountStore.
//
// D1 has no interactive transactions: beginTransaction throws. Atomic multi-statement work goes
// through `runBatch()` (D1 `batch()`, which D1 runs as one implicit transaction).
import type { D1Database } from '@cloudflare/workers-types';
import {
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type DatabaseIntrospector,
  type Dialect,
  type DialectAdapter,
  type Driver,
  type Kysely,
  type QueryCompiler,
  type QueryResult,
} from 'kysely';

export interface D1DialectConfig {
  database: D1Database;
}

class D1Connection implements DatabaseConnection {
  readonly #db: D1Database;
  constructor(db: D1Database) {
    this.#db = db;
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    const res = await this.#db
      .prepare(q.sql)
      .bind(...(q.parameters as unknown[]))
      .all<R>();
    const changes = res.meta?.changes;
    const lastRowId = res.meta?.last_row_id;
    return {
      rows: res.results ?? [],
      ...(typeof changes === 'number' ? { numAffectedRows: BigInt(changes) } : {}),
      ...(typeof lastRowId === 'number' && lastRowId !== 0 ? { insertId: BigInt(lastRowId) } : {}),
    };
  }
  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('D1 does not support streaming queries');
  }
}

class D1Driver implements Driver {
  readonly #conn: D1Connection;
  constructor(db: D1Database) {
    this.#conn = new D1Connection(db);
  }
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return this.#conn;
  }
  async beginTransaction(): Promise<void> {
    throw new Error('D1 has no interactive transactions; use runBatch()');
  }
  async commitTransaction(): Promise<void> {
    throw new Error('D1 has no interactive transactions; use runBatch()');
  }
  async rollbackTransaction(): Promise<void> {
    throw new Error('D1 has no interactive transactions; use runBatch()');
  }
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

/** D1 runs statements on one serialized connection, so Kysely may share it freely. */
class D1Adapter extends SqliteAdapter {
  get supportsMultipleConnections(): boolean {
    return true;
  }
}

export class D1Dialect implements Dialect {
  readonly database: D1Database;
  constructor(config: D1DialectConfig) {
    this.database = config.database;
  }
  createAdapter(): DialectAdapter {
    return new D1Adapter();
  }
  createDriver(): Driver {
    return new D1Driver(this.database);
  }
  createQueryCompiler(): QueryCompiler {
    return new SqliteQueryCompiler();
  }
  createIntrospector(db: Kysely<any>): DatabaseIntrospector {
    return new SqliteIntrospector(db);
  }
}

/**
 * Runs compiled Kysely queries (`builder.compile()` or `sql\`…\`.compile(db)`) as one D1 batch (atomic: all succeed or none apply).
 * Returns each statement's rows and changed-row count, in order.
 */
export async function runBatch(db: D1Database, queries: CompiledQuery[]): Promise<Array<{ rows: unknown[]; changes: number }>> {
  if (queries.length === 0) return [];
  const stmts = queries.map((c) => db.prepare(c.sql).bind(...(c.parameters as unknown[])));
  const res = await db.batch(stmts);
  return res.map((r) => ({ rows: r.results ?? [], changes: r.meta?.changes ?? 0 }));
}
