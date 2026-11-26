// The opencode binding (store.ts): the store path, the session a process opened, the 1.x message/part adapter, the 2.x
// rows, and the export the chat follower tails, decoded end to end. The stores are built here with node:sqlite in the
// shapes opencode 1.19.6 wrote on Gufo (I3, 26 Nov 2026). Synthetic text only.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { JournalWindow } from '@factory-floor/chat-model'
import type { JournalChange, JournalEvent } from '@factory-floor/chat-model'
import {
  OpencodeExport, adaptMessage1, findOpencodeSession, locateOpencode, opencodeConfigOf, opencodeDatabaseOf,
  opencodeDatabasePath, opencodeReader, opencodeRows, openOpencodeStore, stopOpencodeExports, storeFlavor,
} from '../src/index.ts'

const roots: string[] = []
function root(): string {
  const r = mkdtempSync(join(tmpdir(), 'ff-oc-store-'))
  roots.push(r)
  return r
}
// a locate exports into AGENCY_CHAT_EXPORT_DIR (default under the host's tmpdir): each spec gets its own
const exportDirBefore = process.env['AGENCY_CHAT_EXPORT_DIR']
beforeEach(() => { process.env['AGENCY_CHAT_EXPORT_DIR'] = join(root(), 'exports') })
afterEach(() => {
  stopOpencodeExports()
  if (exportDirBefore === undefined) delete process.env['AGENCY_CHAT_EXPORT_DIR']
  else process.env['AGENCY_CHAT_EXPORT_DIR'] = exportDirBefore
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

const SES = 'ses_dea311689ffellI0vgAHAWTblb'
/** A 1.x store (session, message, part; session_message present and empty), as 1.19.6 makes it. */
function store1(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, revert TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);`)
  return db
}
function session(db: DatabaseSync, id: string, directory: string, created: number, parent: string | null = null): void {
  db.prepare('INSERT INTO session (id, parent_id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?)').run(id, parent, directory, 't', created, created)
}
function message(db: DatabaseSync, id: string, at: number, data: Record<string, unknown>, sid = SES): void {
  db.prepare('INSERT OR REPLACE INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)').run(id, sid, at, Date.now(), JSON.stringify(data))
}
function part(db: DatabaseSync, id: string, msg: string, at: number, data: Record<string, unknown>, sid = SES): void {
  db.prepare('INSERT OR REPLACE INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)').run(id, msg, sid, at, Date.now(), JSON.stringify(data))
}

const T = 1795662211492
/** The measured run: a prompt, a step with write + bash, a step that answers. */
function measuredRun(db: DatabaseSync): void {
  message(db, 'msg_u', T, { role: 'user', time: { created: T }, agent: 'build' })
  part(db, 'prt_u1', 'msg_u', T + 18, { type: 'text', text: 'Write PONG into pong.txt, then echo done.' })
  message(db, 'msg_a1', T + 1398, { role: 'assistant', modelID: 'qwen3.8-flash-next', providerID: 'gufo', time: { created: T + 1398, completed: T + 8101 }, finish: 'tool-calls', tokens: { input: 7437, output: 82 } })
  part(db, 'prt_a1s', 'msg_a1', T + 2427, { type: 'step-start' })
  part(db, 'prt_a1w', 'msg_a1', T + 6799, { type: 'tool', tool: 'write', callID: 'call_w', state: { status: 'completed', input: { filePath: '/w/pong.txt', content: 'PONG' }, output: 'Wrote file successfully.' } })
  part(db, 'prt_a1b', 'msg_a1', T + 7525, { type: 'tool', tool: 'bash', callID: 'call_b', state: { status: 'completed', input: { command: 'echo done' }, output: 'done\n', metadata: { output: 'done\n', exit: 0 } } })
  part(db, 'prt_a1f', 'msg_a1', T + 8086, { type: 'step-finish', reason: 'tool-calls' })
  message(db, 'msg_a2', T + 8111, { role: 'assistant', modelID: 'qwen3.8-flash-next', time: { created: T + 8111, completed: T + 8435 }, finish: 'stop' })
  part(db, 'prt_a2t', 'msg_a2', T + 8327, { type: 'text', text: 'done' })
}

function decodeFile(path: string): JournalEvent[] {
  const d = opencodeReader.createDecoder()
  const changes: JournalChange[] = [...d.feed(readFileSync(path)), ...d.finish()]
  const w = new JournalWindow()
  for (const c of changes) w.apply(c)
  return w.durable()
}

describe('where the store is', () => {
  it('reads XDG_DATA_HOME, then HOME, and resolves OPENCODE_DB in the data folder', () => {
    expect(opencodeDatabasePath({ XDG_DATA_HOME: '/x/data' })).toBe('/x/data/opencode/opencode.db')
    expect(opencodeDatabasePath({ HOME: '/h' })).toBe('/h/.local/share/opencode/opencode.db')
    expect(opencodeDatabasePath({ XDG_DATA_HOME: '/x', OPENCODE_DB: 'other.db' })).toBe('/x/opencode/other.db')
    expect(opencodeDatabasePath({ OPENCODE_DB: ':memory:' })).toBeNull()
  })
  it('names the store in floor.chat.config by its folder, and reads it back', () => {
    expect(opencodeConfigOf('/x/opencode/opencode.db')).toBe('/x/opencode')
    expect(opencodeDatabaseOf('/x/opencode')).toBe('/x/opencode/opencode.db')
    expect(opencodeConfigOf('/x/opencode/other.db')).toBe('/x/opencode/other.db')
    expect(opencodeDatabaseOf('/x/opencode/other.db')).toBe('/x/opencode/other.db')
  })
})

describe("the session a process opened", () => {
  it('takes the first top-level session in its folder since it started; never a child or an older one', () => {
    const db = store1(':memory:')
    session(db, 'ses_old', '/w', 100)
    session(db, 'ses_other', '/elsewhere', 200)
    session(db, 'ses_mine', '/w', 300)
    session(db, 'ses_child', '/w', 250, 'ses_mine')
    session(db, 'ses_later', '/w', 400)
    expect(findOpencodeSession(db, '/w', 150)).toBe('ses_mine')
    expect(findOpencodeSession(db, '/w', 350)).toBe('ses_later')
    expect(findOpencodeSession(db, '/nowhere', 350)).toBe('ses_later')
    // two candidates outside the folder: no guess
    expect(findOpencodeSession(db, '/nowhere', 150)).toBeNull()
    expect(findOpencodeSession(db, '/w', 500)).toBeNull()
  })
})

describe('the rows', () => {
  it('adapts a 1.x store: the prompt from its text parts, each step with its model, tools (call ids) and output', () => {
    const db = store1(':memory:')
    session(db, SES, '/w', T)
    measuredRun(db)
    expect(storeFlavor(db)).toBe('v1')
    const rows = opencodeRows(db, SES)
    expect(rows.map((r) => [r.id, r.seq, r.type])).toEqual([['msg_u', 0, 'user'], ['msg_a1', 1, 'assistant'], ['msg_a2', 2, 'assistant']])
    expect(rows[0]!.data['text']).toBe('Write PONG into pong.txt, then echo done.')
    expect(rows[1]!.data['modelID']).toBe('qwen3.8-flash-next')
    const content = rows[1]!.data['content'] as Record<string, any>[]
    expect(content.map((c) => [c['type'], c['name'], c['id']])).toEqual([['tool', 'write', 'call_w'], ['tool', 'bash', 'call_b']])
    expect(content[1]!['state']['content']).toEqual([{ type: 'text', text: 'done\n' }])
  })
  it("adapts an error and an abort as Ovis's adaptMessageError1 does", () => {
    const failed = adaptMessage1({ role: 'assistant', time: { created: 1 }, error: { name: 'APIError', data: { message: 'boom' } } }, [])
    expect(failed?.data['error']).toEqual({ type: 'APIError', message: 'boom' })
    const aborted = adaptMessage1({ role: 'assistant', time: { created: 1 }, error: { name: 'MessageAbortedError' } }, [])
    expect(aborted?.data['error']).toEqual({ type: 'aborted', message: '' })
    expect(adaptMessage1({ role: 'system' }, [])).toBeNull()
  })
  it('reads a 2.x store by seq, as it is', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE session_v2 (id TEXT, parent_id TEXT, directory TEXT, time_created INTEGER);
      CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);`)
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, 0, 0, ?)').run('msg_b', SES, 'assistant', 2, '{"finish":"stop"}')
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, 0, 0, ?)').run('msg_a', SES, 'user', 1, '{"text":"hi"}')
    expect(storeFlavor(db)).toBe('v2')
    expect(opencodeRows(db, SES)).toEqual([
      { id: 'msg_a', seq: 1, type: 'user', data: { text: 'hi' } },
      { id: 'msg_b', seq: 2, type: 'assistant', data: { finish: 'stop' } },
    ])
  })
})

describe('the export the follower tails', () => {
  it("appends each changed snapshot; holds a prompt until its text; decodes to the run's two turns' events", () => {
    const r = root()
    const path = join(r, 'opencode.db')
    const db = store1(path)
    session(db, SES, '/w', T)
    message(db, 'msg_u', T, { role: 'user', time: { created: T } })
    const ex = new OpencodeExport(path, SES, { dir: join(r, 'exports') })
    expect(ex.pass()).toBe(0) // the prompt has no text part yet
    part(db, 'prt_u1', 'msg_u', T + 18, { type: 'text', text: 'Write PONG into pong.txt, then echo done.' })
    // the first step, streaming: no completed time yet
    message(db, 'msg_a1', T + 1398, { role: 'assistant', modelID: 'qwen3.8-flash-next', time: { created: T + 1398 } })
    expect(ex.pass()).toBe(2)
    expect(ex.pass()).toBe(0) // nothing changed
    measuredRun(db) // the same rows, now settled, and the answer
    expect(ex.pass()).toBe(2) // msg_a1's settled snapshot and msg_a2 (msg_u is unchanged)
    const lines = readFileSync(ex.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { id: string })
    expect(lines.map((l) => l.id)).toEqual(['msg_u', 'msg_a1', 'msg_a1', 'msg_a2'])
    const events = decodeFile(ex.file)
    expect(events.map((e) => e.type)).toEqual([
      'turn/start', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'tool/call', 'tool/result',
      'assistant/message', 'turn/end',
    ])
    expect((statSync(ex.file).mode & 0o777).toString(8)).toBe('600')
    ex.stop()
  })
  it('starts a fresh file (a new inode) for a session exported before', () => {
    const r = root()
    const path = join(r, 'opencode.db')
    const db = store1(path)
    session(db, SES, '/w', T)
    measuredRun(db)
    const a = new OpencodeExport(path, SES, { dir: join(r, 'exports') })
    a.pass()
    const ino = statSync(a.file).ino
    a.stop()
    const b = new OpencodeExport(path, SES, { dir: join(r, 'exports') })
    expect(b.file).toBe(a.file)
    expect(statSync(b.file).ino).not.toBe(ino)
    expect(readFileSync(b.file, 'utf8')).toBe('')
    b.stop()
  })
})

describe('locate', () => {
  it("binds from the labels a binding wrote (floor.chat.session, floor.chat.config)", async () => {
    const r = root()
    const path = join(r, 'opencode', 'opencode.db')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(r, 'opencode'))
    const db = store1(path)
    session(db, SES, '/w', T)
    measuredRun(db)
    const ref = await locateOpencode({ worker: 'w', id: 't1', labels: { 'floor.chat.session': SES, 'floor.chat.config': join(r, 'opencode') } })
    expect(ref).toMatchObject({ harness: 'opencode', sessionId: SES, configDir: join(r, 'opencode') })
    expect(ref!.path.startsWith(join(process.env['AGENCY_CHAT_EXPORT_DIR']!, 'opencode') + '/')).toBe(true)
    expect(decodeFile(ref!.path).filter((e) => e.type === 'turn/end')).toHaveLength(1)
  })
  it("binds a running process from its environment's store and the session it opened in its folder", async () => {
    const r = root()
    const data = join(r, 'data')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(data, 'opencode'), { recursive: true })
    const path = join(data, 'opencode', 'opencode.db')
    const db = store1(path)
    const child = spawn('sleep', ['30'], { cwd: r, env: { PATH: process.env.PATH ?? '', XDG_DATA_HOME: data }, stdio: 'ignore' })
    try {
      await new Promise((ok) => child.once('spawn', ok))
      session(db, 'ses_before', r, Date.now() - 60_000)
      session(db, SES, r, Date.now())
      measuredRun(db)
      const ref = await opencodeReader.locate({ worker: 'w', id: 't1', pid: child.pid!, cwd: r, argv: ['opencode', 'run', 'x'] })
      expect(ref).toMatchObject({ harness: 'opencode', sessionId: SES, configDir: join(data, 'opencode') })
      expect(opencodeReader.detect({ worker: 'w', id: 't1', argv: ['/etc/profiles/per-user/tom/bin/opencode', 'run'] })).toBe(true)
      // read-only: the store is never written through a locate
      const store = openOpencodeStore(path)
      expect(store.prepare('SELECT count(*) AS n FROM session').get()).toEqual({ n: 2 })
      store.close()
    } finally {
      child.kill()
    }
  })
  it('answers undefined with no store or no session yet', async () => {
    const r = root()
    expect(await locateOpencode({ worker: 'w', id: 't1', labels: { 'floor.chat.session': SES, 'floor.chat.config': r } })).toBeUndefined()
    expect(await locateOpencode({ worker: 'w', id: 't1' })).toBeUndefined()
  })
})
