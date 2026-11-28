// The page-level end-to-end run (plan P3 C11): ChatService (C7) over hc-client (hcLikeOf, X1) on a private hc core,
// behind chat-web's createChatHandler (C8) on node:http at 127.0.0.1 port 0, with fake-claude (C10) as the worker,
// launched through prepareLaunch and bind. Run it only through page/run-page.mjs, under runtime-test with a private core.
//
// After the launch everything goes over HTTP, as the page does it: the page and its CSP, the SSE stream (folded by the
// page's own pure reducer), POST send, the approval card and POST allow, POST seen, and the guards. Then a headless
// Chromium (over the DevTools protocol on a pipe) opens the page, and types, sends and approves by clicks; the run
// saves a screenshot of the card, a screenshot of the page and the rendered DOM. Exit 0 only when every step passed
// (a browser that cannot start is skipped and said so); 1 when one failed; 2 when it refused to run.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, join, relative } from 'node:path'

import { CHAT_LABELS, ChatService, SEEN_LABEL } from '@factory-floor/chat'
import { chatApprovals } from '@factory-floor/chat/approvals'
import { hcLikeOf } from '@factory-floor/chat/hc-like'
import { connectHc } from '@factory-floor/hc-client'
import {
  CHAT_CALLER, type ApprovalCard, type ChatEvent, type ChatSnapshot, type SendReceipt, type SendState, type WorkerCard,
} from '@factory-floor/chat-model/api'
import type { HcLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import type { ConversationPart, ConversationTurn } from '@factory-floor/chat-model/protocol'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'
import { CHAT_CSP, DEFAULT_ASSETS_DIR, createChatHandler, readManifest } from '@factory-floor/chat-web'
import { applyEvent, fromSnapshot, type ViewState } from '@factory-floor/chat-web/client-logic'

import { Run, sleep, until } from '../src/harness.ts'
import { FAKE_CLAUDE, WORKER, sandboxRefusal } from '../src/run-packages.ts'
import { Page, findChromium, launchChromium, type Browser, type CdpEvent } from './cdp.ts'
import { POST_HEADERS, http, openSse, type SseMessage, type SseStream } from './http.ts'

const CALLER = CHAT_CALLER
const RUN_LIMIT_MS = 240_000
const RESERVED_PORT = 3082
/** The plan's CSP string (P3 §3.3), written out so a drift in CHAT_CSP fails here too. */
const PLAN_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WIDTH = 1100
const HEIGHT = 1400

const textsOf = (turn: ConversationTurn): string[] =>
  turn.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : []))
const toolsOf = (turns: readonly ConversationTurn[]): Extract<ConversationPart, { kind: 'tool' }>[] =>
  turns.flatMap((t) => t.parts.flatMap((p) => (p.kind === 'tool' ? [p] : [])))

/** Waits for an async predicate; throws at the deadline. */
async function untilAsync<T>(pred: () => Promise<T | undefined | null | false>, what: string, timeoutMs = 15_000, everyMs = 100): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await pred()
    if (value !== undefined && value !== null && value !== false) return value
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
    await sleep(everyMs)
  }
}

/** What the page shows, read from its DOM (the selectors are C8's: #chat, .turns > article.turn, .approvals, .pending). */
interface PageView {
  header: string
  status: string | null
  link: string
  visibility: string
  viewport: { width: number; height: number }
  turns: { cls: string; prose: string[]; proseHtml: boolean; text: string }[]
  approvals: { id: string; body: string; buttons: string[] }[]
  pending: { cls: string; text: string }[]
}

const PAGE_VIEW = `(() => {
  const q = (s, el = document) => Array.from(el.querySelectorAll(s))
  const header = document.querySelector('#chat > .header')
  return {
    header: header ? header.textContent : '',
    status: header ? header.dataset.status ?? null : null,
    link: document.querySelector('#chat > .connection')?.textContent ?? '',
    visibility: document.visibilityState,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    turns: q('#chat .turns > article.turn').map((a) => ({
      cls: a.className,
      prose: q('.prose', a).map((p) => p.textContent.trim()),
      proseHtml: q('.prose', a).some((p) => p.querySelector('p, h1, h2, h3, ul, ol, pre, code') !== null),
      text: a.textContent,
    })),
    approvals: q('#chat .approvals > article.approval').map((a) => ({
      id: a.dataset.id ?? '',
      body: a.querySelector('pre.body')?.textContent ?? '',
      buttons: q('button', a).map((b) => b.className + (b.disabled ? ':disabled' : '')),
    })),
    pending: q('#chat .pending li.send').map((li) => ({ cls: li.className, text: li.querySelector('.text')?.textContent ?? '' })),
  }
})()`

/** Every file under `dir`, relative to it. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const path = join(d, name)
      if (statSync(path).isDirectory()) walk(path)
      else out.push(relative(dir, path))
    }
  }
  walk(dir)
  return out.sort()
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const refusal = sandboxRefusal()
  if (refusal) {
    console.error(`run-page: refusing: ${refusal}`)
    return 2
  }
  const outAt = argv.indexOf('--out')
  const outCopy = outAt >= 0 ? argv[outAt + 1] : undefined
  const noBrowser = argv.includes('--no-browser')
  const root = process.env['HC_SANDBOX_ROOT'] as string
  const socket = process.env['HC_SOCKET'] as string
  const home = join(root, 'home')
  const configDir = join(home, 'claude-test')
  const cwd = join(home, 'proj')
  const stateDir = join(root, 'state', 'chat')
  const approvalsDir = join(stateDir, 'approvals')
  const logs = join(root, 'logs')
  for (const dir of [cwd, logs]) mkdirSync(dir, { recursive: true, mode: 0o700 })

  const run = new Run()
  const watchdog = setTimeout(() => {
    console.error(`run-page: the run passed ${RUN_LIMIT_MS} ms; giving up`)
    process.exit(1)
  }, RUN_LIMIT_MS)
  watchdog.unref()

  // ---- what the run records ----------------------------------------------------------------------------------------
  const sendCalls: { at: number; text: string; params: Record<string, unknown>; outcome?: string }[] = []
  const serviceLog: string[] = []
  const hcLog: string[] = []
  const timings: Record<string, number> = {}
  const verbs: Record<string, number> = {}
  const revs: { rev: number; id: string | null; verb: string; at: number }[] = []
  const statusPath: { at: number; status: string; kind?: string; turn: number; seen: number | null }[] = []
  const pendingPath = new Map<string, SendState[]>()
  const approvalEvents: { at: number; cards: ApprovalCard[] }[] = []
  const events: { at: number; ev: ChatEvent }[] = []
  const browserReport: Record<string, unknown> = {}
  const consoleEntries: { kind: string; level?: string; text: string; url?: string }[] = []
  const artifacts: string[] = []
  let hcVersion: string | undefined
  let address: string | undefined
  let port = 0
  let snapRev = 0
  let view: ViewState | undefined
  let buffered: ChatEvent[] = []
  let sseErrors = 0

  const connection = connectHc({ socket, onEnd: (kind, message) => hcLog.push(`line ended: ${kind}: ${message}`) })
  const direct = hcLikeOf(connection)
  // every terminal.send the service makes goes through here: the count per prompt is asserted at the end
  const hc: HcLike = {
    call: async <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T> => {
      if (method !== 'terminal.send') return direct.call<T>(method, params, opts)
      const entry: (typeof sendCalls)[number] = { at: run.ms(), text: String(params?.['text']), params: { ...params } }
      sendCalls.push(entry)
      try {
        const reply = await direct.call<T>(method, params, opts)
        entry.outcome = 'replied'
        return reply
      } catch (error) {
        entry.outcome = `error ${(error as { kind?: string }).kind ?? ''}`
        throw error
      }
    },
    subscribe: (handlers) => direct.subscribe(handlers),
  }

  const onSse = (m: SseMessage): void => {
    if (m.event !== 'message') return
    let ev: ChatEvent
    try { ev = JSON.parse(m.data) as ChatEvent } catch { sseErrors++; return }
    events.push({ at: run.ms(), ev })
    if (ev.type === 'conversation') {
      verbs[ev.change.verb] = (verbs[ev.change.verb] ?? 0) + 1
      revs.push({ rev: ev.rev, id: m.id, verb: ev.change.verb, at: run.ms() })
    }
    if (ev.type === 'worker') {
      const w = ev.worker
      const last = statusPath.at(-1)
      if (!last || last.status !== w.status || last.turn !== w.turn || last.seen !== w.seenTurn || last.kind !== w.blockedKind) {
        statusPath.push({ at: run.ms(), status: w.status, ...(w.blockedKind ? { kind: w.blockedKind } : {}), turn: w.turn, seen: w.seenTurn })
      }
    }
    if (ev.type === 'pending') {
      for (const p of ev.pending) {
        const path = pendingPath.get(p.clientId) ?? []
        if (path.at(-1) !== p.state) path.push(p.state)
        pendingPath.set(p.clientId, path)
      }
    }
    if (ev.type === 'approvals') approvalEvents.push({ at: run.ms(), cards: ev.approvals })
    if (view) view = applyEvent(view, ev)
    else buffered.push(ev)
  }

  const reader = createClaudeReader({ home, env: {} })
  let service: ChatService | undefined
  let server: Server | undefined
  let stream: SseStream | undefined
  let browser: Browser | undefined
  let binding: { path: string; sessionId: string } | undefined
  const workerPath = encodeURIComponent(WORKER)
  const api = (tail: string): string => `/chat/api/${workerPath}/${tail}`
  const post = (tail: string, body: unknown, headers: Record<string, string> = POST_HEADERS) =>
    http(port, 'POST', api(tail), { headers, body })
  const delivered = (clientId: string): boolean => pendingPath.get(clientId)?.includes('delivered') === true
  const card = (): WorkerCard | undefined => view?.worker

  const step = run.step.bind(run)
  const check = run.check.bind(run)

  try {
    await step('core: a private hc core answers hc-client on the framed transport', async () => {
      const status = await direct.call<{ version?: string }>('server.status')
      hcVersion = status?.version
      check(status?.version === '0.1.22', 'server.status: hc 0.1.22', { version: status?.version })
    })

    await step('client: the page bundle is built (dist/client manifest)', async () => {
      if (!readManifest(DEFAULT_ASSETS_DIR)) {
        // build.mjs has no typings: load it by a computed specifier
        const spec = '@factory-floor/chat-web/build'
        const { buildClient } = (await import(spec)) as { buildClient(o: { quiet: boolean }): Promise<unknown> }
        await buildClient({ quiet: true })
      }
      const manifest = readManifest(DEFAULT_ASSETS_DIR)
      check(typeof manifest?.js === 'string' && typeof manifest.css === 'string', 'manifest names the hashed js and css', manifest)
    })

    await step('serve: ChatService over hc-client (hcLikeOf) behind createChatHandler on 127.0.0.1, port 0', async () => {
      service = new ChatService({
        hc, readers: [reader], approvals: chatApprovals({ runtimeDir: null }), stateDir, caller: CALLER,
        log: (line) => serviceLog.push(line),
      })
      await until(() => service!.connected, 'the service\'s hc subscription')
      const handler = createChatHandler(service, { log: (line) => serviceLog.push(`web: ${line}`) })
      server = createServer((req, res) => {
        handler(req, res).catch((error: unknown) => {
          serviceLog.push(`request failed: ${String(error)}`)
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
      })
      await new Promise<void>((resolve, reject) => {
        server!.once('error', reject)
        server!.listen(0, '127.0.0.1', () => resolve())
      })
      const addr = server.address() as AddressInfo
      port = addr.port
      check(addr.address === '127.0.0.1' && port > 0 && port !== RESERVED_PORT, 'bound to 127.0.0.1 on an ephemeral port, not 3082', { address: addr.address, port })
    })

    await step('launch: prepareLaunch decorates, terminal.run starts fake-claude, bind writes the labels', async () => {
      const env = {
        CLAUDE_CONFIG_DIR: configDir,
        FAKE_CLAUDE_LOG: join(logs, 'fake-claude.log'),
        FAKE_CLAUDE_STEP_MS: process.env['FAKE_CLAUDE_STEP_MS'] ?? '300',
      }
      // a wrapper launch: `node fake-claude.mjs` with argStart 2, harness claude and the version (C7 handoff)
      const prepared = await service!.prepareLaunch({
        harness: 'claude', argv: [process.execPath, FAKE_CLAUDE], argStart: 2, version: '2.1.331', cwd, env, worker: WORKER,
      })
      const extra = prepared.argv.slice(2)
      const settings = extra[extra.indexOf('--settings') + 1] ?? ''
      const session = extra[extra.indexOf('--session-id') + 1] ?? ''
      check(prepared.argv[0] === process.execPath && prepared.argv[1] === FAKE_CLAUDE, 'the wrapper is kept in front', prepared.argv.slice(0, 2).map((a) => basename(a)))
      check(extra.includes('--settings') && settings.startsWith(`${approvalsDir}/`) && (statSync(settings).mode & 0o777) === 0o600,
        '--settings <private 0600 file in the hub folder>', extra.map((a) => a.startsWith(root) ? relative(root, a) : a))
      check(UUID.test(session) && prepared.binding?.sessionId === session, '--session-id <uuid> = the binding\'s session')
      check(prepared.binding?.path === join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`),
        'the binding names <CLAUDE_CONFIG_DIR>/projects/<projectDir(cwd)>/<session>.jsonl', prepared.binding && relative(root, prepared.binding.path))
      if (!prepared.binding) throw new Error('prepareLaunch gave no binding')
      binding = prepared.binding
      const t = await direct.call<HcTerminalLike>('terminal.run', {
        argv: prepared.argv, cwd, env: prepared.env, name: WORKER, caller: CALLER, size: { cols: 120, rows: 40 },
      })
      address = t['address'] as string | undefined
      check(typeof address === 'string' && t['state'] === 'live', 'a live terminal', { address, state: t['state'] })
      await service!.bind(WORKER, prepared.binding)
      const got = await direct.call<HcTerminalLike>('terminal.get', { terminal: address })
      check(got.labels?.[CHAT_LABELS.harness] === 'claude' && got.labels[CHAT_LABELS.session] === session && got.labels[CHAT_LABELS.config] === configDir,
        `bind wrote ${CHAT_LABELS.harness}, ${CHAT_LABELS.session} and ${CHAT_LABELS.config}`, got.labels && Object.keys(got.labels))
    })

    await step('workers: GET /chat/api/workers lists the worker idle, bound, harness claude', async () => {
      const w = await untilAsync(async () => {
        const r = await http(port, 'GET', '/chat/api/workers')
        const cards = r.status === 200 ? r.json as WorkerCard[] : []
        return cards.find((c) => c.worker === WORKER && c.status === 'idle')
      }, 'the worker card to show idle', 15_000, 100)
      check(w.harness === 'claude' && w.turn === 0 && w.id === address, 'card: harness claude, turn 0, its hc address', { harness: w.harness, turn: w.turn, id: w.id })
      const snap = await http(port, 'GET', api('snapshot'))
      const s = snap.json as ChatSnapshot
      check(snap.status === 200 && s.worker.bound === true && s.worker.source === 'claude-jsonl', 'the snapshot binds it: bound, source claude-jsonl', { bound: s.worker.bound, source: s.worker.source })
    })

    await step('page: GET /chat/<worker> is 200 with the exact CSP; the bundle is served', async () => {
      const page = await http(port, 'GET', `/chat/${workerPath}`)
      const csp = page.headers['content-security-policy']
      check(page.status === 200 && String(page.headers['content-type']).startsWith('text/html'), 'GET /chat/<worker>: 200 text/html', { status: page.status })
      check(csp === CHAT_CSP && csp === PLAN_CSP, 'Content-Security-Policy is exactly the plan\'s string', csp)
      check(page.headers['x-frame-options'] === 'DENY' && page.headers['x-content-type-options'] === 'nosniff', 'X-Frame-Options DENY, nosniff')
      check(/id="chat"/.test(page.text) && page.text.includes(`data-worker="${WORKER}"`), 'the page holds #chat for this worker')
      const js = /src="([^"]+\.js)"/.exec(page.text)?.[1]
      const asset = js ? await http(port, 'GET', js) : undefined
      check(asset?.status === 200 && /javascript/.test(String(asset.headers['content-type'])), 'its hashed script is served', { js, status: asset?.status })
    })

    await step('follow: the SSE stream opens with ready; the snapshot seeds the page reducer', async () => {
      stream = await openSse(port, api('events'), onSse)
      check(stream.status === 200 && String(stream.headers['content-type']).startsWith('text/event-stream'), 'events: 200 text/event-stream', { status: stream.status })
      await until(() => stream!.parser.messages.find((m) => m.event === 'ready'), 'the ready message')
      const r = await http(port, 'GET', api('snapshot'))
      const snap = r.json as ChatSnapshot
      snapRev = snap.rev
      view = fromSnapshot(snap)
      for (const ev of buffered) view = applyEvent(view, ev)
      buffered = []
      check(r.status === 200 && snap.conversation.turns.length === 0 && typeof snap.rev === 'number', 'snapshot: no turns yet, a rev', { turns: snap.conversation.turns.length, rev: snap.rev })
    })

    await step('say hello: POST send; conversation appends over SSE; the pending item reaches delivered', async () => {
      const t0 = run.ms()
      const r = await post('send', { text: 'say hello', clientId: 'page-say' })
      const receipt = r.json as SendReceipt
      check(r.status === 200 && ['queued', 'sending', 'accepted'].includes(receipt.state), 'POST send: 200, the press is taken', receipt)
      await until(() => delivered('page-say'), 'page-say delivered (pending events)', 20_000)
      timings['sayDeliveredMs'] = run.ms() - t0
      await until(() => card()?.status === 'done' && view!.turns.some((t) => t.role === 'assistant' && textsOf(t).includes('hello')), 'the answer and done', 20_000)
      const user = view!.turns.find((t) => t.role === 'user')
      const answer = view!.turns.find((t) => t.role === 'assistant')
      check(user !== undefined && textsOf(user).join('') === 'say hello', 'the page state holds the user turn "say hello"')
      check(answer !== undefined && textsOf(answer).join('') === 'hello', 'and the assistant turn "hello"')
      check(view!.stale === false, 'the reducer never saw a rev gap (not stale)')
      const mine = revs.filter((x) => x.rev > snapRev)
      check(mine.length > 0 && mine.every((x, i) => x.rev === snapRev + i + 1 && x.id === String(x.rev)), 'conversation events: rev = previous + 1 from the snapshot\'s, SSE id = rev', mine.map((x) => x.rev))
      // The first read of a new transcript is one replace (the service's 'open'). Whether 'say hello' and 'hello' land
      // in that replace or in appends after it depends on when the follower first reads the file (measured 26 Nov
      // 02:13 under load 6: one replace held both). So here only the order is pinned; the approval step below, on a
      // transcript already open, requires appends.
      const firstIncremental = mine.findIndex((x) => x.verb !== 'replace')
      check(firstIncremental === -1 || mine.slice(firstIncremental).every((x) => x.verb === 'append' || x.verb === 'patch-last'),
        'a replace only while the transcript opens, then appends or patches of the last turn', mine.map((x) => x.verb))
      check(JSON.stringify(pendingPath.get('page-say')) === JSON.stringify(['sending', 'accepted', 'delivered']), 'pending: sending, accepted, delivered', pendingPath.get('page-say'))
      const path = statusPath.filter((s) => s.at >= t0).map((s) => s.status)
      check(path.includes('working') && path.lastIndexOf('done') > path.indexOf('working'), 'worker events: working, then done', path)
    })

    await step('approval: "run echo hi" makes an approvals event; POST allow; the tool result arrives', async () => {
      const t0 = run.ms()
      const r = await post('send', { text: 'run echo hi', clientId: 'page-allow' })
      check(r.status === 200, 'POST send: 200', r.json)
      const held = await until(() => approvalEvents.find((e) => e.at >= t0 && e.cards.length === 1)?.cards[0], 'an approvals event with one card', 20_000)
      await until(() => card()?.status === 'blocked' && card()?.blockedKind === 'permission', 'the card blocked (permission)')
      check(held.tool === 'Bash' && held.title === 'Bash command' && held.body.includes('echo hi') && held.worker === WORKER, 'card: Bash command, echo hi', { tool: held.tool, title: held.title, body: held.body })
      check(view!.approvals.length === 1 && view!.approvals[0]?.id === held.id, 'the page state shows the one card')
      const tAllow = run.ms()
      const a = await post(`approvals/${encodeURIComponent(held.id)}`, { decision: 'allow' })
      check(a.status === 200, 'POST approvals/<id> allow: 200', a.json)
      await until(() => statusPath.find((s) => s.at >= tAllow && s.status !== 'blocked'), 'the status to leave blocked', 20_000)
      timings['allowToLeaveBlockedMs'] = (statusPath.find((s) => s.at >= tAllow && s.status !== 'blocked')?.at ?? tAllow) - tAllow
      await until(() => approvalEvents.some((e) => e.at >= tAllow && e.cards.length === 0), 'an approvals event with no card')
      await until(() => toolsOf(view!.turns).some((p) => p.output.includes('ran: echo hi')), 'the tool result in the page state', 20_000)
      await until(() => card()?.status === 'done', 'done', 20_000)
      const tool = toolsOf(view!.turns).find((p) => p.output.includes('ran: echo hi'))
      check(tool?.name === 'Bash' && tool.error !== true && tool.state === 'ok', 'tool part: Bash, ran: echo hi, ok', tool && { name: tool.name, state: tool.state, output: tool.output })
      check(view!.approvals.length === 0, 'no card left on the page state')
      const again = await post(`approvals/${encodeURIComponent(held.id)}`, { decision: 'allow' })
      check(again.status === 404, 'a second answer to the same card is 404 (answered once)', { status: again.status, body: again.json })
      check(delivered('page-allow'), 'the prompt was delivered', pendingPath.get('page-allow'))
      const changes = revs.filter((x) => x.at >= t0).map((x) => x.verb)
      check(changes.length > 0 && changes.every((v) => v === 'append' || v === 'patch-last'),
        'on the open transcript the new turns came as appends (or patches of the last turn), never a replace', changes)
    })

    await step('seen: POST seen; terminal.get shows herdr.seen equal to the turn', async () => {
      const r = await post('seen', {})
      check(r.status === 200, 'POST seen: 200', r.json)
      const t = await untilAsync(async () => {
        const got = await direct.call<HcTerminalLike>('terminal.get', { terminal: address })
        return got.labels?.[SEEN_LABEL] !== undefined ? got : undefined
      }, 'the seen label')
      check(t.labels?.[SEEN_LABEL] === String(t.turn), `terminal.get: ${SEEN_LABEL} = turn`, { seen: t.labels?.[SEEN_LABEL], turn: t.turn })
      await until(() => card()?.seenTurn === t.turn && card()?.status === 'idle' && card()?.unseen === false, 'a worker event: idle, seenTurn = turn')
      check(true, 'the page state shows idle, seen = turn', { status: card()?.status, seenTurn: card()?.seenTurn, turn: card()?.turn })
    })

    await step('guards: a POST without x-ff-chat is 403 and sends nothing; the other guards hold', async () => {
      const before = sendCalls.length
      const noHeader = await post('send', { text: 'say nope', clientId: 'page-guard' }, { 'content-type': 'application/json' })
      check(noHeader.status === 403, 'POST send without x-ff-chat: 403', { status: noHeader.status, body: noHeader.json })
      const cross = await post('send', { text: 'say nope', clientId: 'page-guard2' }, { ...POST_HEADERS, origin: 'http://evil.example' })
      check(cross.status === 403, 'POST with a foreign Origin: 403', { status: cross.status })
      const plain = await post('send', 'say nope', { 'content-type': 'text/plain', 'x-ff-chat': '1' })
      check(plain.status === 415, 'POST text/plain: 415', { status: plain.status })
      const host = await http(port, 'GET', `/chat/${workerPath}`, { headers: { host: `evil.example:${port}` } })
      check(host.status === 403, 'a foreign Host: 403 (DNS rebinding)', { status: host.status })
      const missing = await http(port, 'GET', '/chat/api/no-such-worker/snapshot')
      check(missing.status === 404, 'an unknown worker: 404', { status: missing.status })
      await sleep(300)
      check(sendCalls.length === before && !pendingPath.has('page-guard') && !pendingPath.has('page-guard2'), 'no terminal.send and no pending item came of them', { calls: sendCalls.length - before })
    })

    // ---- the browser ---------------------------------------------------------------------------------------------
    const chromium = noBrowser ? undefined : findChromium()
    let browserSkip: string | null = noBrowser ? '--no-browser' : chromium ? null : 'no chromium in /nix/store (and FF_E2E_CHROMIUM unset)'
    if (chromium && !browserSkip) {
      try {
        const t0 = Date.now()
        browser = await launchChromium({
          executable: chromium, userDataDir: join(root, 'chromium-profile'), width: WIDTH, height: HEIGHT,
          logFile: join(logs, 'chromium.log'),
        })
        browserReport['launchMs'] = Date.now() - t0
        browserReport['version'] = browser.version
        browserReport['executable'] = chromium
      } catch (error) {
        browserSkip = `chromium did not start: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    if (browserSkip) {
      browserReport['skipped'] = browserSkip
      console.log(`SKIP browser: ${browserSkip}`)
    }

    const shot = (name: string): string => join(logs, name)
    if (browser) {
      await step('browser: headless Chromium renders the page, then types, sends and approves by clicks', async () => {
        const page = await Page.open(browser!.cdp)
        page.on((e: CdpEvent) => {
          if (e.method === 'Runtime.consoleAPICalled') {
            const args = (e.params['args'] as { value?: unknown; description?: string }[] | undefined) ?? []
            consoleEntries.push({ kind: 'console', level: String(e.params['type']), text: args.map((a) => String(a.value ?? a.description ?? '')).join(' ') })
          } else if (e.method === 'Runtime.exceptionThrown') {
            const d = e.params['exceptionDetails'] as { text?: string; exception?: { description?: string } } | undefined
            consoleEntries.push({ kind: 'exception', text: d?.exception?.description ?? d?.text ?? 'exception' })
          } else if (e.method === 'Log.entryAdded') {
            const entry = e.params['entry'] as { level?: string; text?: string; source?: string; url?: string } | undefined
            consoleEntries.push({ kind: `log:${entry?.source ?? '?'}`, level: entry?.level ?? '', text: entry?.text ?? '', ...(entry?.url ? { url: entry.url } : {}) })
          }
        })
        await page.send('Page.enable')
        await page.send('Runtime.enable')
        await page.send('Log.enable')
        await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
        // headless keeps room for window chrome: --window-size 1100x1400 gives a 1100x1257 viewport (measured)
        await page.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
        const url = `http://127.0.0.1:${port}/chat/${workerPath}`
        const tNav = Date.now()
        await page.send('Page.navigate', { url })
        const read = () => page.evaluate<PageView>(PAGE_VIEW)

        // 1. Render: the conversation so far, from the snapshot, Words for the answer
        const first = await untilAsync(async () => {
          const v = await read().catch(() => undefined)
          return v && v.turns.some((t) => t.cls.includes('assistant') && t.prose.includes('hello')) && v.turns.some((t) => t.text.includes('ran: echo hi')) ? v : undefined
        }, 'the rendered conversation', 20_000)
        browserReport['renderMs'] = Date.now() - tNav
        check(first.viewport.width === WIDTH && first.viewport.height === HEIGHT, `the viewport is ${WIDTH}x${HEIGHT}`, first.viewport)
        check(first.turns.filter((t) => t.cls.includes('user')).length === 2 && first.turns.filter((t) => t.cls.includes('assistant')).length >= 1,
          'article.turn.user x2 and the assistant turns', first.turns.map((t) => t.cls))
        check(first.turns.some((t) => t.cls.includes('assistant') && t.prose.includes('hello') && t.proseHtml), 'the answer "hello" is rendered by Words (a .prose with block elements)')
        check(first.header.includes(WORKER) && first.status === 'idle', 'header: the worker, idle', first.header)
        check(first.visibility === 'visible', 'the page is visible (so it may mark seen)', first.visibility)

        // 2. Send by the composer: type into the textarea, click Send
        const tSend = Date.now()
        await page.type('form.composer textarea', 'say from the page')
        await page.click('form.composer button.send')
        const sent = await untilAsync(async () => {
          const v = await read()
          // done, or idle at once: the page marks the worker seen itself while it is visible and at the end
          return v.turns.some((t) => t.cls.includes('assistant') && t.prose.includes('from the page')) && v.pending.some((p) => p.text === 'say from the page' && p.cls.includes('delivered')) && (v.status === 'done' || v.status === 'idle') ? v : undefined
        }, 'the page\'s own send answered and delivered', 20_000)
        browserReport['sendToAnswerMs'] = Date.now() - tSend
        check(sent.pending.find((p) => p.text === 'say from the page')?.cls === 'send delivered', 'li.send.delivered for the page\'s send', sent.pending)
        check(sendCalls.filter((c) => c.text === 'say from the page').length === 1, 'the click made exactly one terminal.send')
        const boxValue = await page.evaluate<string>(`document.querySelector('form.composer textarea').value`)
        check(boxValue === '', 'the box was cleared once the server took the message')

        // 3. Approve by the card: run a command, wait for the card, click Allow
        const tRun = Date.now()
        await page.type('form.composer textarea', 'run echo page')
        await page.click('form.composer button.send')
        const blocked = await untilAsync(async () => {
          const v = await read()
          return v.approvals.some((a) => a.body.includes('echo page')) && v.status === 'blocked' ? v : undefined
        }, 'the approval card on the page', 20_000)
        browserReport['runToCardMs'] = Date.now() - tRun
        const shownCard = blocked.approvals[0]
        check(shownCard !== undefined && shownCard.buttons.join(',') === 'allow,deny', 'article.approval[data-id] with button.allow and button.deny', shownCard)
        check(blocked.header.includes('blocked'), 'header: blocked', blocked.header)
        await sleep(300) // let the card's layout settle for the picture
        const approvalShot = await page.screenshot(shot('C11-approval.png'))
        artifacts.push('C11-approval.png')
        browserReport['approvalShot'] = approvalShot
        const tClick = Date.now()
        await page.click('article.approval button.allow')
        const answered = await untilAsync(async () => {
          const v = await read()
          return v.approvals.length === 0 && v.turns.some((t) => t.text.includes('ran: echo page')) && (v.status === 'done' || v.status === 'idle') ? v : undefined
        }, 'the card gone and the tool result on the page', 20_000)
        browserReport['allowToResultMs'] = Date.now() - tClick
        check(answered.turns.some((t) => t.text.includes('ran: echo page')), 'the tool result "ran: echo page" is on the page')

        // 4. Seen: the page marks the worker seen itself when it is visible and scrolled to the end
        const seen = await untilAsync(async () => {
          const got = await direct.call<HcTerminalLike>('terminal.get', { terminal: address })
          return got.status?.state === 'done' && got.labels?.[SEEN_LABEL] === String(got.turn) ? got : undefined
        }, 'the page to write herdr.seen = turn', 15_000, 200)
        check(seen.labels?.[SEEN_LABEL] === String(seen.turn), `the page wrote ${SEEN_LABEL} = turn by itself`, { seen: seen.labels?.[SEEN_LABEL], turn: seen.turn })
        const settled = await untilAsync(async () => { const v = await read(); return v.status === 'idle' ? v : undefined }, 'the header to show idle')

        // the evidence: the DOM and two pictures
        const dom = await page.evaluate<string>('document.documentElement.outerHTML')
        writeFileSync(shot('C11-page.dom.html'), `<!doctype html>\n${dom}\n`)
        artifacts.push('C11-page.dom.html')
        check(/<article class="turn assistant[^"]*"/.test(dom) && dom.includes('from the page') && dom.includes('ran: echo page') && dom.includes('class="prose answer'),
          'the dumped DOM holds the rendered answers and the tool results', { bytes: dom.length })
        await page.evaluate('window.scrollTo(0, 0)')
        browserReport['pageShot'] = await page.screenshot(shot('C11-page.png'))
        artifacts.push('C11-page.png')
        browserReport['final'] = { header: settled.header, turns: settled.turns.map((t) => ({ cls: t.cls, prose: t.prose })), pending: settled.pending }
        // the browser asks for /favicon.ico by itself; the floor serves only /chat, so that one 404 is expected
        const favicon = (e: (typeof consoleEntries)[number]): boolean => e.kind === 'log:network' && (e.url ?? '').endsWith('/favicon.ico')
        const exceptions = consoleEntries.filter((e) => (e.kind === 'exception' || e.level === 'error') && !favicon(e))
        const csp = consoleEntries.filter((e) => /Content Security Policy|Refused to/i.test(e.text))
        check(exceptions.length === 0, 'no page exception and no console error', exceptions)
        check(csp.length === 0, 'no CSP violation under the page\'s policy (Words\' Wasm included)', csp)
      })
    }

    await step('sends: exactly one terminal.send per prompt, never forced, every prompt delivered', async () => {
      const prompts = ['say hello', 'run echo hi', ...(browser ? ['say from the page', 'run echo page'] : [])]
      const per = prompts.map((text) => sendCalls.filter((c) => c.text === text).length)
      check(sendCalls.length === prompts.length && per.every((n) => n === 1), 'one terminal.send per prompt', { calls: sendCalls.length, per })
      check(sendCalls.every((c) => c.params['force'] === undefined && c.params['caller'] === CALLER && c.params['wait'] === false), 'no force, caller floor:chat, wait false')
      check(sendCalls.every((c) => c.outcome === 'replied'), 'hc answered every send', sendCalls.map((c) => c.outcome))
      const states = [...pendingPath.entries()].map(([id, path]) => ({ id, path }))
      check(states.length === prompts.length && states.every((s) => s.path.at(-1) === 'delivered' && !s.path.includes('uncertain') && !s.path.includes('refused')),
        'every prompt ended delivered; none uncertain or refused', states)
    })

    await step('close: terminal.kill shows closed over SSE; nothing was installed outside the hub folder', async () => {
      const t0 = run.ms()
      await direct.call('terminal.kill', { terminal: address })
      await until(() => statusPath.find((s) => s.at >= t0 && s.status === 'closed'), 'a worker event: closed')
      check(card()?.status === 'closed', 'the page state shows closed')
      const config = filesUnder(configDir)
      check(binding !== undefined && config.length === 1 && config[0] === relative(configDir, binding.path), 'the config dir holds only the transcript', config.map((f) => f.replace(binding?.sessionId ?? '', '<session>')))
      check(!filesUnder(home).some((f) => basename(f) === 'settings.json'), 'no settings.json anywhere under HOME')
      check(sseErrors === 0 && (stream?.parser.comments ?? 0) >= 0, 'every SSE message parsed', { errors: sseErrors, messages: stream?.parser.messages.length })
    })
  } finally {
    if (browser) await browser.close().catch(() => {})
    stream?.close()
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server!.close(() => resolve()))
    }
    if (service) await service.close().catch(() => {})
    try {
      const t = address !== undefined ? await direct.call<HcTerminalLike>('terminal.get', { terminal: address }) : undefined
      if (t && t['state'] === 'live') await direct.call('terminal.kill', { terminal: address })
    } catch { /* the core is going */ }
    connection.close()
    clearTimeout(watchdog)
  }

  const report = {
    wp: 'C11', ok: run.ok, durationMs: run.ms(), hc: hcVersion ?? null, worker: WORKER, address: address ?? null, port,
    timings, browser: browserReport, artifacts,
    sends: sendCalls.map((c) => ({ at: c.at, text: c.text, if: c.params['if'] ?? null, outcome: c.outcome ?? null })),
    pending: Object.fromEntries(pendingPath), status: statusPath, conversation: { verbs, revs: revs.map((r) => r.rev), snapshotRev: snapRev },
    approvals: approvalEvents.map((e) => ({ at: e.at, cards: e.cards.map((c) => ({ tool: c.tool, title: c.title, body: c.body })) })),
    sse: { messages: stream?.parser.messages.length ?? 0, events: events.length, heartbeats: stream?.parser.comments ?? 0 },
    console: consoleEntries, serviceLog, hcLog, steps: run.steps,
  }
  const text = `${JSON.stringify(report, null, 2)}\n`
  writeFileSync(join(logs, 'report.json'), text)
  if (outCopy) {
    mkdirSync(outCopy, { recursive: true })
    writeFileSync(join(outCopy, 'C11-report.json'), text)
    for (const name of artifacts) copyFileSync(join(logs, name), join(outCopy, name))
  }
  const passed = run.steps.filter((s) => s.ok).length
  console.log(`run-page: ${run.ok ? 'all passed' : 'FAILED'}: ${passed}/${run.steps.length} steps in ${run.ms()} ms${browserReport['skipped'] ? ` (browser skipped: ${String(browserReport['skipped'])})` : ''}; report ${join(logs, 'report.json')}${outCopy ? `; copies in ${outCopy}` : ''}`)
  console.log(`run-page: timings ${JSON.stringify({ ...timings, ...Object.fromEntries(Object.entries(browserReport).filter(([k]) => k.endsWith('Ms'))) })}`)
  return run.ok ? 0 : 1
}

