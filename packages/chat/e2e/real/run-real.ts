// The real-Claude proof (plan P3 C12): ONE real Claude Code worker (haiku, CLAUDE_CONFIG_DIR = the account named by
// E2E_CLAUDE_CONFIG_DIR) on a private hc core, launched through ChatService.prepareLaunch and bind, then read, followed,
// prompted, approved and denied over the page's HTTP API, exactly as C11 drives fake-claude. Run it only through
// real/run-real.mjs under runtime-test with a private core (packages/chat/e2e/README.md).
//
// Limits (the plan's live gate): five short turns at most (a hard counter refuses a sixth send); a step that fails
// twice ends the run, and most steps get one attempt only; the terminal is killed at the end (and dies with the
// sandbox in any case). CLAUDE_CONFIG_DIR goes only into terminal.run's env, never to the core. Nothing reads or
// prints credentials: the run hashes settings.json, stats .claude.json (mtime only) and reads only the one new
// transcript this launch writes. --fake runs the same steps against fake-claude, with nothing under the account's config directory.
//
// What it measures (written to measured.md and report.json): whether --session-id is honoured, whether the private
// --settings hooks fire, which OSC 7501 states hc reports for claude-code, the time from allow to the status leaving
// blocked, whether the sends are reconciled to delivered, and whether settings.json is unchanged.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, delimiter, isAbsolute, join, relative } from 'node:path'

import { CHAT_LABELS, ChatService, SEEN_LABEL } from '@factory-floor/chat'
import { chatApprovals } from '@factory-floor/chat/approvals'
import { hcLikeOf } from '@factory-floor/chat/hc-like'
import { connectHc } from '@factory-floor/hc-client'
import {
  CHAT_CALLER, type ApprovalCard, type ChatEvent, type ChatSnapshot, type SendReceipt, type SendState, type WorkerCard,
} from '@factory-floor/chat-model/api'
import type { HcEventLike, HcLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import type { ConversationPart, ConversationTurn } from '@factory-floor/chat-model/protocol'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'
import { createChatHandler } from '@factory-floor/chat-web'
import { applyEvent, fromSnapshot, type ViewState } from '@factory-floor/chat-web/client-logic'

import { Run, sleep, until } from '../src/harness.ts'
import { FAKE_CLAUDE, sandboxRefusal } from '../src/run-packages.ts'
import { POST_HEADERS, http, openSse, type SseMessage, type SseStream } from '../page/http.ts'

const CALLER = CHAT_CALLER
const RUN_LIMIT_MS = 600_000
const RESERVED_PORT = 3082
const MAX_TURNS = 5
const WORKER = 'real-claude-1'
/**
 * The account the real run spends: E2E_CLAUDE_CONFIG_DIR, an absolute path, and nothing else. A run with no account named
 * refuses, so it never picks one. It is only ever passed in terminal.run's env.
 */
export function realConfigDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const given = env['E2E_CLAUDE_CONFIG_DIR']
  return given && isAbsolute(given) ? given : null
}
const REAL_CWD = '/tmp/agency-real-claude-cwd'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g

/** The prompts, real and fake (fake-claude's grammar is `say <text>` and `run <cmd>`). */
const PROMPTS = {
  real: {
    pong: 'Reply with the single word PONG.',
    run: (cmd: string) => `Run the shell command: ${cmd}`,
  },
  fake: {
    pong: 'say PONG',
    run: (cmd: string) => `run ${cmd}`,
  },
}
/** The probe commands: echo first (the plan's), touch when Claude runs echo without asking (a read-only command). */
const PROBES = {
  echo: { allow: 'echo ff-approval-probe', deny: 'echo ff-deny-probe' },
  touch: { allow: 'touch ff-approval-probe.txt', deny: 'touch ff-deny-probe.txt' },
} as const
type ProbeKind = keyof typeof PROBES

const textsOf = (turn: ConversationTurn): string[] =>
  turn.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : []))
type ToolPart = Extract<ConversationPart, { kind: 'tool' }>
const toolsOf = (turns: readonly ConversationTurn[]): ToolPart[] =>
  turns.flatMap((t) => t.parts.flatMap((p) => (p.kind === 'tool' ? [p] : [])))
const redact = (text: string): string => text.replace(EMAIL, '<email>')
const short = (text: unknown, n = 160): string => {
  const s = typeof text === 'string' ? text : JSON.stringify(text) ?? ''
  return redact(s.length > n ? `${s.slice(0, n)}…` : s)
}

/** Waits for an async predicate; throws at the deadline. */
async function untilAsync<T>(pred: () => Promise<T | undefined | null | false>, what: string, timeoutMs = 15_000, everyMs = 250): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await pred()
    if (value !== undefined && value !== null && value !== false) return value
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
    await sleep(everyMs)
  }
}

/** sha256 of a file's bytes (through a link), or 'absent'. */
function sha256Of(path: string): string {
  try {
    return createHash('sha256').update(readFileSync(realpathSync(path))).digest('hex')
  } catch {
    return 'absent'
  }
}

/** mtime of a file, or null; the content is never read (it holds account facts). */
function mtimeOf(path: string): number | null {
  try { return statSync(path).mtimeMs } catch { return null }
}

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

/** The first executable `name` on PATH. */
function onPath(name: string, path = process.env['PATH'] ?? ''): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch { /* not here */ }
  }
  return undefined
}

/** A new, empty cwd: the plan's path when it is free, else a numbered sibling (a rerun never reuses a project dir). */
function freshCwd(base: string): string {
  for (let n = 0; n < 100; n++) {
    const dir = n === 0 ? base : `${base}-${n + 1}`
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      return dir
    }
  }
  throw new Error(`no free cwd beside ${base}`)
}

/** What one JSONL transcript says about itself (its own records only; texts are not kept). */
function transcriptFacts(path: string, sessionId: string): Record<string, unknown> {
  if (!existsSync(path)) return { exists: false }
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
  let withId = 0
  let matching = 0
  const types: Record<string, number> = {}
  const models = new Set<string>()
  const versions = new Set<string>()
  const permissionModes = new Set<string>()
  for (const line of lines) {
    let rec: Record<string, unknown>
    try { rec = JSON.parse(line) as Record<string, unknown> } catch { types['<unparsed>'] = (types['<unparsed>'] ?? 0) + 1; continue }
    const type = String(rec['type'] ?? '?')
    types[type] = (types[type] ?? 0) + 1
    if (typeof rec['sessionId'] === 'string') {
      withId++
      if (rec['sessionId'] === sessionId) matching++
    }
    const message = rec['message'] as { model?: unknown } | undefined
    if (typeof message?.model === 'string') models.add(message.model)
    if (typeof rec['version'] === 'string') versions.add(rec['version'])
    if (typeof rec['permissionMode'] === 'string') permissionModes.add(rec['permissionMode'])
  }
  return {
    exists: true, records: lines.length, withSessionId: withId, matchingSessionId: matching, types,
    models: [...models], versions: [...versions], permissionModes: [...permissionModes],
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const refusal = sandboxRefusal()
  if (refusal) {
    console.error(`run-real: refusing: ${refusal}`)
    return 2
  }
  const outAt = argv.indexOf('--out')
  const outCopy = outAt >= 0 ? argv[outAt + 1] : undefined
  const fake = argv.includes('--fake')
  const realAccount = realConfigDir()
  if (!fake && realAccount === null) {
    console.error('run-real: refusing: set E2E_CLAUDE_CONFIG_DIR to the absolute path of the account this run may spend (or pass --fake)')
    return 2
  }
  const root = process.env['HC_SANDBOX_ROOT'] as string
  const socket = process.env['HC_SOCKET'] as string
  const home = join(root, 'home')
  const configDir = fake || realAccount === null ? join(home, 'claude-test') : realAccount
  const settingsPath = join(configDir, 'settings.json')
  const globalConfigPath = join(configDir, '.claude.json')
  const stateDir = join(root, 'state', 'chat')
  const approvalsDir = join(stateDir, 'approvals')
  const logs = join(root, 'logs')
  mkdirSync(logs, { recursive: true, mode: 0o700 })
  const prompts = fake ? PROMPTS.fake : PROMPTS.real

  const run = new Run()
  let killTerminal: (() => Promise<void>) | undefined
  const watchdog = setTimeout(() => {
    console.error(`run-real: the run passed ${RUN_LIMIT_MS} ms; giving up (the sandbox kills the worker)`)
    void (killTerminal?.() ?? Promise.resolve()).finally(() => process.exit(1))
  }, RUN_LIMIT_MS)
  watchdog.unref()

  // ---- what the run records ----------------------------------------------------------------------------------------
  const sendCalls: { at: number; text: string; params: Record<string, unknown>; outcome?: string }[] = []
  const serviceLog: string[] = []
  const hcLog: string[] = []
  const hcEvents: { at: number; seq?: number; type: string; terminal?: string; state?: string; kind?: string; app?: string; msg?: string; turn?: number; reason?: string; title?: string }[] = []
  const hookEvents: { at: number; kind: 'turn' | 'command'; detail: string }[] = []
  const timings: Record<string, number> = {}
  const verbs: Record<string, number> = {}
  const revs: { rev: number; id: string | null; verb: string; at: number }[] = []
  const statusPath: { at: number; status: string; kind?: string; turn: number; seen: number | null }[] = []
  const pendingPath = new Map<string, SendState[]>()
  const approvalEvents: { at: number; cards: ApprovalCard[] }[] = []
  const notes: string[] = []
  const attempts: { step: string; attempt: number; prompt: string; outcome: string; at: number }[] = []
  const screens: Record<string, string> = {}
  const measured: Record<string, unknown> = {}
  let turnsUsed = 0
  let hcVersion: string | undefined
  let address: string | undefined
  let port = 0
  let snapRev = 0
  let view: ViewState | undefined
  let buffered: ChatEvent[] = []
  let sseErrors = 0
  let cwd = ''
  let claudeBin: string | undefined
  let probeKind: ProbeKind = 'echo'
  let trust: { seen: boolean; answered: boolean; line?: string } = { seen: false, answered: false }
  let readyBy = ''

  // ---- before: what must not change ----------------------------------------------------------------------------------
  const settingsBefore = sha256Of(settingsPath)
  const globalBefore = mtimeOf(globalConfigPath)

  const connection = connectHc({ socket, onEnd: (kind, message) => hcLog.push(`line ended: ${kind}: ${message}`) })
  const direct = hcLikeOf(connection)
  // every terminal.send goes through here (the count per prompt is asserted), and every hc event is tapped on its way
  // to the service (the 7501 states hc reports); there is still one subscription, the service's own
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
    subscribe: (handlers) => direct.subscribe({
      snapshot: (terminals, seq) => {
        for (const t of terminals) {
          const s = t.status ?? null
          hcEvents.push({ at: run.ms(), seq, type: 'snapshot', terminal: String(t['address'] ?? t.id), ...(s?.state ? { state: s.state } : {}), ...(s?.app ? { app: s.app } : {}), ...(typeof t.turn === 'number' ? { turn: t.turn } : {}) })
        }
        handlers.snapshot(terminals, seq)
      },
      event: (ev: HcEventLike) => {
        const data = (ev['data'] ?? {}) as Record<string, unknown>
        const status = (data['status'] ?? null) as { state?: string; kind?: string; app?: string; msg?: string } | null
        hcEvents.push({
          at: run.ms(), ...(typeof ev.seq === 'number' ? { seq: ev.seq } : {}), type: ev.type, ...(ev.terminal ? { terminal: ev.terminal } : {}),
          ...(ev.type === 'status' ? { state: status?.state ?? 'null', ...(status?.kind ? { kind: status.kind } : {}), ...(status?.app ? { app: status.app } : {}), ...(status?.msg ? { msg: short(status.msg, 80) } : {}) } : {}),
          ...(typeof data['turn'] === 'number' ? { turn: data['turn'] } : {}),
          ...(typeof data['reason'] === 'string' ? { reason: data['reason'] } : {}),
          ...(typeof data['title'] === 'string' ? { title: short(data['title'], 60) } : {}),
        })
        handlers.event(ev)
      },
      lost: (why) => {
        hcLog.push(`lost: ${why}`)
        handlers.lost?.(why)
      },
    }),
  }

  const onSse = (m: SseMessage): void => {
    if (m.event !== 'message') return
    let ev: ChatEvent
    try { ev = JSON.parse(m.data) as ChatEvent } catch { sseErrors++; return }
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
  let binding: { path: string; sessionId: string } | undefined
  const workerPath = encodeURIComponent(WORKER)
  const api = (tail: string): string => `/chat/api/${workerPath}/${tail}`
  const post = (tail: string, body: unknown, headers: Record<string, string> = POST_HEADERS) =>
    http(port, 'POST', api(tail), { headers, body })
  const delivered = (clientId: string): boolean => pendingPath.get(clientId)?.includes('delivered') === true
  const card = (): WorkerCard | undefined => view?.worker
  const settled = (): boolean => card()?.status === 'done' || card()?.status === 'idle'
  const step = run.step.bind(run)
  const check = run.check.bind(run)

  const screen = async (): Promise<string> => {
    if (!address) return ''
    // lines 0: the screen only. A full-screen app is never scrolled for history (P3 rule 9).
    const r = await direct.call<{ text?: string; how?: string }>('terminal.read', { terminal: address, lines: 0 }).catch(() => undefined)
    return r?.text ?? ''
  }
  const keepScreen = async (name: string): Promise<void> => {
    screens[name] = redact(await screen())
  }
  /** The user turn of `prompt` (the last one) and the turns after it, from the page's own state. */
  const after = (prompt: string): { user?: ConversationTurn; rest: ConversationTurn[] } => {
    const turns = view?.turns ?? []
    let at = -1
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]!.role === 'user' && textsOf(turns[i]!).join('').trim() === prompt) { at = i; break }
    }
    return at < 0 ? { rest: [] } : { user: turns[at], rest: turns.slice(at + 1) }
  }
  /** One prompt over POST send, counted against the five-turn limit. */
  const send = async (text: string, clientId: string): Promise<SendReceipt> => {
    if (turnsUsed >= MAX_TURNS) throw new Error(`the ${MAX_TURNS}-turn limit is reached; not sending "${text}"`)
    turnsUsed++
    const r = await post('send', { text, clientId })
    const receipt = r.json as SendReceipt
    check(r.status === 200 && ['queued', 'sending', 'accepted'].includes(receipt.state), `POST send "${text}": 200, the press is taken (turn ${turnsUsed} of ${MAX_TURNS})`, receipt)
    return receipt
  }

  /**
   * One probe prompt: send `Run the shell command: <cmd>` and see what Claude does with it. 'card': a held request
   * reached the page; 'auto': the tool ran with no request (a read-only command); 'dialog': blocked with no card (the
   * hook did not reach the hub); 'none': the turn ended with no tool call.
   */
  const probe = async (cmd: string, clientId: string): Promise<{ outcome: 'card' | 'auto' | 'dialog' | 'none'; card?: ApprovalCard; t0: number }> => {
    const prompt = prompts.run(cmd)
    const word = cmd.split(' ')[1]!.replace(/\.txt$/, '')
    const t0 = run.ms()
    await send(prompt, clientId)
    let blockedSince: number | undefined
    let settledSince: number | undefined
    const outcome = await until(() => {
      const held = approvalEvents.find((e) => e.at >= t0 && e.cards.some((c) => c.body.includes(word)))?.cards.find((c) => c.body.includes(word))
      if (held) return { outcome: 'card' as const, card: held }
      const { user, rest } = after(prompt)
      const ran = toolsOf(rest).find((p) => p.input.includes(word) && (p.state === 'ok' || p.state === 'error'))
      if (user && ran) return { outcome: 'auto' as const }
      const now = run.ms()
      if (card()?.status === 'blocked') blockedSince ??= now
      else blockedSince = undefined
      if (blockedSince !== undefined && now - blockedSince > 12_000) return { outcome: 'dialog' as const }
      if (user && delivered(clientId) && settled() && statusPath.some((s) => s.at >= t0 && s.status === 'working')) settledSince ??= now
      else settledSince = undefined
      if (settledSince !== undefined && now - settledSince > 5_000 && !toolsOf(rest).some((p) => p.input.includes(word))) return { outcome: 'none' as const }
      return undefined
    }, `what Claude does with "${prompt}"`, 120_000, 100)
    return { ...outcome, t0 }
  }

  /** Answers a held card from the page and follows it to the end of the turn. */
  const answer = async (held: ApprovalCard, decision: 'allow' | 'deny', cmd: string, timingKey: string): Promise<void> => {
    const word = cmd.split(' ')[1]!.replace(/\.txt$/, '')
    check(held.tool === 'Bash' && held.body.includes(word) && held.worker === WORKER, `card: Bash, its body names ${word}`, { tool: held.tool, title: held.title, body: short(held.body) })
    const blocked = await until(() => card()?.status === 'blocked' ? card() : undefined, 'the card to show blocked', 15_000).catch(() => undefined)
    check(blocked !== undefined, 'the worker card shows blocked while the request is held', { status: card()?.status, kind: card()?.blockedKind })
    if (blocked) check(blocked.blockedKind === 'permission', 'blocked kind: permission', { kind: blocked.blockedKind, msg: short(blocked.msg ?? '', 100) })
    check(view!.approvals.some((a) => a.id === held.id), 'the page state shows the card')
    const tAnswer = run.ms()
    const a = await post(`approvals/${encodeURIComponent(held.id)}`, { decision })
    check(a.status === 200, `POST approvals/<id> ${decision}: 200`, a.json)
    const left = await until(() => statusPath.find((s) => s.at >= tAnswer && s.status !== 'blocked'), 'the status to leave blocked', 30_000).catch(() => undefined)
    timings[timingKey] = left ? left.at - tAnswer : -1
    check(left !== undefined, `the status left blocked ${left ? left.at - tAnswer : '?'} ms after the ${decision}`, left && { to: left.status })
    await until(() => approvalEvents.some((e) => e.at >= tAnswer && e.cards.length === 0), 'an approvals event with no card', 15_000)
    const prompt = prompts.run(cmd)
    if (decision === 'allow') {
      const tool = await until(() => toolsOf(after(prompt).rest).find((p) => p.input.includes(word) && p.state === 'ok'), 'the tool result (ok) on the page state', 60_000)
      check(tool.name === 'Bash' && tool.error !== true, 'tool part: Bash, state ok', { name: tool.name, state: tool.state, output: short(tool.output, 80) })
      if (cmd.startsWith('echo')) check(tool.output.includes(word), `the output holds ${word}`, short(tool.output, 80))
      else check(existsSync(join(cwd, `${word}.txt`)), `${word}.txt exists in the cwd (the command ran)`)
    } else {
      const tool = await until(() => toolsOf(after(prompt).rest).find((p) => p.input.includes(word) && p.state !== 'pending'), 'the denied tool part on the page state', 60_000)
      check(tool.state === 'error' || tool.error === true, 'tool part: refused (state error)', { name: tool.name, state: tool.state, output: short(tool.output, 120) })
      // measured, not asserted: whether the hook's deny message reaches the transcript
      measured['denyMessageInResult'] = /factory-floor/.test(tool.output)
      if (!cmd.startsWith('echo')) check(!existsSync(join(cwd, `${word}.txt`)), `${word}.txt does not exist (the command did not run)`)
    }
    await until(() => settled() ? card() : undefined, 'the turn to end (done or idle)', 90_000)
    check(view!.approvals.length === 0, 'no card left on the page state')
    const again = await post(`approvals/${encodeURIComponent(held.id)}`, { decision })
    check(again.status === 404, 'a second answer to the same card is 404', { status: again.status })
  }

  try {
    await step('preflight: the sandbox core, the claude binary, a fresh cwd, settings.json hashed', async () => {
      const status = await direct.call<{ version?: string }>('server.status')
      hcVersion = status?.version
      check(status?.version === '0.1.22', 'server.status: hc 0.1.22', { version: status?.version })
      cwd = fake ? join(home, 'proj') : freshCwd(REAL_CWD)
      mkdirSync(cwd, { recursive: true, mode: 0o700 })
      check(readdirSync(cwd).length === 0, 'the cwd is new and empty', cwd)
      if (!fake) {
        claudeBin = onPath('claude')
        check(claudeBin !== undefined, 'claude is on the sandbox PATH', claudeBin)
        check(settingsBefore !== 'absent', `${relative(configDir, settingsPath)} is hashed before the launch`, settingsBefore.slice(0, 12))
        check(!('CLAUDE_CONFIG_DIR' in process.env), 'CLAUDE_CONFIG_DIR is not in the run\'s (and the core\'s) env')
      }
    })

    await step('serve: ChatService over hc-client (hcLikeOf) behind createChatHandler on 127.0.0.1, port 0', async () => {
      const approvals = chatApprovals({ runtimeDir: null })
      service = new ChatService({
        hc, readers: [reader], stateDir, caller: CALLER, log: (line) => serviceLog.push(line),
        // the hub's hook callbacks are tapped: UserPromptSubmit and Stop arrive as onTurn, commands as onCommand
        approvals: (hooks) => approvals({
          ...hooks,
          onTurn: (w, t) => { hookEvents.push({ at: run.ms(), kind: 'turn', detail: `${w} ${t.turn}${t.prompt !== null ? ` "${short(t.prompt, 60)}"` : ''}` }); hooks.onTurn(w, t) },
          onCommand: (w, c) => { hookEvents.push({ at: run.ms(), kind: 'command', detail: `${w} ${c.name}${c.builtin ? ' (builtin)' : ''}` }); hooks.onCommand(w, c) },
        }),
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
      check(addr.address === '127.0.0.1' && port > 0 && port !== RESERVED_PORT, 'bound to 127.0.0.1 on an ephemeral port, not 3082', { port })
    })

    await step('launch: prepareLaunch decorates, terminal.run starts Claude, bind writes the floor.chat.* labels', async () => {
      // CLAUDE_CONFIG_DIR only here: the launch's env, which goes to terminal.run and to nobody else
      const env: Record<string, string> = { CLAUDE_CONFIG_DIR: configDir }
      if (fake) {
        env['FAKE_CLAUDE_LOG'] = join(logs, 'fake-claude.log')
        env['FAKE_CLAUDE_STEP_MS'] = '300'
      }
      // --permission-mode default: the seat's settings say defaultMode "auto", whose classifier would allow the probe
      // without asking; a floor worker that wants cards asks for the default mode. --strict-mcp-config with no
      // --mcp-config: no MCP server of the seat starts inside the sandbox.
      const argv = fake ? [process.execPath, FAKE_CLAUDE] : [claudeBin!, '--model', 'haiku', '--permission-mode', 'default', '--strict-mcp-config']
      const prepared = await service!.prepareLaunch({
        harness: 'claude', argv, cwd, env, worker: WORKER, ...(fake ? { argStart: 2, version: '2.1.331' } : {}),
      })
      const start = fake ? 2 : 1
      const extra = prepared.argv.slice(start)
      const settings = extra[extra.indexOf('--settings') + 1] ?? ''
      const session = extra[extra.indexOf('--session-id') + 1] ?? ''
      check(prepared.argv.slice(0, start).join(' ') === argv.slice(0, start).join(' '), 'the program is kept in front', prepared.argv.slice(0, start).map((a) => basename(a)))
      check(extra.includes('--settings') && settings.startsWith(`${approvalsDir}/`) && (statSync(settings).mode & 0o777) === 0o600,
        '--settings <private 0600 file in the hub folder> (the version gate passed)', extra.map((a) => (a.startsWith(root) ? relative(root, a) : a)))
      check(UUID.test(session) && prepared.binding?.sessionId === session, '--session-id <uuid> = the binding\'s session')
      check(prepared.binding?.path === join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`),
        'the binding names <CLAUDE_CONFIG_DIR>/projects/<projectDir(cwd)>/<session>.jsonl', prepared.binding && relative(configDir, prepared.binding.path))
      check(JSON.stringify(Object.keys(prepared.env).sort()) === JSON.stringify(Object.keys(env).sort()), 'the launch env is only what the run gave', Object.keys(prepared.env))
      if (!prepared.binding || !extra.includes('--settings')) throw new Error('prepareLaunch did not decorate: not launching')
      binding = prepared.binding
      const before = filesUnder(join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')))
      check(before.length === 0, 'the project dir of the new cwd holds nothing before the launch', before)
      const t = await direct.call<HcTerminalLike>('terminal.run', {
        argv: prepared.argv, cwd, env: prepared.env, name: WORKER, caller: CALLER, size: { cols: 120, rows: 40 },
      })
      address = t['address'] as string | undefined
      killTerminal = async () => { if (address) await direct.call('terminal.kill', { terminal: address }).catch(() => {}) }
      check(typeof address === 'string' && t['state'] === 'live', 'a live terminal', { address, state: t['state'] })
      await service!.bind(WORKER, prepared.binding)
      const got = await direct.call<HcTerminalLike>('terminal.get', { terminal: address })
      check(got.labels?.[CHAT_LABELS.harness] === 'claude' && got.labels[CHAT_LABELS.session] === session && got.labels[CHAT_LABELS.config] === configDir,
        `bind wrote ${CHAT_LABELS.harness}, ${CHAT_LABELS.session} and ${CHAT_LABELS.config}`, got.labels && Object.keys(got.labels))
    })

    await step('ready: Claude starts (a folder-trust dialog is answered "Yes, I trust this folder") and reports idle', async () => {
      const t0 = Date.now()
      let lastScreen = ''
      let quietSince = Date.now()
      readyBy = await untilAsync(async () => {
        const t = await direct.call<HcTerminalLike>('terminal.get', { terminal: address })
        if (t['state'] !== 'live') throw new Error(`the terminal is ${String(t['state'])}: ${short(t.finished, 120)}`)
        const text = await screen()
        if (text !== lastScreen) { lastScreen = text; quietSince = Date.now() }
        if (!trust.answered && /trust/i.test(text) && /(folder|files|project)/i.test(text)) {
          trust = { seen: true, answered: true, line: short(text.split('\n').find((l) => /trust/i.test(l))?.trim() ?? '', 120) }
          await keepScreen('trust-dialog')
          // Claude 2.1.331 puts the cursor on "No, exit" (measured 26 Nov 02:33: a bare Enter quit Claude). Move it to
          // "Yes, I trust this folder" and press Enter only once the screen shows the cursor there; never guess.
          const selected = (s: string): string => s.split('\n').find((l) => l.includes('❯'))?.trim() ?? ''
          const keys: string[] = []
          if (!/yes/i.test(selected(text))) {
            await direct.call('terminal.keys', { terminal: address, keys: ['down'], caller: CALLER })
            keys.push('down')
            await sleep(400)
          }
          const now = await screen()
          if (!/yes, i trust/i.test(selected(now))) {
            screens['trust-dialog-after-down'] = redact(now)
            throw new Error(`the trust dialog's cursor is not on "Yes, I trust this folder": "${short(selected(now), 80)}"`)
          }
          await direct.call('terminal.keys', { terminal: address, keys: ['enter'], caller: CALLER })
          keys.push('enter')
          notes.push(`folder-trust dialog answered with ${keys.join(', ')} ("${short(selected(now), 60)}") after ${Date.now() - t0} ms`)
          return undefined
        }
        if (t.status?.state === 'idle') return '7501 idle'
        if (!t.status && Date.now() - t0 > 30_000 && Date.now() - quietSince > 3_000 && text.trim()) return 'a quiet screen (no 7501 report after 30 s)'
        return undefined
      }, 'Claude to be ready', 90_000, 500)
      timings['readyMs'] = Date.now() - t0
      // after the dialog, let the prompt settle before the first paste; the trust text must be gone
      if (trust.answered) await sleep(2_000)
      await keepScreen('ready')
      if (trust.answered) check(!/trust this folder|trust the files/i.test(screens['ready'] ?? ''), 'the trust dialog is gone from the screen')
      check(true, `ready by ${readyBy} in ${timings['readyMs']} ms; trust dialog ${trust.seen ? 'seen and answered' : 'not shown'}`)
      const w = await untilAsync(async () => {
        const r = await http(port, 'GET', '/chat/api/workers')
        const cards = r.status === 200 ? r.json as WorkerCard[] : []
        return cards.find((c) => c.worker === WORKER)
      }, 'the worker card')
      check(w.harness === 'claude' && w.id === address, 'GET /chat/api/workers: the card, harness claude, its hc address', { harness: w.harness, status: w.status, turn: w.turn })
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
      check(r.status === 200 && snap.worker.bound === true && snap.worker.source === 'claude-jsonl', 'snapshot: bound, source claude-jsonl', { bound: snap.worker.bound, source: snap.worker.source, turns: snap.conversation.turns.length, status: snap.worker.status })
    })

    await step('pong: POST send; the answer PONG arrives over SSE; the send is reconciled to delivered', async () => {
      const t0 = run.ms()
      await send(prompts.pong, 'real-pong')
      await until(() => delivered('real-pong'), 'real-pong delivered (pending events)', 60_000)
      timings['pongDeliveredMs'] = run.ms() - t0
      const reply = await until(() => {
        const { rest } = after(prompts.pong)
        const a = rest.find((t) => t.role === 'assistant' && /PONG/.test(textsOf(t).join(' ')))
        return a && settled() ? a : undefined
      }, 'an assistant turn with PONG and the turn ended', 120_000, 100)
      timings['pongAnswerMs'] = run.ms() - t0
      const { user } = after(prompts.pong)
      check(user !== undefined, 'the page state holds the user turn', short(user && textsOf(user).join('')))
      check(/PONG/.test(textsOf(reply).join(' ')), 'the assistant turn says PONG', short(textsOf(reply).join(' '), 60))
      check(view!.stale === false, 'the reducer never saw a rev gap (not stale)')
      const mine = revs.filter((x) => x.rev > snapRev)
      check(mine.length > 0 && mine.every((x, i) => x.rev === snapRev + i + 1 && x.id === String(x.rev)), 'conversation events: rev = previous + 1, SSE id = rev', mine.map((x) => `${x.rev}:${x.verb}`))
      check(pendingPath.get('real-pong')?.at(-1) === 'delivered', 'pending ends delivered (textKey reconciliation)', pendingPath.get('real-pong'))
      const path = statusPath.filter((s) => s.at >= t0).map((s) => s.status)
      check(path.includes('working'), 'worker events: working during the turn', path)
      await keepScreen('after-pong')
    })

    await step('approve: "Run the shell command: echo ff-approval-probe" gives a card; POST allow; the result arrives', async () => {
      let first = await probe(PROBES.echo.allow, 'real-allow')
      attempts.push({ step: 'approve', attempt: 1, prompt: prompts.run(PROBES.echo.allow), outcome: first.outcome, at: first.t0 })
      if (first.outcome === 'auto' || first.outcome === 'none') {
        // the first failure of this step: echo is a read-only command Claude may run without asking (or it ran none)
        await until(() => settled(), 'the turn to end', 60_000).catch(() => {})
        notes.push(`approve attempt 1 (${PROBES.echo.allow}): ${first.outcome === 'auto' ? 'Claude ran it with no permission request (read-only command)' : 'no tool call'}; attempt 2 uses ${PROBES.touch.allow}`)
        await keepScreen('approve-attempt-1')
        probeKind = 'touch'
        first = await probe(PROBES.touch.allow, 'real-allow-2')
        attempts.push({ step: 'approve', attempt: 2, prompt: prompts.run(PROBES.touch.allow), outcome: first.outcome, at: first.t0 })
      }
      if (first.outcome === 'dialog') {
        await keepScreen('approve-dialog-no-card')
        // the hook never reached the hub: dismiss Claude's own dialog (Esc is its No) so the worker is not left blocked
        await direct.call('terminal.keys', { terminal: address, keys: ['esc'], caller: CALLER }).catch(() => {})
        notes.push('blocked with no card: the private PermissionRequest hook did not reach the hub; Claude\'s dialog was dismissed with Esc')
      }
      check(first.outcome === 'card', 'the request reached the page as a card', { outcome: first.outcome, attempts: attempts.length })
      if (first.outcome !== 'card' || !first.card) return
      timings['sendToCardMs'] = (approvalEvents.find((e) => e.cards.some((c) => c.id === first.card!.id))?.at ?? first.t0) - first.t0
      await answer(first.card, 'allow', PROBES[probeKind].allow, 'allowToLeaveBlockedMs')
      await keepScreen('after-allow')
    })

    await step('deny: the same kind of command gives a card; POST deny; Claude is told no and stops', async () => {
      const cmd = PROBES[probeKind].deny
      const got = await probe(cmd, 'real-deny')
      attempts.push({ step: 'deny', attempt: 1, prompt: prompts.run(cmd), outcome: got.outcome, at: got.t0 })
      if (got.outcome === 'dialog') {
        await keepScreen('deny-dialog-no-card')
        await direct.call('terminal.keys', { terminal: address, keys: ['esc'], caller: CALLER }).catch(() => {})
      }
      check(got.outcome === 'card', 'the request reached the page as a card', { outcome: got.outcome })
      if (got.outcome !== 'card' || !got.card) return
      await answer(got.card, 'deny', cmd, 'denyToLeaveBlockedMs')
      await keepScreen('after-deny')
    })

    await step('seen: POST seen; terminal.get shows herdr.seen equal to the turn', async () => {
      const r = await post('seen', {})
      check(r.status === 200, 'POST seen: 200', r.json)
      const t = await untilAsync(async () => {
        const got = await direct.call<HcTerminalLike>('terminal.get', { terminal: address })
        return got.labels?.[SEEN_LABEL] !== undefined ? got : undefined
      }, 'the seen label')
      check(t.labels?.[SEEN_LABEL] === String(t.turn), `terminal.get: ${SEEN_LABEL} = turn`, { seen: t.labels?.[SEEN_LABEL], turn: t.turn })
    })

    await step('sends: one terminal.send per prompt, never forced, every prompt delivered', async () => {
      const per = [...new Set(sendCalls.map((c) => c.text))].map((text) => sendCalls.filter((c) => c.text === text).length)
      check(sendCalls.length === turnsUsed && per.every((n) => n === 1), `one terminal.send per prompt (${turnsUsed} of ${MAX_TURNS} turns used)`, { calls: sendCalls.length, per })
      check(sendCalls.every((c) => c.params['force'] === undefined && c.params['caller'] === CALLER && c.params['wait'] === false), 'no force, caller floor:chat, wait false', sendCalls.map((c) => ({ if: c.params['if'] ?? null })))
      const states = [...pendingPath.entries()].map(([id, path]) => ({ id, path }))
      check(states.every((s) => s.path.at(-1) === 'delivered'), 'every prompt ended delivered; none uncertain or refused', states)
    })
  } finally {
    const t0 = run.ms()
    if (address) {
      await direct.call('terminal.kill', { terminal: address }).catch(() => {})
      await until(() => statusPath.find((s) => s.at >= t0 && s.status === 'closed'), 'a worker event: closed', 10_000).catch(() => {})
      notes.push(`terminal.kill at the end; the page state then showed ${card()?.status ?? '?'}`)
    }
    stream?.close()
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server!.close(() => resolve()))
    }
    if (service) await service.close().catch(() => {})
    connection.close()
    clearTimeout(watchdog)
  }

  // ---- measurements ----------------------------------------------------------------------------------------------------
  const settingsAfter = sha256Of(settingsPath)
  const globalAfter = mtimeOf(globalConfigPath)
  const projectDir = binding ? join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')) : ''
  const transcript = binding ? transcriptFacts(binding.path, binding.sessionId) : { exists: false }
  const mine = hcEvents.filter((e) => !address || e.terminal === address)
  const words: string[] = []
  for (const e of mine) {
    if (e.type !== 'status' && e.type !== 'snapshot') continue
    const w = `${e.state ?? 'null'}${e.kind ? `(${e.kind})` : ''}`
    if (words.at(-1) !== w) words.push(w)
  }
  const apps = [...new Set(mine.filter((e) => e.app).map((e) => e.app))]
  const cardsSeen = new Set(approvalEvents.flatMap((e) => e.cards.map((c) => c.id))).size
  const turnHooks = hookEvents.filter((e) => e.kind === 'turn')
  Object.assign(measured, {
    mode: fake ? 'fake-claude' : 'claude (real)',
    sessionIdHonoured: transcript['exists'] === true && (transcript['matchingSessionId'] as number) > 0 && transcript['matchingSessionId'] === transcript['withSessionId'],
    transcript: { ...transcript, path: binding ? relative(configDir, binding.path).replace(binding.sessionId, '<session>') : null },
    projectDirFiles: binding ? filesUnder(projectDir).map((f) => f.replaceAll(binding!.sessionId, '<session>')) : [],
    hooks: { permissionRequestCards: cardsSeen, turnEvents: turnHooks.length, began: turnHooks.filter((e) => e.detail.includes(' began')).length, ended: turnHooks.filter((e) => e.detail.includes(' ended')).length, commandEvents: hookEvents.filter((e) => e.kind === 'command').length },
    hc7501: { words, apps, statusEvents: mine.filter((e) => e.type === 'status').length, turns: mine.filter((e) => e.type === 'turn').map((e) => e.turn) },
    timings,
    sends: [...pendingPath.entries()].map(([id, path]) => ({ id, path })),
    // real: the seat's settings.json exists and hashes the same after; fake: the sandbox config dir has none, before and after
    settings: { before: settingsBefore, after: settingsAfter, unchanged: settingsBefore === settingsAfter && (fake || settingsBefore !== 'absent') },
    globalConfigWritten: globalBefore !== globalAfter,
    trust, readyBy, turnsUsed, attempts, probeKind,
  })
  const s = measured as {
    sessionIdHonoured: boolean; hooks: { permissionRequestCards: number; turnEvents: number; began: number; ended: number; commandEvents: number }
    hc7501: { words: string[]; apps: unknown[] }; settings: { unchanged: boolean; before: string; after: string }
  }
  const pendingLine = [...pendingPath.entries()].map(([id, path]) => `${id} ${path.join('>')}`).join('; ')
  const md = [
    `# C12 measured (${String(measured['mode'])}, ${new Date().toISOString()})`,
    '',
    `- run: ${run.ok ? 'all steps passed' : 'FAILED'} (${run.steps.filter((x) => x.ok).length}/${run.steps.length} steps, ${run.ms()} ms); turns used: ${turnsUsed} of ${MAX_TURNS}`,
    `- --session-id honoured: ${s.sessionIdHonoured ? 'yes' : 'no'} (transcript at ${String((measured['transcript'] as { path: unknown }).path)}: ${transcript['exists'] ? `${String(transcript['records'])} records, ${String(transcript['matchingSessionId'])} of ${String(transcript['withSessionId'])} with the session id; models ${JSON.stringify(transcript['models'])}; versions ${JSON.stringify(transcript['versions'])}` : 'absent'})`,
    `- private --settings hooks fired: PermissionRequest ${s.hooks.permissionRequestCards > 0 ? 'yes' : 'no'} (${s.hooks.permissionRequestCards} cards); UserPromptSubmit/Stop told: ${s.hooks.began} began, ${s.hooks.ended} ended; command events ${s.hooks.commandEvents}`,
    `- 7501 states hc reported: ${s.hc7501.words.join(' > ') || 'none'}; app ${JSON.stringify(s.hc7501.apps)}`,
    `- allow to status leaving blocked: ${timings['allowToLeaveBlockedMs'] ?? 'n/a'} ms; deny: ${timings['denyToLeaveBlockedMs'] ?? 'n/a'} ms`,
    `- sends reconciled by textKey: ${pendingLine || 'none'}`,
    `- folder-trust dialog: ${trust.seen ? `shown and answered Yes ("${trust.line ?? ''}")` : 'not shown'}; ready by ${readyBy || 'n/a'}`,
    `- probe attempts: ${attempts.map((a) => `${a.step}#${a.attempt} ${a.outcome}`).join(', ') || 'none'}`,
    `- settings.json hash unchanged: ${s.settings.unchanged ? 'yes' : 'no'} (${s.settings.before.slice(0, 12)} before, ${s.settings.after.slice(0, 12)} after)`,
    `- .claude.json written by the launch (mtime only, content not read): ${measured['globalConfigWritten'] ? 'yes' : 'no'}`,
    ...notes.map((n) => `- note: ${n}`),
    '',
  ].join('\n')
  writeFileSync(join(logs, 'measured.md'), md)
  const report = {
    wp: 'C12', ok: run.ok, durationMs: run.ms(), hc: hcVersion ?? null, worker: WORKER, address: address ?? null, port,
    cwd, measured, notes, screens,
    sends: sendCalls.map((c) => ({ at: c.at, text: c.text, if: c.params['if'] ?? null, outcome: c.outcome ?? null })),
    pending: Object.fromEntries(pendingPath), status: statusPath, conversation: { verbs, revs: revs.map((r) => `${r.rev}:${r.verb}`), snapshotRev: snapRev },
    approvals: approvalEvents.map((e) => ({ at: e.at, cards: e.cards.map((c) => ({ tool: c.tool, title: c.title, body: short(c.body) })) })),
    hcEvents: mine, hookEvents, serviceLog: serviceLog.map((l) => short(l, 300)), hcLog, steps: run.steps,
  }
  const text = `${JSON.stringify(report, null, 2)}\n`
  writeFileSync(join(logs, 'report.json'), text)
  if (outCopy) {
    mkdirSync(outCopy, { recursive: true })
    writeFileSync(join(outCopy, fake ? 'C12-fake-report.json' : 'C12-report.json'), text)
    writeFileSync(join(outCopy, fake ? 'measured-fake.md' : 'measured.md'), md)
  }
  console.log(md)
  const passed = run.steps.filter((x) => x.ok).length
  console.log(`run-real: ${run.ok ? 'all passed' : 'FAILED'}: ${passed}/${run.steps.length} steps in ${run.ms()} ms; ${turnsUsed} turns; report ${join(logs, 'report.json')}${outCopy ? `; copies in ${outCopy}` : ''}`)
  return run.ok ? 0 : 1
}
