// `GET /api/floor/events`: the `event` table as a Server-Sent Events stream, the web twin of the control socket's
// `events.watch`. Each row is one message (`id:` its `seq`, `data:` the row as JSON). `?after=<seq>` resumes after a row;
// without it the stream starts at the newest row, so it carries only what happens from now on. It ends when the client goes,
// when the route's ceiling evicts it, when the web plugin is disposed or when the floor stops.
import { once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { json, type PluginRouteIo } from '@factory-floor/webserver/route'
import type { WebFloor } from './floor.ts'

export interface EventStreamOptions {
  /** How often the stream reads new rows, in milliseconds. */
  pollMs: number
  /** A comment line after this many milliseconds without a row, so proxies and the tunnel keep the connection. */
  keepaliveMs: number
  /** The most rows one read takes; a full read is followed at once by the next. */
  batch: number
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** Where the stream starts: after the row `?after` names, else after the newest row. Undefined for a malformed `after`. */
export function startAfter(floor: Pick<WebFloor, 'store'>, url: URL): number | undefined {
  const raw = url.searchParams.get('after')
  if (raw === null) return floor.store.read.recentEvents(1)[0]?.seq ?? 0
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined
}

/**
 * Streams event rows to `res` until `stop` aborts (the route's own signal fused with the plugin's and the floor's lifetimes).
 * The route wrapper ends the response when this returns.
 */
export async function streamEvents(res: ServerResponse, io: PluginRouteIo, floor: Pick<WebFloor, 'store'>, stop: AbortSignal,
  options: EventStreamOptions): Promise<void> {
  let cursor = startAfter(floor, io.url)
  if (cursor === undefined) {
    json(res, 400, { error: 'invalid_params', message: 'after must be a non-negative integer event seq' })
    return
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-accel-buffering': 'no',
  })
  res.flushHeaders()
  const write = async (chunk: string): Promise<void> => {
    if (res.write(chunk) || stop.aborted) return
    await Promise.race([once(res, 'drain'), pause(options.keepaliveMs, stop)])
  }
  await write(`retry: ${String(Math.max(1000, options.pollMs * 2))}\n\n`)
  let quietSince = Date.now()
  while (!stop.aborted) {
    const rows = floor.store.read.events({ after: cursor, limit: options.batch })
    for (const row of rows) {
      if (stop.aborted) return
      await write(`id: ${String(row.seq)}\ndata: ${JSON.stringify(row)}\n\n`)
      cursor = row.seq
    }
    if (rows.length > 0) quietSince = Date.now()
    else if (Date.now() - quietSince >= options.keepaliveMs) { await write(': keepalive\n\n'); quietSince = Date.now() }
    if (rows.length < options.batch) await pause(options.pollMs, stop)
  }
}
