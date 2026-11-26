// GET /chat/api/events (plan P3 C13): the index's one SSE stream. `event: ready` first, then one `data:` line per
// WorkersEvent: every card (`workers`) on each connection, then each changed card and each worker gone. A ChatApi
// without followWorkers (a fixture) is polled: the whole list again whenever it differs, every pollMs.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChatApi, WorkersEvent } from '@factory-floor/chat-model/api'
import { HEARTBEAT_MS } from './sse.ts'

const QUEUE_MAX = 4 * 1024 * 1024
export const INDEX_POLL_MS = 2_000

export function formatWorkersEvent(ev: WorkersEvent): string {
  return `data: ${JSON.stringify(ev)}\n\n`
}

/** Opens the stream. Synchronous, so the disconnect listener is in place before any event can be written. */
export function openWorkersStream(
  api: ChatApi,
  req: IncomingMessage,
  res: ServerResponse,
  opts: { heartbeatMs?: number; pollMs?: number; log?: (msg: string) => void } = {},
): void {
  let closed = false
  let unsubscribe: (() => void) | undefined
  const timers: ReturnType<typeof setInterval>[] = []
  const close = (): void => {
    if (closed) return
    closed = true
    for (const t of timers) clearInterval(t)
    try {
      unsubscribe?.()
    } catch (err) {
      opts.log?.(`chat-web: index unsubscribe threw: ${String(err)}`)
    }
    unsubscribe = undefined
  }
  res.on('close', close)
  void req

  const write = (chunk: string): void => {
    if (closed) return
    res.write(chunk)
    if (res.writableLength > QUEUE_MAX) {
      opts.log?.('chat-web: index events: the browser stopped reading; closing')
      close()
      res.destroy()
    }
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-content-type-options': 'nosniff',
  })
  write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ index: true })}\n\n`)

  try {
    if (typeof api.followWorkers === 'function') {
      const off = api.followWorkers((ev) => write(formatWorkersEvent(ev)))
      if (closed) {
        off()
        return
      }
      unsubscribe = off
    } else {
      let last = ''
      const poll = (): void => {
        const workers = api.workers()
        const text = JSON.stringify(workers)
        if (text === last) return
        last = text
        write(formatWorkersEvent({ type: 'workers', workers }))
      }
      poll()
      timers.push(setInterval(() => {
        try {
          poll()
        } catch (err) {
          opts.log?.(`chat-web: index poll threw: ${String(err)}`)
        }
      }, opts.pollMs ?? INDEX_POLL_MS))
    }
  } catch (err) {
    opts.log?.(`chat-web: index follow threw: ${String(err)}`)
    write(`event: error\ndata: ${JSON.stringify({ error: 'follow_failed' })}\n\n`)
    close()
    res.end()
    return
  }
  timers.push(setInterval(() => write(': hb\n\n'), opts.heartbeatMs ?? HEARTBEAT_MS))
}
