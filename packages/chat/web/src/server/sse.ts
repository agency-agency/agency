// GET /chat/api/<worker>/events: one ChatApi.follow subscription per open stream. A conversation event carries the SSE
// id = its rev; the first message of every connection is `event: ready`, with `resync: true` when the browser came back
// with a Last-Event-ID (the client refetches the snapshot then). A comment line every heartbeatMs keeps proxies open.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ChatApi, ChatEvent } from '@factory-floor/chat-model/api'

export const HEARTBEAT_MS = 15_000
/** A browser that stops reading is cut off once this much is queued for it. */
const QUEUE_MAX = 4 * 1024 * 1024

export function formatEvent(ev: ChatEvent): string {
  const data = `data: ${JSON.stringify(ev)}\n\n`
  return ev.type === 'conversation' ? `id: ${ev.rev}\n${data}` : data
}

/**
 * Opens the stream. Synchronous on purpose: the disconnect listener is registered before anything can await, so a
 * browser that leaves at once never leaks a subscription.
 */
export function openEventStream(
  api: ChatApi,
  worker: string,
  req: IncomingMessage,
  res: ServerResponse,
  opts: { heartbeatMs?: number; log?: (msg: string) => void } = {},
): void {
  let closed = false
  let unsubscribe: (() => void) | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const close = (): void => {
    if (closed) return
    closed = true
    if (heartbeat !== undefined) clearInterval(heartbeat)
    try {
      unsubscribe?.()
    } catch (err) {
      opts.log?.(`chat-web: unsubscribe of ${worker} threw: ${String(err)}`)
    }
    unsubscribe = undefined
  }
  res.on('close', close)

  const write = (chunk: string): void => {
    if (closed) return
    res.write(chunk)
    if (res.writableLength > QUEUE_MAX) {
      opts.log?.(`chat-web: events for ${worker}: the browser stopped reading; closing`)
      close()
      res.destroy()
    }
  }

  const lastId = req.headers['last-event-id']
  const resync = typeof lastId === 'string' && lastId !== ''
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-content-type-options': 'nosniff',
  })
  write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ worker, resync, lastEventId: resync ? lastId : null })}\n\n`)

  let off: () => void
  try {
    off = api.follow(worker, (ev) => {
      write(formatEvent(ev))
      if (ev.type === 'gone') {
        close()
        res.end()
      }
    })
  } catch (err) {
    opts.log?.(`chat-web: follow ${worker} threw: ${String(err)}`)
    write(`event: error\ndata: ${JSON.stringify({ error: 'follow_failed' })}\n\n`)
    close()
    res.end()
    return
  }
  if (closed) {
    // The browser left (or a 'gone' arrived) while follow() was subscribing.
    off()
    return
  }
  unsubscribe = off
  heartbeat = setInterval(() => write(': hb\n\n'), opts.heartbeatMs ?? HEARTBEAT_MS)
}
