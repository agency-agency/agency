// The floor's named views (plan P2 F12, S4 §5): a view is one SQL query over the Store, which `agency view <name>` runs and
// `--sql` prints (OpenRig's "a view is a named SQL query", concept only). Field paths follow `@factory-floor/core`'s model:
// `Ticket.assignments[].{id, state, startedAt, report.{state, summary, at}}`, `Ticket.attention.question`,
// `Decision.{kind, at, reason[].code, audit, dismissed}`, and the kv `hc-binding:<assignment>` record. `needs-me` has a
// TS half: SQL cannot tell whether a person wrote to a Ticket after its blocked or failed report (`waitsForPerson`).
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { waitsForPerson, type Ticket } from '@factory-floor/core'
import { KV } from '@factory-floor/store'
import { DEFAULT_TUNABLES } from './executor/recipes.ts'
import { MAILBOX } from './mailbox.ts'

/** The built-in views, in the order `agency view` lists them. */
export const VIEW_NAMES = ['needs-me', 'running', 'parked', 'held', 'recent'] as const
export type ViewName = (typeof VIEW_NAMES)[number]

/** What a view's parameters default to: the executor's idle-nudge ladder, a day of Decisions, fifty events. */
export const VIEW_DEFAULTS = { nudgeMax: DEFAULT_TUNABLES.idleNudgeMax, sinceMs: 24 * 3_600_000, limit: 50 }
/** The most rows a view returns. */
export const VIEW_MAX_LIMIT = 1000

/**
 * The `idleNudgeMax` of a floor's executor (the hc executor's `tunables`), else the view default: what `needs-me` counts
 * nudges against when a row sets no value of its own, so the control socket, the web API and `runtime.needsMe()` agree.
 */
export function executorNudgeMax(executor: unknown): number {
  const tunables = (executor as { tunables?: { idleNudgeMax?: unknown } } | null | undefined)?.tunables
  return typeof tunables?.idleNudgeMax === 'number' ? tunables.idleNudgeMax : VIEW_DEFAULTS.nudgeMax
}

export interface ViewOptions {
  /** Idle nudges a running worker may get before it needs its person (the executor's `idleNudgeMax`). */
  nudgeMax?: number
  /** How far back `held` looks, in milliseconds. */
  sinceMs?: number
  /** At most this many rows (`recent`, and the cap of every view). */
  limit?: number
  /** Milliseconds since the epoch; defaults to now. */
  now?: number
}

/** A view's result: its columns, its rows as arrays in column order, and the query that made them. */
export interface ViewResult { name: ViewName; columns: string[]; rows: unknown[][]; sql: string }

/** The latest Assignment's hc binding; the key prefix is the store's own constant, so `--sql` shows it spelled out. */
const BINDING = `LEFT JOIN kv b ON b.key = '${KV.hc.binding.prefix.replaceAll("'", "''")}' || (t.value ->> '$.assignments[#-1].id')`

/** The messages of the Ticket's latest Assignment that its worker has not acknowledged (`mailbox.ts`). */
const MAIL = `(SELECT COUNT(*) FROM kv m, json_each(m.value, '$.messages') j WHERE m.key = '${MAILBOX.prefix.replaceAll("'", "''")}' || t.id
  AND j.value ->> '$.assignment' = t.value ->> '$.assignments[#-1].id' AND j.value ->> '$.ackedAt' IS NULL)`

const SQL: Record<ViewName, { description: string; sql: string }> = {
  'needs-me': {
    description: 'Open Tickets that wait for a person (a question, a blocked or failed report, a blocked terminal, idle nudges used up, a message its worker has not acknowledged), newest first.',
    sql: `SELECT 'ticket' AS kind, t.id AS id, t.value ->> '$.title' AS title,
  t.value ->> '$.assignments[#-1].report.state' AS report, t.value ->> '$.attention.question' AS question,
  b.value ->> '$.name' AS worker,
  CASE WHEN b.value ->> '$.state' = 'running' THEN b.value ->> '$.lastStatus' END AS status,
  CASE WHEN b.value ->> '$.state' = 'running' AND b.value ->> '$.lastStatus' = 'blocked' THEN b.value ->> '$.lastAsk.msg' END AS ask,
  CASE WHEN b.value ->> '$.state' = 'running' THEN b.value ->> '$.nudges' END AS nudges,
  ${MAIL} AS mail,
  t.value ->> '$.updatedAt' AS at
FROM ticket t ${BINDING}
WHERE t.open = 1 AND (t.value -> '$.attention' IS NOT NULL OR ${MAIL} > 0
  OR t.value ->> '$.assignments[#-1].report.state' IN ('blocked', 'failed')
  OR (b.value ->> '$.state' = 'running'
    AND (b.value ->> '$.lastStatus' = 'blocked' OR CAST(b.value ->> '$.nudges' AS INTEGER) >= :nudgeMax)))
ORDER BY at DESC LIMIT :limit`,
  },
  running: {
    description: 'Open Tickets whose latest Assignment runs and has not parked, with its worker terminal and the status hc last showed, oldest start first.',
    sql: `SELECT t.id AS ticket, t.value ->> '$.title' AS title, t.value ->> '$.assignments[#-1].id' AS assignment,
  b.value ->> '$.name' AS worker, b.value ->> '$.address' AS address, b.value ->> '$.recipe' AS recipe,
  b.value ->> '$.lastStatus' AS status, t.value ->> '$.assignments[#-1].report.state' AS report,
  t.value ->> '$.assignments[#-1].startedAt' AS started
FROM ticket t ${BINDING}
WHERE t.open = 1 AND t.value ->> '$.assignments[#-1].state' = 'running'
  AND NOT (IFNULL(t.value ->> '$.assignments[#-1].report.state' IN ('ready', 'waiting') AND json_array_length(t.value, '$.undelivered') = 0, 0))
ORDER BY started LIMIT :limit`,
  },
  parked: {
    description: 'Open Tickets with nothing to deliver whose worker reported ready or waiting: they wait on a followed Thread or a person\'s answer. The Assignment stays running in core while its worker parks, so this reads the report, not the ticket\'s active column.',
    sql: `SELECT t.id AS ticket, t.value ->> '$.title' AS title, t.value ->> '$.assignments[#-1].report.state' AS report,
  t.value ->> '$.assignments[#-1].report.summary' AS summary, t.value ->> '$.assignments[#-1].report.at' AS at
FROM ticket t
WHERE t.open = 1 AND t.value ->> '$.assignments[#-1].state' <> 'pending'
  AND t.value ->> '$.assignments[#-1].report.state' IN ('ready', 'waiting') AND json_array_length(t.value, '$.undelivered') = 0
ORDER BY at DESC LIMIT :limit`,
  },
  held: {
    description: 'Requests that ended without a Ticket in the last day (ignored or unavailable, not dismissed), with the reason the rule recorded: why nothing was admitted.',
    sql: `SELECT d.id AS decision, d.thread AS thread, d.value ->> '$.kind' AS kind, COALESCE(d.value ->> '$.reason[0].values.text', d.value ->> '$.reason[0].code') AS reason,
  d.value ->> '$.triggerIds[0]' AS trigger, d.value ->> '$.at' AS at
FROM decision d
WHERE d.value ->> '$.kind' IN ('ignore', 'unavailable') AND d.value -> '$.dismissed' IS NULL AND d.value ->> '$.at' > :since
ORDER BY at DESC LIMIT :limit`,
  },
  recent: {
    description: 'The newest events of the event log.',
    sql: `SELECT seq, at, type, ticket, thread, run FROM event ORDER BY seq DESC LIMIT :limit`,
  },
}

export function isViewName(name: string): name is ViewName {
  return (VIEW_NAMES as readonly string[]).includes(name)
}

/** A view's query as `--sql` prints it. */
export const viewSql = (name: ViewName): string => SQL[name].sql
/** A view's one-line description. */
export const viewDescription = (name: ViewName): string => SQL[name].description

/** The named parameters a view's query reads. */
function parameters(options: ViewOptions): Record<string, SQLInputValue> {
  const now = options.now ?? Date.now()
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? VIEW_DEFAULTS.limit)), VIEW_MAX_LIMIT)
  return { nudgeMax: options.nudgeMax ?? VIEW_DEFAULTS.nudgeMax, since: new Date(now - (options.sinceMs ?? VIEW_DEFAULTS.sinceMs)).toISOString(), limit }
}

/** The named parameters `sql` mentions, so a query is never given one it does not declare (node:sqlite refuses those). */
function used(sql: string, all: Record<string, SQLInputValue>): Record<string, SQLInputValue> {
  return Object.fromEntries(Object.entries(all).filter(([name]) => sql.includes(`:${name}`)))
}

/**
 * Runs one view, read-only. `needs-me`'s TS half drops a Ticket whose only reason was a blocked or failed report that a
 * person has answered since (`waitsForPerson`), and adds the reasons as a `why` column.
 * @param tickets - Reads a Ticket by id, for the `needs-me` half.
 */
export function runView(db: DatabaseSync, name: ViewName, options: ViewOptions = {}, tickets?: (id: string) => Ticket | undefined): ViewResult {
  const sql = viewSql(name)
  const statement = db.prepare(sql)
  const columns = statement.columns().map(column => column.name)
  let rows = statement.all(used(sql, parameters(options))).map(row => columns.map(column => (row as Record<string, unknown>)[column] ?? null))
  if (name !== 'needs-me') return { name, columns, rows, sql }
  const at = (column: string) => columns.indexOf(column)
  const nudgeMax = options.nudgeMax ?? VIEW_DEFAULTS.nudgeMax
  rows = rows.flatMap(row => {
    const ticket = tickets?.(String(row[at('id')]))
    const why = [
      ...ticket && waitsForPerson(ticket) ? ['waitsForPerson'] : [],
      ...row[at('question')] !== null ? ['attention'] : [],
      ...row[at('status')] === 'blocked' ? ['blocked'] : [],
      ...Number(row[at('nudges')] ?? 0) >= nudgeMax ? ['nudgesExhausted'] : [],
      ...Number(row[at('mail')] ?? 0) > 0 ? ['mailWaiting'] : [],
    ]
    return why.length ? [[...row, why.join(',')]] : []
  })
  return { name, columns: [...columns, 'why'], rows, sql }
}
