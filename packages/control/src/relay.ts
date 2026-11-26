// The relay frames (plan P2 F31): the floor's workers as one row each, sent as NDJSON `snapshot`, `upsert` and `remove`
// frames with an `epoch` and a `seq`. The frame protocol is the one Imagine's session catalogue reads over SSH from
// `<relay> --watch` (agency-agency/imagine@4ad7578 `src/imagine/SessionCatalogue.ts`, `receiveCatalogue`; a concept row in
// `LINEAGE.md`, no code taken). Its rules, which a frame here never breaks:
// - `epoch` and every `sessionId` match `[\w-]{1,128}`; `seq` and every count are whole numbers.
// - A `snapshot` carries every row, keyed by its `sessionId`, each with `revision <= seq` and `attentionRevision <= revision`.
// - Each later frame has the next `seq`; an `upsert` row has `revision === seq`. A gap or a stale frame makes the reader
//   throw the catalogue away and spawn the relay again for a fresh snapshot.
// - Unknown row fields are dropped by the reader, so a row also carries the floor's own facts (worker, role, ticket...).
// The feed only orders and numbers rows; what a row says is `handlers/relay.ts`'s.
import { randomBytes } from 'node:crypto'

/** The frame protocol version every frame names. */
export const RELAY_VERSION = 1
/**
 * The most rows a snapshot carries. The reader takes 4096; a frame is one control line (`MAX_LINE_BYTES`, 1 MiB), and a
 * row is at most about 800 bytes, so 1000 rows keep a snapshot one line.
 */
export const RELAY_MAX_ROWS = 1000
/** The longest title and question text a row carries. */
export const RELAY_TEXT_MAX = 200

/** A row's state as the reader's rail shows it: the first five ask for a look once they are new. */
export const RELAY_STATUSES = ['working', 'needs-approval', 'needs-answer', 'finished', 'failed', 'idle'] as const
export type RelayStatus = (typeof RELAY_STATUSES)[number]

/** What a row says of one worker, before the feed numbers it. */
export interface RelayFacts {
  /** The worker's name in the reader's alphabet (`sessionIdOf`). */
  sessionId: string
  /** The Ticket's title, else the worker's name. */
  title: string
  status: RelayStatus
  /** Permission prompts the worker waits on. */
  pendingApprovals: number
  /** Questions that wait for a person: an open Ticket question, a blocked report, a harness question, nudges used up. */
  pendingQuestions: number
  // The floor's own facts; the reader ignores them.
  /** The hc terminal name, which `agency ps`, `agency attach` and `/chat/<worker>` take. */
  worker: string
  role: 'worker' | 'brain'
  /** The worker's state as `agency ps` shows it. */
  state: 'launching' | 'running' | 'idle' | 'blocked' | 'ended'
  recipe: string
  harness: string
  ticket?: string
  assignment?: string
  /** The latest report of this worker's Assignment, when it has one. */
  report?: string
  /** The OSC 7501 word hc shows for the live terminal. */
  word?: string
  /** Why it waits, by code: `permission`, `attention`, `blocked`, `question`, `auth`, `nudgesExhausted`. */
  why: string[]
  /** The open question of its Ticket, cut to `RELAY_TEXT_MAX`. */
  question?: string
}

/** One row as a frame carries it: its facts, numbered by the feed. */
export interface RelayRow extends RelayFacts {
  /** The `seq` of the frame that last changed the row. */
  revision: number
  /** The `seq` of the frame that last changed its status or its counts: the reader's "new" badge compares it. */
  attentionRevision: number
  /** When the row last changed, in milliseconds since the epoch. */
  updatedAt: number
}

export interface RelaySnapshot { version: typeof RELAY_VERSION; type: 'snapshot'; epoch: string; seq: number; sessions: Record<string, RelayRow> }
export interface RelayUpsert { version: typeof RELAY_VERSION; type: 'upsert'; epoch: string; seq: number; session: RelayRow }
export interface RelayRemove { version: typeof RELAY_VERSION; type: 'remove'; epoch: string; seq: number; sessionId: string }
/** One `events.watch` notification of a `{frames: 'relay'}` watch, and one line of `agency relay`. */
export type RelayFrame = RelaySnapshot | RelayUpsert | RelayRemove

/** The answer to `events.watch {frames: 'relay'}`; the snapshot follows it as the first notification. */
export interface RelayWatchResult { frames: 'relay'; version: typeof RELAY_VERSION; epoch: string }

const READER_ID = /^[\w-]{1,128}$/

/**
 * A worker name in the reader's alphabet: hc names may hold `.`, which the reader refuses, so each `.` becomes `_`. The
 * row's `worker` keeps the name itself.
 */
export function sessionIdOf(worker: string): string {
  const id = worker.replace(/[^\w-]/g, '_').slice(0, 128)
  return READER_ID.test(id) ? id : 'worker'
}

/** `text` on one line, cut to `RELAY_TEXT_MAX` characters. */
export function relayText(text: string): string {
  const line = text.replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
  return line.length > RELAY_TEXT_MAX ? `${line.slice(0, RELAY_TEXT_MAX - 1)}…` : line
}

/** A new epoch: the time it began and 12 random hex digits, in the reader's alphabet. */
export function newEpoch(now: number = Date.now()): string {
  return `${now.toString(36)}-${randomBytes(6).toString('hex')}`
}

/** The facts that make a row differ, without the feed's numbers. */
const keyOf = (facts: RelayFacts): string => JSON.stringify(facts, Object.keys(facts).sort())
const attentionKeyOf = (facts: RelayFacts): string => `${facts.status}/${facts.pendingApprovals}/${facts.pendingQuestions}`

/**
 * The relay feed of one floor process: one epoch, one `seq` that only grows, the rows as they stand. `update` brings the
 * rows to a new set of facts and returns the frames that say so, each with the next `seq`; every watcher gets every frame,
 * so each one's `seq` runs on without a gap from the snapshot it started with.
 */
export class RelayFeed {
  readonly epoch: string
  private last = 0
  private readonly rows = new Map<string, { row: RelayRow; key: string; attention: string }>()
  private readonly now: () => number

  constructor(options: { epoch?: string; now?: () => number } = {}) {
    this.now = options.now ?? Date.now
    this.epoch = options.epoch ?? newEpoch(this.now())
    if (!READER_ID.test(this.epoch)) throw new RangeError(`relay epoch ${JSON.stringify(this.epoch)} is not 1-128 of [A-Za-z0-9_-]`)
  }

  /** The `seq` of the last frame. */
  get seq(): number {
    return this.last
  }

  /**
   * Brings the rows to `facts`: an upsert for each new or changed row, in the order given, then a remove for each row
   * whose worker is no longer there. A second row with a `sessionId` already seen is left out. Past `RELAY_MAX_ROWS` rows
   * the rest are left out too.
   */
  update(facts: readonly RelayFacts[]): RelayFrame[] {
    const frames: RelayFrame[] = []
    const present = new Set<string>()
    for (const item of facts) {
      if (present.has(item.sessionId) || present.size >= RELAY_MAX_ROWS) continue
      present.add(item.sessionId)
      const before = this.rows.get(item.sessionId)
      const key = keyOf(item)
      if (before?.key === key) continue
      const seq = ++this.last
      const attention = attentionKeyOf(item)
      const row: RelayRow = { ...item, revision: seq, attentionRevision: before && before.attention === attention ? before.row.attentionRevision : seq,
        updatedAt: this.now() }
      this.rows.set(item.sessionId, { row, key, attention })
      frames.push({ version: RELAY_VERSION, type: 'upsert', epoch: this.epoch, seq, session: row })
    }
    for (const sessionId of [...this.rows.keys()]) {
      if (present.has(sessionId)) continue
      this.rows.delete(sessionId)
      frames.push({ version: RELAY_VERSION, type: 'remove', epoch: this.epoch, seq: ++this.last, sessionId })
    }
    return frames
  }

  /** Every row as it stands, at the current `seq`. */
  snapshot(): RelaySnapshot {
    const sessions: Record<string, RelayRow> = {}
    for (const [id, { row }] of this.rows) sessions[id] = row
    return { version: RELAY_VERSION, type: 'snapshot', epoch: this.epoch, seq: this.last, sessions }
  }
}
