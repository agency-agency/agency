// Derived from devswha/ovis@741a7f1d (MIT), server/opencode.ts
// Ported: opencodeDatabasePath, storeFlavor, the 1.x load (loadSession1) and adaptMessage1, restated as rows of the
// decoder's row stream and read with node:sqlite; the adapter also carries the step's modelID and each tool's callID.
// New here: the session lookup by folder and process start, and the exporter that writes the row stream.
/**
 * opencode's store, read-only. opencode keeps its sessions in one SQLite file, `$XDG_DATA_HOME/opencode/opencode.db`
 * (or `OPENCODE_DB`). A 2.x store has `session_v2` and `session_message` rows (id, seq, type, data); a 1.x store
 * (1.19.6, measured by I3 on 26 Nov 2026: `session_message` exists and stays empty) keeps one `message` row and
 * several `part` rows per step, ordered by (time_created, id).
 *
 * The chat follower tails a file. So a bound session gets an EXPORT: an NDJSON file outside the store, one row
 * snapshot per line in the decoder's shape (`{"id","seq","type","data"}`), appended each time a row's snapshot
 * changes (the decoder takes a repeated id as a later snapshot). A user row is exported once it has its text or a
 * file: opencode writes the message before its parts. Nothing is ever written in opencode's store.
 */
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** One row of the decoder's row stream. */
export interface OpencodeRow {
  id: string
  seq: number
  type: string
  data: Record<string, unknown>
}

export type StoreFlavor = 'v2' | 'v1' | 'unknown'

type Row = Record<string, unknown>
const record = (value: unknown): Row => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {})
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value : null)

function parseData(data: unknown): Row {
  if (typeof data !== 'string') return {}
  try { return record(JSON.parse(data)) } catch { return {} }
}

/** Where opencode keeps its store in an environment: `OPENCODE_DB` (resolved in the data folder), else opencode.db there. */
export function opencodeDatabasePath(env: Record<string, string | undefined>, home: string = homedir()): string | null {
  const named = env['OPENCODE_DB']
  if (named === ':memory:') return null
  const data = join(env['XDG_DATA_HOME'] || join(env['HOME'] || home, '.local', 'share'), 'opencode')
  return named ? resolve(data, named) : join(data, 'opencode.db')
}

/** The floor.chat.config value of a store: its folder when the file is opencode.db, else the file itself. */
export function opencodeConfigOf(db: string): string {
  return basename(db) === 'opencode.db' ? dirname(db) : db
}

/** The store a floor.chat.config label names (opencodeConfigOf's inverse). */
export function opencodeDatabaseOf(config: string): string {
  return config.endsWith('.db') ? config : join(config, 'opencode.db')
}

export function openOpencodeStore(path: string): DatabaseSync {
  return new DatabaseSync(path, { readOnly: true })
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
}

export function storeFlavor(db: DatabaseSync): StoreFlavor {
  if (hasTable(db, 'session_v2')) return 'v2'
  if (hasTable(db, 'session') && hasTable(db, 'message') && hasTable(db, 'part')) return 'v1'
  return 'unknown'
}

/**
 * The top-level session a process opened: the first one created at or after `sinceMs` in `directory`; when none is in
 * that folder, the only top-level one created since then. null when there is none, or more than one and none in the
 * folder (never a guess between two).
 */
export function findOpencodeSession(db: DatabaseSync, directory: string | undefined, sinceMs: number): string | null {
  const table = hasTable(db, 'session') ? 'session' : hasTable(db, 'session_v2') ? 'session_v2' : null
  if (table === null) return null
  let rows: { id: unknown; directory: unknown }[]
  try {
    rows = db.prepare(`SELECT id, directory FROM ${table} WHERE parent_id IS NULL AND time_created >= ? ORDER BY time_created, id`)
      .all(sinceMs) as { id: unknown; directory: unknown }[]
  } catch {
    return null
  }
  const ids = rows.filter((r) => typeof r.id === 'string')
  if (directory !== undefined) {
    const here = ids.find((r) => r.directory === directory || r.directory === resolve(directory))
    if (here) return here.id as string
  }
  return ids.length === 1 ? (ids[0]!.id as string) : null
}

function adaptMessageError1(value: unknown): Row | undefined {
  const error = record(value)
  if (Object.keys(error).length === 0) return undefined
  const name = typeof error['name'] === 'string' ? error['name'] : ''
  const message = text(record(error['data'])['message']) ?? text(error['message'])
  return { type: /abort/i.test(name) ? 'aborted' : name || 'error', message: message ?? '' }
}

const adaptToolError1 = (value: unknown): unknown => (typeof value === 'string' && value.length > 0 ? { message: value } : value)

/** One 1.x message and its parts as a 2.x row's type and data; null for a role the decoder has no rule for. */
export function adaptMessage1(message: Row, parts: readonly Row[]): { type: string; data: Row } | null {
  const role = message['role']
  if (role === 'user') {
    const prompt = parts.filter((p) => p['type'] === 'text' && typeof p['text'] === 'string')
      .map((p) => p['text'] as string).join('\n')
    // a picture pasted in the prompt is a `file` part: its 1.x `url` is the 2.x `uri`
    const files = parts.filter((p) => p['type'] === 'file' && typeof p['url'] === 'string').map((p) => ({ type: 'file', uri: p['url'], mime: p['mime'] }))
    return { type: 'user', data: { time: message['time'], text: prompt, files, skills: [] } }
  }
  if (role !== 'assistant') return null
  const content: Row[] = []
  for (const part of parts) {
    if (part['type'] === 'text' && typeof part['text'] === 'string') content.push({ type: 'text', text: part['text'] })
    else if (part['type'] === 'reasoning' && typeof part['text'] === 'string') content.push({ type: 'reasoning', text: part['text'] })
    else if (part['type'] === 'tool' && typeof part['tool'] === 'string') {
      const state = record(part['state'])
      const metadata = record(state['metadata'])
      const printed = typeof state['output'] === 'string' && state['output'].length > 0 ? state['output'] : typeof metadata['output'] === 'string' ? metadata['output'] : ''
      const result: Row[] = printed.length === 0 ? [] : [{ type: 'text', text: printed }]
      for (const value of (Array.isArray(state['attachments']) ? state['attachments'] : []).map(record)) {
        if (value['type'] === 'file') result.push({ type: 'file', uri: value['url'], mime: value['mime'] })
      }
      content.push({
        type: 'tool', name: part['tool'], ...(typeof part['callID'] === 'string' ? { id: part['callID'] } : {}),
        state: { status: state['status'], input: state['input'], content: result, error: adaptToolError1(state['error']), metadata: state['metadata'] },
      })
    }
  }
  const error = adaptMessageError1(message['error'])
  return {
    type: 'assistant',
    data: {
      time: message['time'], content,
      ...(typeof message['modelID'] === 'string' ? { modelID: message['modelID'] } : {}),
      ...(message['finish'] !== undefined ? { finish: message['finish'] } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(message['tokens'] !== undefined ? { tokens: message['tokens'] } : {}),
    },
  }
}

/** Every row of one session, in the decoder's order: 2.x rows by seq; 1.x messages by (time_created, id), adapted. */
export function opencodeRows(db: DatabaseSync, sessionId: string, flavor: StoreFlavor = storeFlavor(db)): OpencodeRow[] {
  if (flavor === 'v2') {
    return (db.prepare('SELECT id, seq, type, data FROM session_message WHERE session_id = ? ORDER BY seq').all(sessionId) as Row[])
      .filter((r) => typeof r['id'] === 'string' && typeof r['type'] === 'string')
      .map((r) => ({ id: r['id'] as string, seq: Number(r['seq']), type: r['type'] as string, data: parseData(r['data']) }))
  }
  if (flavor !== 'v1') return []
  const parts = new Map<string, Row[]>()
  for (const row of db.prepare('SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id').all(sessionId) as Row[]) {
    const id = String(row['message_id'])
    const list = parts.get(id) ?? []
    list.push(parseData(row['data']))
    parts.set(id, list)
  }
  const rows: OpencodeRow[] = []
  let seq = 0
  for (const row of db.prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id').all(sessionId) as Row[]) {
    const id = String(row['id'])
    const adapted = adaptMessage1(parseData(row['data']), parts.get(id) ?? [])
    if (adapted !== null) rows.push({ id, seq, type: adapted.type, data: adapted.data })
    seq += 1
  }
  return rows
}

/** What changes whenever a session's rows do (counts and newest update times). */
function signature(db: DatabaseSync, sessionId: string, flavor: StoreFlavor): string {
  const sql = flavor === 'v2'
    ? 'SELECT count(*) AS a, max(seq) AS b, max(time_updated) AS c, 0 AS d FROM session_message WHERE session_id = ?1'
    : 'SELECT (SELECT count(*) FROM message WHERE session_id = ?1) AS a, (SELECT max(time_updated) FROM message WHERE session_id = ?1) AS b, (SELECT count(*) FROM part WHERE session_id = ?1) AS c, (SELECT max(time_updated) FROM part WHERE session_id = ?1) AS d'
  const r = db.prepare(sql).get(sessionId) as Row | undefined
  return r === undefined ? '' : `${String(r['a'])}:${String(r['b'])}:${String(r['c'])}:${String(r['d'])}`
}

/** A user row is ready once it has its text or a file (opencode writes the message before its parts). */
function ready(row: OpencodeRow): boolean {
  if (row.type !== 'user') return true
  return text(row.data['text']) !== null || (Array.isArray(row.data['files']) && row.data['files'].length > 0)
}

/** Where exports go: AGENCY_CHAT_EXPORT_DIR, else `<tmpdir>/agency-chat-<uid>/opencode` (0700). Never in a store. */
export function opencodeExportDir(env: Record<string, string | undefined> = process.env): string {
  const base = env['AGENCY_CHAT_EXPORT_DIR'] || join(tmpdir(), `agency-chat-${process.getuid?.() ?? 'u'}`)
  return join(base, 'opencode')
}

export interface OpencodeExportOptions {
  /** How often the store is looked at (500 ms, the follower's own poll). */
  pollMs?: number
  /** Whether the opencode process still runs; once it does not, two more looks, then the export stops. */
  alive?: () => boolean
  dir?: string
  log?: (line: string) => void
}

/** One session's export: the NDJSON file the follower tails, kept current by a poll of the store. */
export class OpencodeExport {
  readonly file: string
  readonly dbPath: string
  readonly sessionId: string
  readonly opts: OpencodeExportOptions
  #db: DatabaseSync | null = null
  #flavor: StoreFlavor = 'unknown'
  #seen = new Map<string, string>()
  #sig = ''
  #timer: ReturnType<typeof setInterval> | null = null
  #after = 0
  #stopped = false

  constructor(dbPath: string, sessionId: string, opts: OpencodeExportOptions = {}) {
    this.dbPath = dbPath
    this.sessionId = sessionId
    this.opts = opts
    const dir = opts.dir ?? opencodeExportDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tag = createHash('sha256').update(dbPath).digest('hex').slice(0, 12)
    this.file = join(dir, `${tag}-${sessionId}.ndjson`)
    // a fresh file (a new inode): a follower of an older export of the same session starts over
    const fresh = `${this.file}.${process.pid}.new`
    writeFileSync(fresh, '', { mode: 0o600 })
    renameSync(fresh, this.file)
  }

  get stopped(): boolean { return this.#stopped }

  /** Looks at the store once and appends the changed row snapshots; the number of lines written. */
  pass(): number {
    if (!existsSync(this.dbPath)) return 0
    let db = this.#db
    const once = this.#stopped
    if (db === null) {
      db = openOpencodeStore(this.dbPath)
      this.#flavor = storeFlavor(db)
      if (!once) this.#db = db
    }
    try {
      const sig = signature(db, this.sessionId, this.#flavor)
      if (sig === this.#sig) return 0
      this.#sig = sig
      const lines: string[] = []
      for (const row of opencodeRows(db, this.sessionId, this.#flavor)) {
        if (!ready(row)) continue
        const line = JSON.stringify(row)
        if (this.#seen.get(row.id) === line) continue
        this.#seen.set(row.id, line)
        lines.push(line)
      }
      if (lines.length > 0) {
        const fd = openSync(this.file, 'a')
        try { writeSync(fd, lines.join('\n') + '\n') } finally { closeSync(fd) }
      }
      return lines.length
    } finally {
      if (once) db.close()
    }
  }

  start(): this {
    this.#safePass()
    if (this.#timer === null && !this.#stopped) {
      this.#timer = setInterval(() => this.#tick(), this.opts.pollMs ?? 500)
      this.#timer.unref?.()
    }
    return this
  }

  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer)
    this.#timer = null
    this.#stopped = true
    try { this.#db?.close() } catch { /* already closed */ }
    this.#db = null
  }

  #tick(): void {
    this.#safePass()
    if (this.opts.alive !== undefined && !this.opts.alive()) {
      this.#after += 1
      if (this.#after > 2) this.stop()
    }
  }

  #safePass(): void {
    try { this.pass() } catch (error) {
      this.opts.log?.(`opencode export ${this.sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

const exportsByKey = new Map<string, OpencodeExport>()

/** The running export of a session, started on first use; a stopped one looks at the store once more. */
export function opencodeExportFor(dbPath: string, sessionId: string, opts: OpencodeExportOptions = {}): OpencodeExport {
  const key = `${dbPath}\0${sessionId}`
  const known = exportsByKey.get(key)
  if (known !== undefined && existsSync(known.file)) {
    if (known.stopped) known.pass()
    return known
  }
  const made = new OpencodeExport(dbPath, sessionId, opts).start()
  exportsByKey.set(key, made)
  return made
}

/** Stops every export (a service's close, and specs). */
export function stopOpencodeExports(): void {
  for (const e of exportsByKey.values()) e.stop()
  exportsByKey.clear()
}

/** A process's environment as name -> value; null when /proc does not say. Values are never logged. */
export async function processEnv(pid: number): Promise<Record<string, string> | null> {
  try {
    const out: Record<string, string> = {}
    for (const entry of (await readFile(`/proc/${pid}/environ`, 'utf8')).split('\0')) {
      const at = entry.indexOf('=')
      if (at > 0) out[entry.slice(0, at)] = entry.slice(at + 1)
    }
    return out
  } catch {
    return null
  }
}

/** When a process started, in ms since the epoch (procfs starttime at USER_HZ 100 plus btime; ±1 s); null if unknown. */
export async function processStartMs(pid: number): Promise<number | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
    const btime = Number(/^btime (\d+)$/m.exec(await readFile('/proc/stat', 'utf8'))?.[1])
    return Number.isFinite(ticks) && Number.isFinite(btime) ? btime * 1000 + ticks * 10 : null
  } catch {
    return null
  }
}
