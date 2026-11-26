// C13 sandbox run: two fake-claude workers on a private 0.1.22 core (startTestCore, inside ~/.local/bin/runtime-test).
// `floor-a` is launched the floor's way (prepareLaunch, terminal.run, bind). `hand-b` is started by hand with a plain
// terminal.run of `sh -c '<node> fake-claude.mjs; :'`: no --session-id, no labels, and `sh` in front, so hc's
// foreground pid is not the agent's. Over the page API on 127.0.0.1 port 0: a send to hand-b is delivered, the
// service adopts it (job walk under sh, the agent's own sessions/<pid>.json), writes the floor.chat.* labels, and the
// page shows the turn; the index stream GET /chat/api/events orders the unseen finish first; POST seen writes
// herdr.seen = turn and the index card loses its unseen mark. No real agent, no credentials, no live core.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { CHAT_CALLER, type WorkerCard, type WorkersEvent } from '@factory-floor/chat-model/api'
import { CHAT_LABELS } from '@factory-floor/chat-model/labels'
import type { HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'
import { createChatHandler } from '@factory-floor/chat-web'
import { applyIndexEvent, emptyIndex, orderWorkers, type IndexState } from '@factory-floor/chat-web/client-logic'
import type { HcConnection } from '@factory-floor/hc-client'
import { assertPrivateRuntime, startTestCore, type StartedTestCore, type StopReport } from '@factory-floor/hc-client/testing'

import { hcLikeOf } from '../src/hc-like.ts'
import { ChatService } from '../src/service.ts'

const here = dirname(fileURLToPath(import.meta.url))
const FAKE = resolve(here, '../../e2e/fake-claude.mjs')
const root = mkdtempSync('/tmp/ff-c13-')
const configDir = join(root, 'claude-config')
const cwd = join(root, 'work')
const logs: string[] = []
let core: StartedTestCore | undefined
let connection: HcConnection | undefined
let service: ChatService | undefined
let server: Server | undefined
let stopped: StopReport | null = null
let base = ''

async function until<T>(label: string, read: () => Promise<T | undefined | false> | T | undefined | false, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value !== undefined && value !== false) return value
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms} ms; service log:\n${logs.join('\n')}`)
    await new Promise((wake) => setTimeout(wake, 100))
  }
}

const getJson = async <T>(path: string): Promise<T> => (await fetch(`${base}${path}`)).json() as Promise<T>
const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-ff-chat': '1' }, body: JSON.stringify(body),
})

/** The index stream as the page reads it: every event, and the state the page's reducer makes of them. */
function openIndex(): Promise<{ events: WorkersEvent[]; state: () => IndexState; close(): void }> {
  return new Promise((done, fail) => {
    const events: WorkersEvent[] = []
    let state = emptyIndex()
    let buf = ''
    const url = new URL(`${base}/chat/api/events`)
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, headers: { accept: 'text/event-stream' } }, (res) => {
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        buf += chunk
        let at: number
        while ((at = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, at)
          buf = buf.slice(at + 2)
          if (block.includes('event: ')) continue
          const data = /^data: (.*)$/m.exec(block)?.[1]
          if (!data) continue
          const event = JSON.parse(data) as WorkersEvent
          events.push(event)
          state = applyIndexEvent(state, event)
        }
      })
      res.on('error', () => {})
      done({ events, state: () => state, close: () => req.destroy() })
    })
    req.on('error', (error) => { if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') fail(error) })
    req.end()
  })
}

beforeAll(async () => {
  assertPrivateRuntime()
  mkdirSync(cwd, { recursive: true })
  core = await startTestCore()
  connection = core.connect()
  service = new ChatService({
    hc: hcLikeOf(connection),
    readers: [createClaudeReader()],
    stateDir: join(root, 'state'),
    follow: { pollMs: 100 },
    log: (line) => logs.push(line),
  })
  const assetsDir = join(root, 'client')
  // build.mjs is plain JS with no declarations (C9 imports it the same way)
  const build = await import('@factory-floor/chat-web/build' as string) as { buildClient(o: { outDir: string; quiet: boolean }): Promise<unknown> }
  await build.buildClient({ outDir: assetsDir, quiet: true })
  const handler = createChatHandler(service, { assetsDir, log: (line) => logs.push(line) })
  server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>((ready) => server!.listen(0, '127.0.0.1', ready))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 120_000)

afterAll(async () => {
  for (const name of ['floor-a', 'hand-b']) {
    await connection?.call('terminal.kill', { terminal: name } as never).catch(() => {})
  }
  server?.closeAllConnections()
  await new Promise((closed) => (server ? server.close(closed) : closed(undefined)))
  await service?.close()
  connection?.close()
  if (core) stopped = await core.stop()
  rmSync(root, { recursive: true, force: true })
  expect(stopped).toMatchObject({ killed: [], unproven: [], alive: [], socketGone: true, rootGone: true })
}, 60_000)

it('adopts a hand-started fake-claude, shows its turn, orders the index and writes seen through to hc', async () => {
  const hc = hcLikeOf(connection!)
  const env = { CLAUDE_CONFIG_DIR: configDir, FAKE_CLAUDE_STEP_MS: '100' }

  // floor-a, the floor's way
  const prepared = await service!.prepareLaunch({
    harness: 'claude', argv: [process.execPath, FAKE], argStart: 2, version: '2.1.331', cwd, env, worker: 'floor-a',
  })
  expect(prepared.binding?.sessionId).toMatch(/^[0-9a-f-]{36}$/)
  await hc.call('terminal.run', { argv: prepared.argv, cwd, env: prepared.env, name: 'floor-a', caller: CHAT_CALLER, size: { cols: 120, rows: 40 } })
  await service!.bind('floor-a', prepared.binding!)

  // hand-b, by hand: a shell in front of the agent, nothing chat knows about it
  await hc.call('terminal.run', {
    argv: ['/bin/sh', '-c', `${process.execPath} ${FAKE}; :`], cwd, env, name: 'hand-b', size: { cols: 120, rows: 40 },
  })

  await until('both workers idle', () => {
    const cards = service!.workers()
    return ['floor-a', 'hand-b'].every((w) => cards.find((c) => c.worker === w)?.status === 'idle')
  })
  const index = await openIndex()
  try {
    await until('the index list', () => index.state().workers.size === 2)
    const before = await hc.call<HcTerminalLike>('terminal.get', { terminal: 'hand-b' })
    expect(Object.keys(before.labels ?? {}).filter((k) => k.startsWith('floor.chat.'))).toEqual([])

    // a person writes to the hand-started worker from the page
    const sent = await post('/chat/api/hand-b/send', { text: 'say hello from a terminal the floor did not launch', clientId: 'c13-hand-1' })
    expect(sent.status).toBe(200)
    type Snapshot = { worker: WorkerCard; conversation: { turns: unknown[] }; pending: { clientId: string; state: string }[] }
    const shown = await until('the answer on hand-b\'s page', async () => {
      const snap = await getJson<Snapshot>('/chat/api/hand-b/snapshot')
      return JSON.stringify(snap.conversation.turns).includes('hello from a terminal the floor did not launch') &&
        snap.pending.every((p) => p.state === 'delivered') && snap.worker.bound ? snap : undefined
    })
    expect(shown.worker).toMatchObject({ bound: true, harness: 'claude', source: 'claude-jsonl' })

    // adoption: the agent's own sessions/<pid>.json names the session; its pid is below hc's foreground (sh)
    const sessions = readdirSync(join(configDir, 'sessions')).map((f) => JSON.parse(readFileSync(join(configDir, 'sessions', f), 'utf8')) as { pid: number; sessionId: string })
    const handSession = sessions.find((s) => s.sessionId !== prepared.binding!.sessionId)!
    const labelled = await until('the floor.chat labels on hand-b', async () => {
      const t = await hc.call<HcTerminalLike>('terminal.get', { terminal: 'hand-b' })
      return t.labels?.[CHAT_LABELS.session] === handSession.sessionId ? t : undefined
    })
    expect(labelled.labels).toMatchObject({ [CHAT_LABELS.harness]: 'claude', [CHAT_LABELS.config]: configDir })
    expect(labelled.foreground?.pid).not.toBe(handSession.pid)
    const adopted = logs.find((l) => l.startsWith('adopted hand-b:'))
    expect(adopted).toContain(`pid ${handSession.pid}, job`)

    // the floor's worker answers too; its labels were written once, by bind
    expect((await post('/chat/api/floor-a/send', { text: 'say hi from the floor worker', clientId: 'c13-floor-1' })).status).toBe(200)
    await until('floor-a delivered', async () => {
      const snap = await getJson<Snapshot>('/chat/api/floor-a/snapshot')
      return snap.pending.every((p) => p.state === 'delivered') && JSON.stringify(snap.conversation.turns).includes('hi from the floor worker')
    })
    await post('/chat/api/floor-a/seen', {})

    // the index: hand-b's finish nobody read comes first, with its unseen mark
    const done = await until('hand-b done and unseen on the index', () => {
      const card = index.state().workers.get('hand-b')
      return card?.status === 'done' && card.unseen ? card : undefined
    })
    await until('floor-a read', () => index.state().workers.get('floor-a')?.unseen === false)
    expect(orderWorkers(index.state().workers.values()).map((c) => c.worker)).toEqual(['hand-b', 'floor-a'])

    // seen from the page: herdr.seen = the turn on hc, and the index hears it back from hc
    expect((await post('/chat/api/hand-b/seen', {})).status).toBe(200)
    const read = await hc.call<HcTerminalLike>('terminal.get', { terminal: 'hand-b' })
    expect(read.labels?.['herdr.seen']).toBe(String(done.turn))
    await until('hand-b seen on the index', () => index.state().workers.get('hand-b')?.unseen === false)

    // the first paint of /chat/ links the index script and lists both
    const page = await fetch(`${base}/chat/`)
    const html = await page.text()
    expect(page.status).toBe(200)
    expect(html).toMatch(/<script type="module" src="\/chat\/_\/index-[A-Z0-9]+\.js"><\/script>/)
    expect(html).toContain('href="/chat/hand-b"')
    expect(html).toContain('href="/chat/floor-a"')

    process.stderr.write(`C13-ADOPT hand-b session=${handSession.sessionId} agentPid=${handSession.pid} frontPid=${labelled.foreground?.pid} ` +
      `front=${labelled.foreground?.name} labels=${Object.keys(labelled.labels ?? {}).sort().join(',')} turns=${shown.conversation.turns.length} ` +
      `seen=${read.labels?.['herdr.seen']} indexEvents=${index.events.length} order=${orderWorkers(index.state().workers.values()).map((c) => c.worker).join(',')}\n` +
      `C13-LOG ${logs.filter((l) => l.startsWith('adopted')).join(' | ')}\n`)
  } finally {
    index.close()
  }
}, 120_000)
