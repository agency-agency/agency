// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/http.spec.ts
// Changed: the floor's read-only routes on a WebServer at port 0 over the real composition (a temp Store, the stand-in executor), with a stand-in hc and held launches; no writes, setup or DSH panel.
/**
 * The `web` plugin through Cordis: each route's shape, the health answer, the loopback and same-origin refusal, the event
 * stream (rows, new rows, its end on dispose), the panel's escaping and headers, and nothing registered under `/chat`.
 */
import { once } from 'node:events'
import { request, type ClientRequest, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '../../webserver/src/index.ts'
import { KV } from '../../store/src/index.ts'
import type { HeldLaunch } from '../../floor/src/executor/port.ts'
import { DIRECT_SETTINGS, said, testFloor } from '../../floor/test/composition-fixture.ts'
import { floorEstate, type Estate } from '../../floor/src/estate.ts'
import { intentDir, intentKind } from '../../floor/src/sources/intent.ts'
import { readRoots } from '../../floor/test/intent-agencies.ts'
import * as web from '../src/index.ts'
import type { WebFloor, WebHc, WebTerminal } from '../src/index.ts'

type Floor = Awaited<ReturnType<typeof testFloor>>
const CORE = 'core-web-test'
const XSS = '<script>alert("x")</script> & \'quotes\''

interface Reply { status: number; headers: IncomingMessage['headers']; body: string }

let floor: Floor | undefined
let contexts: Context[] = []
let clients: ClientRequest[] = []
/** Disposes the plugin contexts and removes the floor of the last `setUp`. */
async function tearDown(): Promise<void> {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  await floor?.remove(); floor = undefined
}
const home = process.env.HOME
afterEach(async () => {
  process.env.HOME = home
  for (const client of clients) client.destroy()
  clients = []
  await tearDown()
})

/** A floor with one accepted Ticket whose title is markup, its worker bound on the stand-in hc, a brain, and one held launch. */
async function setUp(options: { stopping?: () => boolean; tunables?: { idleNudgeMax: number }; config?: web.ConfigInput } = {}) {
  floor = await testFloor({ settings: DIRECT_SETTINGS })
  // With no intent Source the estate reads that Source's default, the home directory's agency: an empty temporary one here.
  process.env.HOME = join(floor.directory, 'home')
  const f = floor.floor
  f.receive(said('1', 'rename the build job'))
  await f.idle()
  const [candidate] = f.assessor.pending()
  const decision = f.assessor.decideFromPerson(candidate!.evalId, { kind: 'accept', title: XSS, scope: 'the CI job name', reason: 'asked',
    name: 'rename-build-job', recipe: 'stand-in' })
  await f.idle()
  const ticket = f.store.tickets.get(decision.ticketId!)!
  const assignment = ticket.assignments.at(-1)!.id
  f.store.set(KV.hc.binding(assignment), { executor: 'hc', core: CORE, address: 't1', name: 'fl-rename-build-job-a1', ticket: ticket.id, recipe: 'stand-in',
    harness: 'stand-in', cwd: '/', frozen: { argv: [], env: [] }, state: 'running', launchedAt: new Date().toISOString(), inputIds: [] })
  f.store.set(KV.workers.binding('fl-brain'), { worker: 'fl-brain', core: CORE, address: 't2', recipe: 'stand-in', role: 'brain', restore: 'fresh',
    boundAt: new Date().toISOString() })
  const terminals = new Map<string, WebTerminal>([['t1', { state: 'live', status: { state: 'working' } }], ['t2', { state: 'live', status: { state: 'idle' } }]])
  const hc: WebHc = { state: { connected: true, core: { id: CORE, version: '0.1.22' }, why: null }, terminal: address => terminals.get(address) }
  const holds: HeldLaunch[] = [{ assignment: 'a-held', ticket: ticket.id, reason: 'hc is not reachable: the core is down' }]
  // The real composition, with the executor's workers report (the stand-in executor has none) and a switchable stop.
  const runtime: WebFloor = {
    masterId: f.masterId, machine: f.machine, store: f.store, sources: f.sources, get health() { return f.health }, workers: f.workers, lifetime: f.lifetime,
    executor: { ...f.executor, workers: () => ({ running: 1, held: holds }), ...options.tunables ? { tunables: options.tunables } : {} },
    paused: () => f.paused(), closing: options.stopping ?? (() => f.closing()), needsMe: () => f.needsMe(), links: () => f.links(),
  }
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('orchestrator', runtime); child.provide('hc', hc) } }).await()
  const plugin = ctx.plugin(web, { refreshSeconds: 0, eventPollMs: 50, keepaliveSeconds: 1, ...options.config })
  await plugin.await()
  const port = ctx.webServer.port!
  return { f, ctx, plugin, port, ticket, assignment }
}

/** One request with full control of Host and Origin (fetch cannot set Host). */
function send(port: number, path: string, init: { method?: string; headers?: OutgoingHttpHeaders } = {}): Promise<Reply> {
  const { promise, resolve, reject } = Promise.withResolvers<Reply>()
  const client = request({ host: '127.0.0.1', port, path, method: init.method ?? 'GET', headers: { host: `127.0.0.1:${String(port)}`, ...init.headers },
    agent: false }, res => {
    let body = ''
    res.setEncoding('utf8')
    res.on('data', (chunk: string) => { body += chunk })
    res.on('end', () => { resolve({ status: res.statusCode ?? 0, headers: res.headers, body }) })
  })
  client.on('error', reject)
  client.end()
  return promise
}
const getJson = async <T = Record<string, unknown>>(port: number, path: string): Promise<T> => {
  const reply = await send(port, path)
  expect(reply.status, `${path}: ${reply.body}`).toBe(200)
  expect(reply.headers['content-type']).toMatch(/^application\/json/)
  return JSON.parse(reply.body) as T
}

/** Opens the event stream; `data` grows as messages arrive, `ended` settles when the server ends it. */
async function openEvents(port: number, query = '') {
  const client = request({ host: '127.0.0.1', port, path: `/api/floor/events${query}`, headers: { host: `127.0.0.1:${String(port)}` }, agent: false })
  clients.push(client)
  client.on('error', () => {})
  client.end()
  const [res] = await once(client, 'response') as [IncomingMessage]
  const stream = { res, data: '', ended: new Promise<void>(resolve => { res.once('end', resolve) }) }
  res.setEncoding('utf8')
  res.on('data', (chunk: string) => { stream.data += chunk })
  return stream
}
async function until(check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
const ids = (data: string) => [...data.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]))

describe('web plugin', () => {
  it('exports name, inject, Config and apply, and no default', () => {
    expect(web).not.toHaveProperty('default')
    expect(web.name).toBe('web')
    expect(web.inject).toEqual(['webServer', 'orchestrator'])
    expect(web.Config({})).toEqual({ refreshSeconds: 10, recentEvents: 30, estateIntents: 50, eventPollMs: 500, keepaliveSeconds: 15, maxStreams: 8 })
  })

  it('counts the needs-me view\'s nudges against the executor\'s idleNudgeMax unless the row sets one', async () => {
    const needsMe = async (port: number) => (await getJson<{ rows: unknown[][]; columns: string[] }>(port, '/api/floor/views/needs-me')).rows.length
    const nudged = async (options: Parameters<typeof setUp>[0]) => {
      const set = await setUp(options)
      set.f.store.set(KV.hc.binding(set.assignment), { ...set.f.store.get(KV.hc.binding(set.assignment))!, nudges: 2 })
      return set.port
    }
    // Two nudges: under an executor that allows three, nothing needs the person; under the view default of two, the Ticket does.
    expect(await needsMe(await nudged({ tunables: { idleNudgeMax: 3 } }))).toBe(0)
    await tearDown()
    expect(await needsMe(await nudged({}))).toBe(1)
    await tearDown()
    expect(await needsMe(await nudged({ tunables: { idleNudgeMax: 3 }, config: { idleNudgeMax: 2 } }))).toBe(1)
  })

  it('answers /healthz and /api/health with the status line, and 503 once the floor stops', async () => {
    let stopping = false
    const { port, f } = await setUp({ stopping: () => stopping })
    for (const path of ['/healthz', '/api/health']) {
      const body = await getJson(port, path)
      expect(body).toMatchObject({ status: 'ok', floor: { id: f.masterId, version: '0.1.0' }, paused: false,
        hc: { connected: true, core: CORE, version: '0.1.22', why: null }, brain: { worker: 'fl-brain', state: 'running', status: 'idle' },
        workers: { running: 1, held: 1 }, errors: [] })
    }
    stopping = true
    const reply = await send(port, '/healthz')
    expect(reply.status).toBe(503)
    expect(JSON.parse(reply.body)).toMatchObject({ status: 'stopping' })
  })

  it('serves each /api/floor route in its shape', async () => {
    const { port, ticket, f } = await setUp()
    const overview = await getJson<{ status: Record<string, unknown>; needsMe: unknown[]; overview: Record<string, unknown> }>(port, '/api/floor/overview')
    expect(overview.status).toMatchObject({ floor: { id: f.masterId }, workers: { running: 1,
      held: [{ assignment: 'a-held', ticket: ticket.id, reason: 'hc is not reachable: the core is down' }] } })
    expect(overview.needsMe).toEqual([])
    expect(Object.keys(overview.overview).sort()).toEqual(['executor', 'flow', 'person', 'policyVersion', 'problems'])
    expect(overview.overview.flow).toMatchObject({ received: 1, accepted: 1 })

    const threads = await getJson<{ items: { key: string }[]; total: number; next_offset: number | null }>(port, '/api/floor/threads?filter=all')
    expect(threads.total).toBe(1)
    expect(threads.next_offset).toBeNull()
    const tickets = await getJson<{ items: { id: string; title: string }[]; total: number }>(port, '/api/floor/tickets')
    expect(tickets.items.map(item => [item.id, item.title])).toEqual([[ticket.id, XSS]])
    // An unknown filter falls back to open, as the donor's query schema did.
    expect((await getJson<{ total: number }>(port, '/api/floor/tickets?state=bogus&limit=0')).total).toBe(1)
    expect((await getJson<{ total: number }>(port, '/api/floor/tickets?state=ended')).total).toBe(0)
    const detail = await getJson<{ id: string; assignments: { state: string }[] }>(port, `/api/floor/tickets/${ticket.id}`)
    expect(detail).toMatchObject({ id: ticket.id, title: XSS, assignments: [{ state: 'running' }] })
    const missing = await send(port, '/api/floor/tickets/no-such-ticket')
    expect(missing.status).toBe(404)
    expect(JSON.parse(missing.body)).toMatchObject({ error: 'not_found' })

    const workers = await getJson<{ workers: Record<string, unknown>[] }>(port, '/api/floor/workers')
    expect(workers.workers).toEqual([
      { worker: 'fl-brain', role: 'brain', state: 'running', recipe: 'stand-in', harness: '', address: 't2', cwd: '', hc: { state: 'live', status: 'idle' } },
      { worker: 'fl-rename-build-job-a1', role: 'worker', state: 'running', recipe: 'stand-in', harness: 'stand-in', address: 't1', cwd: '/', ticket: ticket.id,
        assignment: ticket.assignments.at(-1)!.id, title: XSS, hc: { state: 'live', status: 'working' } },
    ])

    const views = await getJson<{ views: { name: string }[] }>(port, '/api/floor/views')
    expect(views.views.map(view => view.name)).toEqual(['needs-me', 'running', 'parked', 'held', 'recent'])
    const recent = await getJson<{ name: string; columns: string[]; rows: unknown[][]; sql: string; description: string }>(port, '/api/floor/views/recent?limit=3')
    expect(recent).toMatchObject({ name: 'recent' })
    expect(recent.rows.length).toBe(3)
    expect(recent.sql).toMatch(/FROM event/)
    const running = await getJson<{ rows: unknown[][]; columns: string[] }>(port, '/api/floor/views/running')
    expect(running.rows.map(row => row[running.columns.indexOf('ticket')])).toEqual([ticket.id])
    expect((await send(port, '/api/floor/views/bogus')).status).toBe(404)
    expect((await send(port, '/api/floor/nowhere')).status).toBe(404)
    expect((await send(port, '/api/floor/tickets/%E0%A4%A')).status).toBe(404)
  })

  it('refuses a non-loopback Host, a cross-site Origin, and every write', async () => {
    const { port } = await setUp()
    for (const path of ['/', '/healthz', '/api/floor/overview', '/api/floor/events']) {
      expect((await send(port, path, { headers: { host: 'evil.example' } })).status, path).toBe(403)
      expect((await send(port, path, { headers: { host: `evil.example:${String(port)}` } })).status, path).toBe(403)
      expect((await send(port, path, { headers: { origin: 'http://evil.example' } })).status, path).toBe(403)
      expect((await send(port, path, { headers: { 'sec-fetch-site': 'cross-site' } })).status, path).toBe(403)
    }
    expect((await send(port, '/', { headers: { host: `localhost:${String(port)}` } })).status).toBe(200)
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['/', '/healthz', '/api/floor/overview', '/api/floor/tickets', '/api/floor/events']) {
        expect((await send(port, path, { method })).status, `${method} ${path}`).toBe(405)
      }
    }
  })

  it('registers nothing under /chat', async () => {
    const { port } = await setUp()
    for (const path of ['/chat', '/chat/fl-brain', '/api/chat/turns']) expect((await send(port, path)).status, path).toBe(404)
  })

  it('streams event rows after ?after, then new ones, and ends the stream when the plugin is disposed', async () => {
    const { port, f, plugin } = await setUp()
    const all = f.store.read.events({})
    const stream = await openEvents(port, '?after=0')
    expect(stream.res.statusCode).toBe(200)
    expect(stream.res.headers['content-type']).toMatch(/^text\/event-stream/)
    await until(() => ids(stream.data).length === all.length)
    expect(ids(stream.data)).toEqual(all.map(event => event.seq))
    const first = /^data: (.*)$/m.exec(stream.data)![1]!
    expect(JSON.parse(first)).toMatchObject({ seq: all[0]!.seq, type: 'trigger.received' })

    // A stream with no `after` starts at the newest row: it carries only what happens next.
    const tail = await openEvents(port)
    f.receive(said('2', 'and the lint job'))
    await f.idle()
    const after = f.store.read.events({ after: all.at(-1)!.seq }).map(event => event.seq)
    expect(after.length).toBeGreaterThan(0)
    await until(() => ids(stream.data).length === all.length + after.length && ids(tail.data).length === after.length)
    expect(ids(tail.data)).toEqual(after)
    // The keepalive comment keeps an idle stream open (keepaliveSeconds 1).
    await until(() => stream.data.includes(': keepalive'), 4000)

    expect((await send(port, '/api/floor/events?after=-1')).status).toBe(400)
    await plugin.dispose()
    await Promise.all([stream.ended, tail.ended])
    expect((await send(port, '/api/floor/overview')).status).toBe(404)
  })

  it('renders the panel with every value escaped, needs-me first, under a CSP with no script', async () => {
    const { port, f, ticket } = await setUp()
    // A question from the worker puts the Ticket in needs-me: the panel shows it before the workers.
    f.engine.report(ticket.id, { state: 'blocked', summary: 'which job?', question: '<b>pick</b> one' })
    const reply = await send(port, '/')
    expect(reply.status).toBe(200)
    expect(reply.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(reply.headers['cache-control']).toBe('no-store')
    const csp = String(reply.headers['content-security-policy'])
    expect(csp).toMatch(/default-src 'none'/)
    const nonce = /style-src 'nonce-([^']+)'/.exec(csp)![1]!
    expect(reply.body).toContain(`<style nonce="${nonce}">`)
    const body = reply.body
    expect(body).not.toMatch(/<script/i)
    expect(body).not.toContain('<b>pick</b>')
    expect(body).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39;')
    expect(body).toContain(f.masterId)
    expect(body).toContain('1 running · 1 held')
    expect(body).toContain('hc is not reachable: the core is down')
    expect(body).toContain('brain fl-brain idle')
    expect(body).toContain('fl-rename-build-job-a1')
    const at = (id: string) => body.indexOf(`id="${id}"`)
    expect(at('needs-me')).toBeGreaterThan(0)
    expect(body).toMatch(/Needs you <span class="count">1<\/span>/)
    expect(at('needs-me')).toBeLessThan(at('workers'))
    expect(at('workers')).toBeLessThan(at('held'))
    expect(at('held')).toBeLessThan(at('estate'))
    expect(at('estate')).toBeLessThan(at('events'))
    // The estate: the one running worker is in process; no intent Source, its default directory.
    expect(body).toContain('Floor: 1 in process.')
    expect(body).toContain('Estate <span class="count">1 in process · 0 open Intents</span>')
    expect(body).toContain(`Intents in <code>${join(floor!.directory, 'home', '.agency', 'intent')}</code> (the intent Source is off: read for this view only)`)
    expect((await send(port, '/', { method: 'HEAD' })).body).toBe('')
  })

  it('answers /api/floor/estate with the estate of agency status --estate, and shows it on the panel, escaped and bounded', async () => {
    const { port, f } = await setUp({ config: { estateIntents: 2 } })
    const root = join(floor!.directory, 'agency')
    const dir = intentDir({ agencyRoot: root })
    mkdirSync(dir, { recursive: true })
    const write = (slug: string, text: string, at: number) => {
      writeFileSync(join(dir, `${slug}.md`), text)
      utimesSync(join(dir, `${slug}.md`), at, at)
    }
    write('oldest', `# ${XSS}\n`, 1_700_000_000)
    write('middle', 'no heading\n', 1_700_000_100)
    write('newest', '# Newest\n', 1_700_000_200)
    writeFileSync(join(dir, 'Not A Slug.md'), '# skipped\n')
    const unregister = f.sources.register(intentKind(readRoots([root])))

    const estate = await getJson<Estate>(port, '/api/floor/estate')
    const { at: _at, ...same } = await floorEstate({ machine: f.machine, store: f.store, sources: f.sources, workers: f.workers,
      paused: () => f.paused(), executor: { workers: () => ({ running: 1, held: [] }) } })
    expect({ ...estate, at: undefined }).toEqual({ ...same, at: undefined })
    expect(estate.floor).toEqual({ running: 1 })
    expect(estate.recipes).toEqual([{ recipe: 'stand-in', harness: 'stand-in', running: 1, use_when: 'tests' }])
    expect(estate.intents).toMatchObject({ source: 'on', agencies: [{ directory: dir }], worked: 0, skipped: 1 })
    expect(estate.intents.open.map(row => [row.slug, row.state])).toEqual([['oldest', 'unscoped'], ['middle', 'unscoped'], ['newest', 'unscoped']])
    expect((await send(port, '/api/floor/estate/more')).status).toBe(404)
    expect((await send(port, '/api/floor/estate', { method: 'POST' })).status).toBe(405)

    const body = (await send(port, '/')).body
    const section = body.slice(body.indexOf('id="estate"'), body.indexOf('id="events"'))
    expect(section).toContain('<code>stand-in</code>')
    expect(section).toContain('the intent Source reads them')
    expect(section).toContain('1 in process · 3 open Intents')
    expect(section).toContain('3 with no live Ticket, 0 worked on, 1 skipped')
    // estateIntents 2: the two oldest are listed, the third counted; the title is text, never markup.
    expect(section).toContain('<code title="' + join(dir, 'oldest.md') + '">oldest</code>')
    expect(section).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
    expect(section).not.toContain('<script')
    expect(section).toContain('>middle</code>')
    expect(section).not.toContain('>newest</code>')
    expect(section).toContain('and 1 more: <code>agency status --estate</code>')

    // An intent directory that cannot be read leaves the page whole and says why in the estate section, and the API answer names it.
    unregister()
    const broken = join(floor!.directory, 'broken')
    mkdirSync(join(broken, '.agency'), { recursive: true })
    writeFileSync(intentDir({ agencyRoot: broken }), 'a file, not a directory\n')
    f.sources.register(intentKind(readRoots([broken])))
    const page = await send(port, '/')
    expect(page.status).toBe(200)
    expect(page.body).toMatch(/unreadable.*ENOTDIR/)
    expect(page.body).toContain('id="events"')
    const answer = JSON.parse((await send(port, '/api/floor/estate')).body) as Estate
    expect(answer.intents.agencies).toEqual([expect.objectContaining({ directory: intentDir({ agencyRoot: broken }), error: expect.stringContaining('ENOTDIR') })])
  })
})
