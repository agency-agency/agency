/** What the store does when its own machinery fails, and how it opens a database an earlier build wrote. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { KV } from '../src/kv.ts'
import { SCHEMA, Store } from '../src/store.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'floor-store-hardening-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

it('refuses every later transaction once a rollback has failed, and keeps the reason', () => {
  const store = new Store(join(directory, 'orchestrator.sqlite'))
  const exec = store.db.exec.bind(store.db)
  store.db.exec = (sql: string) => {
    if (sql.startsWith('ROLLBACK TO')) throw new Error('disk I/O error')
    return exec(sql)
  }
  expect(() => store.atomic(() => { throw new Error('the operation failed') })).toThrow('the operation failed')
  store.db.exec = exec
  expect(() => store.atomic(() => 1)).toThrow(/earlier rollback failed.*disk I\/O error/)
  expect(() => store.atomic(() => 1)).toThrow(/earlier rollback failed/)
  store.close()
})

it('creates its tables STRICT in a fresh database', () => {
  const path = join(directory, 'orchestrator.sqlite')
  new Store(path).close()
  const db = new DatabaseSync(path, { readOnly: true })
  const tables = db.prepare("SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'").all()
  db.close()
  expect(tables.length).toBeGreaterThan(5)
  expect(tables.filter(table => !table.strict).map(table => table.name)).toEqual([])
})

it('opens a database written before STRICT tables, keeps its rows and its plain tables, and works on it', () => {
  const fresh = join(directory, 'fresh.sqlite')
  new Store(fresh).close()
  const source = new DatabaseSync(fresh, { readOnly: true })
  const ddl = source.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(row => String(row.sql))
  source.close()
  // The tables as the build before this one created them: the same statements, not STRICT.
  const path = join(directory, 'orchestrator.sqlite')
  const old = new DatabaseSync(path)
  for (const sql of ddl) old.exec(sql.replace(/\s*STRICT\s*$/, ''))
  old.prepare("INSERT INTO kv VALUES ('schema', ?)").run(JSON.stringify(SCHEMA))
  old.prepare("INSERT INTO event (at, type, value) VALUES ('2026-11-27T00:00:00.000Z', 'old', 'null')").run()
  old.close()

  const store = new Store(path)
  expect(store.get(KV.store.schema)).toBe(SCHEMA)
  expect(store.appendEvent({ at: '2026-11-28T00:00:00.000Z', type: 'new', data: null })).toBe(2)
  store.close()
  const db = new DatabaseSync(path, { readOnly: true })
  const strict = db.prepare("SELECT strict FROM pragma_table_list WHERE schema = 'main' AND name = 'event'").get()
  db.close()
  expect(strict?.strict).toBe(0)
})
