// createChatHandler: the whole /chat surface of plan P3 §3.3 as one node:http handler over a ChatApi.
//   GET  /chat/                         index: every worker, blocked first, live over /chat/api/events (C13)
//   GET  /chat/<worker>                 the page (CSP of §3.3)
//   GET  /chat/_/<asset>                hashed client files from dist/client
//   GET  /chat/api/workers              WorkerCard[]
//   GET  /chat/api/events               SSE of WorkersEvent for the index: all cards, then each change (C13)
//   GET  /chat/api/<worker>/snapshot    ChatSnapshot (?before=<cursor>&limit=<n>); a stale cursor is 409
//   GET  /chat/api/<worker>/events      SSE of ChatEvent, id = rev, heartbeat every 15 s
//   POST /chat/api/<worker>/send|interrupt|seen, /chat/api/<worker>/approvals/<id>
//   POST /chat/api/<worker>/cancel      {clientId}: take back a send never typed; 409 when too late (C14)
// Every request is loopback with a loopback Host; API reads and POSTs are same-origin; POSTs pass the POST guard.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { CHAT_MESSAGE_MAX, MAX_TURNS } from '@factory-floor/chat-model/api'
import type { ChatApi, WorkerCard } from '@factory-floor/chat-model/api'
import { errorStatus } from '../errors.ts'
import { DEFAULT_ASSETS_DIR, readManifest, serveAsset } from './assets.ts'
import { CHAT_CSP, checkLoopback, checkPost, checkSameOrigin, drain, readJsonBody } from './guard.ts'
import type { GuardOptions, Refusal } from './guard.ts'
import { openWorkersStream } from './index-stream.ts'
import { indexPage, notFoundPage, workerPage } from './page.ts'
import { openEventStream } from './sse.ts'

export interface ChatHandlerOptions extends GuardOptions {
  /** The mount path, no trailing slash. Default `/chat`. */
  base?: string
  /** Where build.mjs wrote the client. Default this package's `dist/client`. */
  assetsDir?: string
  /** SSE heartbeat period. Default 15 s. */
  heartbeatMs?: number
  /** The index stream's poll of a ChatApi without followWorkers. Default 2 s. */
  indexPollMs?: number
  log?: (msg: string) => void
}

export type ChatHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>

/** A clientId the page makes with crypto.randomUUID; other callers may use any short token of these characters. */
const CLIENT_ID = /^[A-Za-z0-9._:-]{1,128}$/
const CURSOR_MAX = 1024

const COMMON = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    ...COMMON,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
  })
  res.end(text)
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    ...COMMON,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': CHAT_CSP,
    'x-frame-options': 'DENY',
    'content-length': String(Buffer.byteLength(html)),
  })
  res.end(html)
}

function refuse(res: ServerResponse, r: Refusal): void {
  sendJson(res, r.status, { error: r.error })
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('allow', allow)
  sendJson(res, 405, { error: 'method_not_allowed' })
}

/** Decoded path segments, or null when a segment is not valid percent-encoding. */
function segments(rest: string): string[] | null {
  try {
    return rest.split('/').map((s) => decodeURIComponent(s))
  } catch {
    return null
  }
}

const POST_ACTIONS = new Set(['send', 'interrupt', 'seen', 'approvals', 'cancel'])
const GET_ACTIONS = new Set(['snapshot', 'events'])

export function createChatHandler(api: ChatApi, opts: ChatHandlerOptions = {}): ChatHandler {
  const base = (opts.base ?? '/chat').replace(/\/+$/, '')
  const assetsDir = opts.assetsDir ?? DEFAULT_ASSETS_DIR
  const log = opts.log ?? ((msg: string) => console.error(msg))

  const resolve = (name: string): WorkerCard | undefined => {
    const all = api.workers()
    return all.find((w) => w.worker === name) ?? all.find((w) => w.id === name)
  }

  const failed = (res: ServerResponse, err: unknown, what: string): void => {
    const { status, error } = errorStatus(err)
    if (status === 500) log(`chat-web: ${what} failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
    if (!res.headersSent) sendJson(res, status, { error })
    else res.end()
  }

  async function post(req: IncomingMessage, res: ServerResponse, worker: WorkerCard, action: string, tail: string[]): Promise<void> {
    const body = await readJsonBody(req)
    if (!body.ok) return refuse(res, body.refusal)
    const b = body.body
    try {
      if (action === 'send') {
        const { text, clientId, mode } = b
        if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return sendJson(res, 400, { error: 'bad_client_id' })
        if (mode !== undefined && mode !== 'auto' && mode !== 'steer') return sendJson(res, 400, { error: 'bad_mode' })
        if (typeof text !== 'string' || text.trim() === '') {
          return sendJson(res, 400, { clientId, state: 'refused', reason: 'EMPTY_PROMPT' })
        }
        if (text.length > CHAT_MESSAGE_MAX) {
          return sendJson(res, 400, { clientId, state: 'refused', reason: 'PROMPT_REFUSED' })
        }
        const receipt = await api.send(worker.worker, { text, clientId, ...(mode ? { mode } : {}) })
        return sendJson(res, 200, receipt)
      }
      if (action === 'interrupt') {
        await api.interrupt(worker.worker)
        return sendJson(res, 200, { ok: true })
      }
      if (action === 'seen') {
        await api.markSeen(worker.worker)
        return sendJson(res, 200, { ok: true })
      }
      if (action === 'cancel') {
        const { clientId } = b
        if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return sendJson(res, 400, { error: 'bad_client_id' })
        if (!api.cancel) return sendJson(res, 503, { error: 'unavailable' })
        return (await api.cancel(worker.worker, clientId))
          ? sendJson(res, 200, { ok: true })
          : sendJson(res, 409, { error: 'not_cancellable' })
      }
      // approvals/<id>
      const id = tail[0]
      if (id === undefined || id === '' || tail.length !== 1) return sendJson(res, 404, { error: 'not_found' })
      const { decision } = b
      if (decision !== 'allow' && decision !== 'deny') return sendJson(res, 400, { error: 'bad_decision' })
      await api.answer(worker.worker, id, decision)
      return sendJson(res, 200, { ok: true })
    } catch (err) {
      return failed(res, err, `${action} ${worker.worker}`)
    }
  }

  async function snapshot(res: ServerResponse, worker: WorkerCard, query: URLSearchParams): Promise<void> {
    const before = query.get('before') ?? undefined
    const limitRaw = query.get('limit')
    if (before !== undefined && (before === '' || before.length > CURSOR_MAX)) return sendJson(res, 400, { error: 'bad_cursor' })
    let limit: number | undefined
    if (limitRaw !== null) {
      limit = Number(limitRaw)
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TURNS * 10) return sendJson(res, 400, { error: 'bad_limit' })
    }
    try {
      const snap = await api.snapshot(worker.worker, {
        ...(before !== undefined ? { before } : {}),
        ...(limit !== undefined ? { limit } : {}),
      })
      sendJson(res, 200, snap)
    } catch (err) {
      failed(res, err, `snapshot ${worker.worker}`)
    }
  }

  return async function chatHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const loop = checkLoopback(req, opts)
    if (loop) {
      drain(req)
      return refuse(res, loop)
    }
    const method = req.method ?? 'GET'
    const url = new URL(req.url ?? '/', 'http://chat.invalid')
    const path = url.pathname
    if (path !== base && !path.startsWith(`${base}/`)) return sendJson(res, 404, { error: 'not_found' })
    const segs = segments(path.slice(base.length + 1))
    if (segs === null) return sendJson(res, 400, { error: 'bad_path' })
    const isGet = method === 'GET' || method === 'HEAD'

    // GET /chat and /chat/: the index.
    if (path === base || (segs.length === 1 && segs[0] === '')) {
      if (!isGet) return methodNotAllowed(res, 'GET, HEAD')
      try {
        return sendHtml(res, 200, indexPage(api.workers(), base, readManifest(assetsDir)))
      } catch (err) {
        return failed(res, err, 'index')
      }
    }

    const [first, ...rest] = segs as [string, ...string[]]

    // GET /chat/_/<asset>
    if (first === '_') {
      if (!isGet) return methodNotAllowed(res, 'GET, HEAD')
      if (rest.length !== 1 || !serveAsset(assetsDir, rest[0]!, res)) return sendJson(res, 404, { error: 'not_found' })
      return
    }

    if (first === 'api') {
      // GET /chat/api/workers
      if (rest.length === 1 && rest[0] === 'workers') {
        if (!isGet) return methodNotAllowed(res, 'GET, HEAD')
        const same = checkSameOrigin(req)
        if (same) return refuse(res, same)
        try {
          return sendJson(res, 200, api.workers())
        } catch (err) {
          return failed(res, err, 'workers')
        }
      }
      // GET /chat/api/events: the index's stream
      if (rest.length === 1 && rest[0] === 'events') {
        if (method !== 'GET') return methodNotAllowed(res, 'GET')
        const same = checkSameOrigin(req)
        if (same) return refuse(res, same)
        return openWorkersStream(api, req, res, { ...opts, ...(opts.indexPollMs !== undefined ? { pollMs: opts.indexPollMs } : {}) })
      }
      const [name, action, ...tail] = rest
      if (name === undefined || name === '' || action === undefined) return sendJson(res, 404, { error: 'not_found' })
      const isPost = POST_ACTIONS.has(action) && (action === 'approvals' ? tail.length === 1 : tail.length === 0)
      const isRead = GET_ACTIONS.has(action) && tail.length === 0
      if (!isPost && !isRead) return sendJson(res, 404, { error: 'not_found' })
      if (isPost && method !== 'POST') return methodNotAllowed(res, 'POST')
      if (isRead && !(action === 'events' ? method === 'GET' : isGet)) return methodNotAllowed(res, action === 'events' ? 'GET' : 'GET, HEAD')

      const refusal = isPost ? checkPost(req) : checkSameOrigin(req)
      if (refusal) {
        if (isPost) drain(req)
        return refuse(res, refusal)
      }
      let worker: WorkerCard | undefined
      try {
        worker = resolve(name)
      } catch (err) {
        return failed(res, err, 'workers')
      }
      if (worker === undefined) return sendJson(res, 404, { error: 'unknown_worker' })

      if (action === 'events') return openEventStream(api, worker.worker, req, res, opts)
      if (action === 'snapshot') return snapshot(res, worker, url.searchParams)
      return post(req, res, worker, action, tail)
    }

    // GET /chat/<worker>
    if (rest.length === 0) {
      if (!isGet) return methodNotAllowed(res, 'GET, HEAD')
      let worker: WorkerCard | undefined
      try {
        worker = resolve(first)
      } catch (err) {
        return failed(res, err, 'workers')
      }
      if (worker === undefined) return sendHtml(res, 404, notFoundPage(base, `No worker named ${first}.`))
      return sendHtml(res, 200, workerPage(worker, base, readManifest(assetsDir)))
    }
    return sendJson(res, 404, { error: 'not_found' })
  }
}

/** The DSH host/webserver route shape (plan P3 §3.3; packages/webserver WebRoute): `register` returns a disposer. */
export interface ChatRouteRegistrar {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/** Registers the single prefix route `/chat` (or `opts.base`) on the floor's web server. Returns its disposer. */
export function mountChat(registrar: ChatRouteRegistrar, api: ChatApi, opts: ChatHandlerOptions = {}): () => void {
  const base = (opts.base ?? '/chat').replace(/\/+$/, '')
  return registrar.register({ kind: 'prefix', path: base, handler: createChatHandler(api, { ...opts, base }) })
}
