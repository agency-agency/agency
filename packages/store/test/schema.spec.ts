/** Schema floor-1: a fresh database is created with the marker, the floor's own reopens, and every other file is refused unread-for-writing. */
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { KV } from '../src/kv.ts'
import { SCHEMA, SchemaRefused, Store } from '../src/store.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'floor-schema-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

/** A database as the superagent's schema-11 store left it: WAL, the marker 11, its tables and a row, closed cleanly. */
function schema11(path: string): void {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE ticket (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE effect (kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, seq INTEGER NOT NULL, due INTEGER NOT NULL,
      since TEXT NOT NULL, PRIMARY KEY (kind, key))`)
  db.prepare('INSERT INTO kv VALUES (?,?)').run('schema', JSON.stringify(11))
  db.prepare('INSERT INTO kv VALUES (?,?)').run('master-id', JSON.stringify('orchestrator-old'))
  db.prepare('INSERT INTO ticket VALUES (?,?)').run('t1', JSON.stringify({ id: 't1', title: 'old work' }))
  db.close()
}

it('creates a fresh database with the floor-1 marker, and reopens its own with its rows', () => {
  const path = join(directory, 'state', 'orchestrator.sqlite')
  const store = new Store(path)
  expect(store.get(KV.store.schema)).toBe(SCHEMA)
  expect(store.stateDir).toBe(join(directory, 'state'))
  store.set(KV.runtime.masterId, 'floor-a')
  store.close()
  const again = new Store(path)
  expect([again.get(KV.store.schema), again.get(KV.runtime.masterId)]).toEqual(['floor-1', 'floor-a'])
  again.close()
})

it('refuses a copied schema-11 database before any write: its bytes stay the same and nothing is left beside it', () => {
  const original = join(directory, 'old.sqlite')
  schema11(original)
  // The copy sits in a directory of its own, so the listing below shows anything SQLite would add beside it.
  const dir = mkdtempSync(join(directory, 'copy-')), target = join(dir, 'orchestrator.sqlite')
  copyFileSync(original, target)
  const before = sha256(target)
  let refused: unknown
  try { new Store(target) } catch (error) { refused = error }
  expect(refused).toBeInstanceOf(SchemaRefused)
  expect(refused).toMatchObject({ path: target, marker: 11 })
  expect(String(refused)).toContain('its schema marker is 11, not "floor-1"')
  expect(sha256(target)).toBe(before)
  expect(readdirSync(dir)).toEqual(['orchestrator.sqlite'])
  // The refusal holds on every try, so the first left nothing half-written.
  expect(() => new Store(target)).toThrow(SchemaRefused)
  expect(sha256(target)).toBe(before)
})

it('refuses a database with tables and no marker, and a file that is not a database, leaving both as they were', () => {
  const unmarked = join(mkdtempSync(join(directory, 'unmarked-')), 'orchestrator.sqlite')
  const db = new DatabaseSync(unmarked)
  db.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('keep me')")
  db.close()
  const before = sha256(unmarked)
  expect(() => new Store(unmarked)).toThrow('its schema marker is missing')
  expect(sha256(unmarked)).toBe(before)

  const text = join(directory, 'text.sqlite')
  writeFileSync(text, 'not a database at all, but long enough to have a header page '.repeat(4))
  const textBefore = sha256(text)
  expect(() => new Store(text)).toThrow()
  expect(sha256(text)).toBe(textBefore)
})

it('treats an empty file as a fresh database', () => {
  const path = join(directory, 'orchestrator.sqlite')
  writeFileSync(path, '')
  const store = new Store(path)
  expect(store.get(KV.store.schema)).toBe(SCHEMA)
  store.close()
})
