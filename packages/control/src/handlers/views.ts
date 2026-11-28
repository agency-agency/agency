// `view` (a named SQL query, `views-sql.ts`) and `events.watch`: the event log as a stream of notifications, or with
// `{frames: 'relay'}` the workers as relay frames (`./relay.ts`, F31).
import { z } from 'zod'
import { isViewName, runView, viewDescription, viewSql, VIEW_MAX_LIMIT, VIEW_NAMES } from '@factory-floor/floor/views-sql'
import { ControlError } from '@agency/rpc'
import type { EventNotification, ViewAnswer } from '../protocol.ts'
import type { HandlerDeps } from './port.ts'
import { relayWatch } from './relay.ts'
import { parse, type ControlHandler } from './router.ts'

const ViewSchema = z.object({ name: z.string().min(1), sql: z.boolean().optional(), limit: z.number().int().min(1).max(VIEW_MAX_LIMIT).optional() }).strict()
const WatchSchema = z.object({ since: z.number().int().min(0).optional(), frames: z.literal('relay').optional() }).strict()
/** Event rows one poll of `events.watch` sends at most; the next poll sends the rest. */
const WATCH_BATCH = 500

interface EventRow { seq: number; at: string; type: string; ticket: string | null; thread: string | null; run: string | null; value: string }

export function viewHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { store } = deps.floor
  const relay = relayWatch(deps)
  return {
    view: (params): ViewAnswer => {
      const { name, sql, limit } = parse(ViewSchema, params)
      if (!isViewName(name)) throw new ControlError('invalid_params', `no view ${name}`, { hint: `views: ${VIEW_NAMES.join(', ')}` })
      const description = viewDescription(name)
      // `sql: true` asks for the query only, as `agency view <name> --sql` prints it.
      if (sql) return { name, columns: [], rows: [], sql: viewSql(name), description }
      return { ...runView(store.db, name, { nudgeMax: deps.idleNudgeMax, ...limit ? { limit } : {} }, id => store.tickets.get(id)), description }
    },
    'events.watch': (params, call) => {
      const { since, frames } = parse(WatchSchema, params)
      if (frames === 'relay') {
        if (since !== undefined) throw new ControlError('invalid_params', 'since is for event rows; relay frames start with a snapshot')
        return relay(call)
      }
      let last = since ?? Number((store.db.prepare('SELECT IFNULL(MAX(seq), 0) AS seq FROM event').get() as { seq: number }).seq)
      const start = last
      const read = store.db.prepare('SELECT seq, at, type, ticket, thread, run, value FROM event WHERE seq > ? ORDER BY seq LIMIT ?')
      /** One read of the rows after `last`. A read that fails is reported to `onError` and ends this watch, as the relay feed's does. */
      const poll = () => {
        if (call.signal.aborted) return
        try {
          for (const row of read.all(last, WATCH_BATCH) as unknown as EventRow[]) {
            const item: EventNotification = { seq: row.seq, at: row.at, type: row.type, ticket: row.ticket, thread: row.thread, run: row.run,
              data: JSON.parse(row.value) as unknown }
            if (!call.connection.notify('events.watch', item)) { stop(); return }
            last = row.seq
          }
        } catch (error) {
          deps.onError?.(error, { method: 'events.watch', connection: 0 })
          stop()
          call.connection.close()
        }
      }
      const timer = setInterval(poll, deps.watchPollMs)
      const stop = () => { clearInterval(timer) }
      call.signal.addEventListener('abort', stop, { once: true })
      // The answer goes out first (an immediate runs after its write, as the relay's first frame does); the rows after `since`
      // follow as notifications.
      const first = setImmediate(poll)
      call.signal.addEventListener('abort', () => { clearImmediate(first) }, { once: true })
      return { since: start }
    },
  }
}
