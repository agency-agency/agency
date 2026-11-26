// @factory-floor/web: the `web` Cordis function plugin, the floor's read-only JSON API and its plain panel on the one
// `webServer` listener. A row names it `@factory-floor/web` (bundle-web). Its routes:
//   GET /healthz, GET /api/health   200 while the floor serves (503 once it stops), with the status line as JSON
//   GET /api/floor/{overview, threads, tickets, tickets/<id>, workers, estate, views, views/<name>}
//   GET /api/floor/events           Server-Sent Events over the `event` table (?after=<seq>), at most `maxStreams` open
//   GET /                           the panel: server-rendered HTML, no script
// Every route answers loopback, same-origin requests only (`trustedRequest`), and none writes. `/chat` and `/api/chat` belong
// to the chat plugin; this plugin registers nothing under them.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@factory-floor/floor'
import type {} from '@factory-floor/webserver'
import { executorNudgeMax } from '@factory-floor/floor/views-sql'
import { json, registerPluginRoute, trustedRequest } from '@factory-floor/webserver/route'
import { API_PREFIX, floorApi } from './api.ts'
import { streamEvents } from './events.ts'
import type { WebDeps, WebFloor, WebHc } from './floor.ts'
import { panelPage } from './panel.ts'
import { health } from './status.ts'

export { API_PREFIX, floorApi, overviewAnswer, THREAD_FILTERS, TICKET_FILTERS, type ApiAnswer } from './api.ts'
export { startAfter, streamEvents, type EventStreamOptions } from './events.ts'
export { workerRows, type WebDeps, type WebFloor, type WebHc, type WebTerminal, type WorkerRow } from './floor.ts'
export { age, escapeHtml, html, panelModel, panelPage, problemText, renderPanel, type PanelModel } from './panel.ts'
export { health, statusLine, type HeldLaunch, type StatusLine } from './status.ts'

export const name = 'web'
export const inject = ['webServer', 'orchestrator']

export interface Config {
  /** Idle nudges a worker may get before it needs its person, for the `needs-me` view; default the executor's `idleNudgeMax`. */
  idleNudgeMax?: number
  /** The panel reloads itself on this period, in seconds; 0 never. */
  refreshSeconds: number
  /** How many event rows the panel lists. */
  recentEvents: number
  /** How many open Intents the panel's estate lists; the rest are counted. */
  estateIntents: number
  /** How often an event stream reads new rows, in milliseconds. */
  eventPollMs: number
  /** A keepalive comment after this many seconds without an event. */
  keepaliveSeconds: number
  /** The most event streams open at once; a new one evicts the oldest. */
  maxStreams: number
}
/** What a row may give: every field has a default. */
export type ConfigInput = Partial<Config>
export const Config: Schema<ConfigInput, Config> = Schema.object({
  idleNudgeMax: Schema.natural().description('Idle nudges before a worker needs its person; default the executor\'s idleNudgeMax, else 2.'),
  refreshSeconds: Schema.natural().max(3600).default(10).description('The panel reloads itself on this period, in seconds; 0 never.'),
  recentEvents: Schema.natural().min(1).max(500).default(30).description('How many event rows the panel lists.'),
  estateIntents: Schema.natural().min(1).max(1000).default(50).description('How many open Intents the panel\'s estate lists; the rest are counted.'),
  eventPollMs: Schema.natural().min(50).max(60_000).default(500).description('How often an event stream reads new rows, in milliseconds.'),
  keepaliveSeconds: Schema.natural().min(1).max(3600).default(15).description('A keepalive comment after this many seconds without an event.'),
  maxStreams: Schema.natural().min(1).max(64).default(8).description('The most event streams open at once; a new one evicts the oldest.'),
})

/** This build's version, which `/healthz` and the panel report. */
const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

/** The response headers of the panel: no caching, no framing, no script, the one inline style by nonce. */
function panelHeaders(nonce: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  }
}

export function apply(ctx: Context, config: Config): void {
  const floor: WebFloor = ctx.orchestrator
  const deps: WebDeps = { floor, hc: () => ctx.get('hc') as WebHc | undefined, version: VERSION, idleNudgeMax: config.idleNudgeMax ?? executorNudgeMax(floor.executor),
    recentEvents: config.recentEvents, estateIntents: config.estateIntents }
  // Open event streams end with the plugin: unregistering a route does not touch the responses it already holds.
  const streams = new AbortController()
  ctx.effect(() => () => { streams.abort() }, 'web event streams')

  const healthRoute = (path: string) => registerPluginRoute(ctx, { mode: 'unary', kind: 'exact', path, methods: ['GET'], budget: 'fast',
    handler: async () => health(deps) })
  healthRoute('/healthz')
  healthRoute('/api/health')

  registerPluginRoute(ctx, { mode: 'unary', kind: 'prefix', path: API_PREFIX, methods: ['GET'], budget: 'fast', handler: async io => {
    try { return await floorApi(deps, io.url) } catch (error) {
      ctx.logger.warn('web: %s failed: %s', io.url.pathname, error instanceof Error ? error.stack ?? error.message : String(error))
      return { status: 500, value: { error: 'internal', message: error instanceof Error ? error.message : String(error) } }
    }
  } })

  let opened = 0
  registerPluginRoute(ctx, { mode: 'stream', kind: 'exact', path: `${API_PREFIX}/events`, methods: ['GET'], maxConcurrent: config.maxStreams,
    // Every open is its own stream: two tabs each get one, and the ceiling evicts the oldest.
    streamKey: () => String(++opened),
    handler: (res, io) => streamEvents(res, io, floor, AbortSignal.any([io.signal, streams.signal, floor.lifetime]),
      { pollMs: config.eventPollMs, keepaliveMs: config.keepaliveSeconds * 1000, batch: 200 }) })

  // The panel answers HTML, which a unary plugin route (JSON by construction) cannot, so it registers directly and applies
  // the same discipline itself: the method list first, then `trustedRequest`.
  const panel = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'cache-control': 'no-store' })
      res.end()
      return
    }
    if (!trustedRequest(req)) { json(res, 403, { error: 'forbidden' }); return }
    const nonce = randomBytes(16).toString('base64')
    let page: string
    try { page = await panelPage(deps, { nonce, refreshSeconds: config.refreshSeconds }) } catch (error) {
      ctx.logger.warn('web: the panel failed: %s', error instanceof Error ? error.stack ?? error.message : String(error))
      json(res, 500, { error: 'internal' })
      return
    }
    res.writeHead(200, panelHeaders(nonce))
    res.end(req.method === 'HEAD' ? undefined : page)
  }
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/', handler: panel }), 'route: /')
  ctx.logger.info('web: the floor panel and API on the webServer listener')
}
