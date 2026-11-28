// The package-level end-to-end run (plan P3 C10): the chat packages against a real, private hc core, with fake-claude
// as the worker. Run it only through run-packages.mjs, under runtime-test with a private core that sets HC_SANDBOX_ROOT
// and HC_SOCKET (packages/chat/e2e/README.md). Nothing here starts a core, binds a port, or reads or writes outside the sandbox root.
//
// The packages it joins, as ChatService (C7) does: hc-client (connectHc + hcLikeOf, the floor's one hc client) to
// $HC_SOCKET; StatusModel (C4) from events.subscribe; claudeReader (C2) for the launch decoration, the binding and the
// decoder; ChatApprovals (C5) for --settings and the held cards; SendQueue (C6) for every prompt. Exit 0 only when every step passed; 1 when one failed; 2 when refused.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ChatApprovals, DENY_MESSAGE, GRACE_MS, RELAY_PATH, readVersion } from '@factory-floor/chat-approvals'
import { hcLikeOf } from '@factory-floor/chat/hc-like'
import { CHAT_CALLER, type ApprovalCard, type SendState } from '@factory-floor/chat-model/api'
import type { HcEventLike, HcLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { CHAT_LABELS } from '@factory-floor/chat-model/labels'
import type { ContentBlock, JournalEvent } from '@factory-floor/chat-model/journal-contract'
import { entriesToTurns } from '@factory-floor/chat-model/project'
import type { LaunchPlan, TranscriptRef } from '@factory-floor/chat-model/reader'
import { CLAUDE_APP, claudeScreenDialog, createClaudeReader } from '@factory-floor/chat-reader-claude'
import { SendQueue, prepareText } from '@factory-floor/chat-send'
import { connectHc } from '@factory-floor/hc-client'
import { StatusModel, markSeen, toWorkerCard, type StatusChange } from '@factory-floor/chat-status'

import { TranscriptFollower } from './follower.ts'
import { Run, sleep, until } from './harness.ts'

export const FAKE_CLAUDE = fileURLToPath(new URL('../fake-claude.mjs', import.meta.url))
export const WORKER = 'fake-claude-1'
const CALLER = CHAT_CALLER
const RUN_LIMIT_MS = 150_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Why this process must not run here, or null. Checked before any socket is opened. */
export function sandboxRefusal(env: NodeJS.ProcessEnv = process.env): string | null {
  const root = env['HC_SANDBOX_ROOT']
  const socket = env['HC_SOCKET']
  if (!root) return 'HC_SANDBOX_ROOT is unset: run me under runtime-test with a private core (packages/chat/e2e/README.md)'
  if (!socket) return 'HC_SOCKET is unset'
  if (['default.sock', 'kitty-hc.sock'].includes(basename(socket))) return `${socket} is a live session's socket`
  let comm = ''
  try { comm = readFileSync('/proc/1/comm', 'utf8').trim() } catch { /* no /proc */ }
  if (comm !== 'bwrap') return `pid 1 is '${comm}', not bwrap: this is not the sandbox's PID namespace`
  const runtime = env['XDG_RUNTIME_DIR'] ?? ''
  if (!runtime || existsSync(join(runtime, 'systemd', 'private')) || existsSync(join(runtime, 'bus'))) {
    return `XDG_RUNTIME_DIR '${runtime}' is missing or is the live runtime dir`
  }
  if (!socket.startsWith(`${runtime}/`)) return `${socket} is not in the private runtime dir ${runtime}`
  return null
}

const textOf = (blocks: readonly ContentBlock[]): string =>
  blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])).join('\n')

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

interface TimelineEntry { at: number; kind: 'event' | 'shown'; type?: string; state?: string | null; turn?: number; shown?: string; previous?: string }

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const refusal = sandboxRefusal()
  if (refusal) {
    console.error(`run-packages: refusing: ${refusal}`)
    return 2
  }
  const reportAt = argv.indexOf('--report')
  const reportCopy = reportAt >= 0 ? argv[reportAt + 1] : undefined
  const root = process.env['HC_SANDBOX_ROOT'] as string
  const socket = process.env['HC_SOCKET'] as string
  const home = join(root, 'home')
  const configDir = join(home, 'claude-test')
  const cwd = join(home, 'proj')
  const stateDir = join(root, 'state', 'chat')
  const approvalsDir = join(stateDir, 'approvals')
  const bin = join(root, 'bin')
  const logs = join(root, 'logs')
  for (const dir of [cwd, bin, logs]) mkdirSync(dir, { recursive: true, mode: 0o700 })

  const run = new Run()
  const watchdog = setTimeout(() => {
    console.error(`run-packages: the run passed ${RUN_LIMIT_MS} ms; giving up`)
    process.exit(1)
  }, RUN_LIMIT_MS)
  watchdog.unref()

  // ---- what the run records ----------------------------------------------------------------------------------------
  const timeline: TimelineEntry[] = []
  const sendCalls: { at: number; text: string; params: Record<string, unknown>; outcome?: string }[] = []
  const pendingLog: { at: number; clientId: string; state: SendState; reason?: string }[] = []
  const releases: { at: number; count: number; to: string }[] = []
  const finished: Extract<StatusChange, { type: 'finished' }>[] = []
  const turnsTold: { at: number; turn: string; prompt: string | null }[] = []
  const commandsTold: string[] = []
  const hubLog: string[] = []
  const hcLog: string[] = []
  const lost: string[] = []
  const snapshots: number[] = []
  const timings: Record<string, number> = {}
  let address: string | undefined
  let ref: TranscriptRef | undefined
  let hcVersion: string | undefined
  let shimVersion: string | null = null

  const connection = connectHc({ socket, onEnd: (kind, message) => hcLog.push(`line ended: ${kind}: ${message}`) })
  const hc = hcLikeOf(connection)
  // every terminal.send this run makes goes through here: the count per prompt is asserted at the end
  const counted: Pick<HcLike, 'call'> = {
    call: async <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<T> => {
      if (method !== 'terminal.send') return hc.call<T>(method, params, opts)
      const entry: (typeof sendCalls)[number] = { at: run.ms(), text: String(params?.['text']), params: { ...params } }
      sendCalls.push(entry)
      try {
        const reply = await hc.call<T>(method, params, opts)
        entry.outcome = 'replied'
        return reply
      } catch (error) {
        entry.outcome = `error ${(error as { kind?: string }).kind ?? ''}`
        throw error
      }
    },
  }

  const model = new StatusModel()
  const stateOfWorker = () => model.find(WORKER)
  const shown = () => { const s = stateOfWorker(); return s ? toWorkerCard(s).status : undefined }

  const approvals = new ChatApprovals({
    dir: approvalsDir,
    log: (line) => hubLog.push(line),
    onTurn: (_worker, turn) => turnsTold.push({ at: run.ms(), turn: turn.turn, prompt: turn.prompt }),
    onCommand: (_worker, command) => commandsTold.push(command.name),
  })

  const sends = new SendQueue({
    hc: counted,
    caller: CALLER,
    statusOf: (w) => { const s = model.find(w); return s ? toWorkerCard(s).status : undefined },
    harnessOf: () => 'claude',
    terminalOf: (w) => model.find(w)?.address ?? w,
    wordOf: (w) => { const s = model.find(w); return s ? (s.status?.state ?? (s.reported ? undefined : null)) : undefined },
    // FXB: every send reads the screen first, as the service's does for a Claude worker
    dialogOf: () => claudeScreenDialog,
    log: (message) => hcLog.push(`send: ${message}`),
  })
  const lastState = new Map<string, SendState>()
  sends.onChange((_worker, pending) => {
    for (const p of pending) {
      if (lastState.get(p.clientId) === p.state) continue
      lastState.set(p.clientId, p.state)
      pendingLog.push({ at: run.ms(), clientId: p.clientId, state: p.state, ...(p.reason ? { reason: p.reason } : {}) })
    }
  })

  const feed = (changes: StatusChange[]): void => {
    for (const change of changes) {
      if (change.worker !== WORKER) continue
      if (change.type === 'status') {
        timeline.push({ at: run.ms(), kind: 'shown', shown: change.shown, previous: change.previous })
        sends.observe(WORKER, { kind: 'status', status: change.shown })
        // the service's rule (C5 handoff): a status that leaves blocked frees what was held past the grace
        if (change.previous === 'blocked' && change.shown !== 'blocked') {
          releases.push({ at: Date.now(), count: approvals.release(WORKER, 'status left blocked'), to: change.shown })
        }
      }
      if (change.type === 'finished') {
        finished.push(change)
        approvals.forget(WORKER)
      }
      if (change.type === 'removed') sends.observe(WORKER, { kind: 'gone' })
    }
  }
  let unsubscribe: () => void = () => {}
  let follower: TranscriptFollower | undefined

  const step = run.step.bind(run)
  const check = run.check.bind(run)

  try {
    await step('core: a private hc core answers hc-client on the framed transport', async () => {
      const status = await hc.call<{ version?: string }>('server.status')
      hcVersion = status?.version
      check(status?.version === '0.1.22', 'server.status: hc 0.1.22', { version: status?.version })
      check(socket.startsWith('/run/user/') && basename(socket) === `${process.env['HC_SESSION'] ?? 'sandbox'}.sock`, 'the socket is the sandbox session\'s', socket)
    })

    await step('subscribe: events.subscribe seeds the status model', async () => {
      unsubscribe = hc.subscribe({
        snapshot: (terminals, seq) => {
          snapshots.push(seq)
          feed(model.seed(terminals, seq))
          sends.connection(true)
        },
        event: (ev: HcEventLike) => {
          if (address !== undefined && ev.terminal === address) {
            const data = (ev.data ?? {}) as { status?: { state?: string } | null; turn?: number }
            timeline.push({
              at: run.ms(), kind: 'event', type: ev.type,
              ...(ev.type === 'status' ? { state: data.status?.state ?? null } : {}),
              ...(ev.type === 'turn' && typeof data.turn === 'number' ? { turn: data.turn } : {}),
            })
          }
          feed(model.apply(ev))
        },
        lost: (why) => {
          lost.push(why)
          sends.connection(false)
        },
      })
      await until(() => model.seeded, 'the subscribe snapshot')
      check(snapshots.length === 1 && model.workers().length === 0, 'one snapshot of an empty core', { seq: snapshots[0], workers: model.workers().length })
    })

    const reader = createClaudeReader({ home, env: {} })
    let launch: LaunchPlan | undefined
    let settingsPath = ''

    await step('launch: claudeReader adds --session-id, the approvals add the private --settings hook', async () => {
      if (FAKE_CLAUDE.includes("'") || process.execPath.includes("'")) throw new Error('a path holds a quote: the shim cannot name it')
      // `claude` on argv0, as the floor launches it: a two-line shim that execs fake-claude with this node
      const shim = join(bin, 'claude')
      writeFileSync(shim, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_CLAUDE}' "$@"\n`, { mode: 0o755 })
      const plan: LaunchPlan = {
        argv: [shim], cwd,
        env: { CLAUDE_CONFIG_DIR: configDir, FAKE_CLAUDE_LOG: join(logs, 'fake-claude.log'), FAKE_CLAUDE_STEP_MS: process.env['FAKE_CLAUDE_STEP_MS'] ?? '300' },
      }
      const decorated = reader.decorateLaunch?.(plan, { worker: WORKER })
      ref = decorated?.ref
      const sessionArgs = decorated?.plan.argv ?? []
      check(sessionArgs[1] === '--session-id' && UUID.test(sessionArgs[2] ?? ''), '--session-id <uuid> right after argv0', sessionArgs.slice(1))
      check(ref !== undefined && ref.configDir === configDir && ref.path === join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${ref.sessionId}.jsonl`),
        'the TranscriptRef names <CLAUDE_CONFIG_DIR>/projects/<projectDir(cwd)>/<session>.jsonl', ref && relative(root, ref.path))
      shimVersion = await readVersion(shim, plan.env)
      check(shimVersion === '2.1.331', 'the version gate reads `claude --version` (2.1.331)', shimVersion)
      check(filesUnder(configDir).length === 0, '`--version` wrote nothing in the config dir')
      launch = await approvals.decorateLaunch(decorated!.plan, { worker: WORKER })
      settingsPath = launch.argv[2] ?? ''
      check(launch.argv[1] === '--settings' && settingsPath.startsWith(`${approvalsDir}/`) && launch.argv.slice(3).join(' ') === sessionArgs.slice(1).join(' '),
        'argv is claude --settings <hub file> --session-id <uuid>', launch.argv.slice(1).map((a) => a.startsWith(root) ? relative(root, a) : a))
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as { hooks: Record<string, { matcher?: string; hooks: { command: string; args?: string[] }[] }[]> }
      const hook = settings.hooks['PermissionRequest']?.at(-1)?.hooks[0]
      check(hook?.command === process.execPath && hook.args?.[0] === RELAY_PATH && hook.args.includes('--socket') && hook.args.includes('--launch-file'),
        'PermissionRequest runs the relay in exec form: <node> approval-relay.mjs --socket … --launch-file …', { matcher: settings.hooks['PermissionRequest']?.at(-1)?.matcher, events: Object.keys(settings.hooks) })
      check((statSync(settingsPath).mode & 0o777) === 0o600, 'the settings file is 0600')
    })

    await step('run: terminal.run starts fake-claude; bind writes the floor.chat labels', async () => {
      if (!launch || !ref) throw new Error('no launch plan')
      const t = await hc.call<HcTerminalLike>('terminal.run', {
        argv: launch.argv, cwd: launch.cwd, env: launch.env, name: WORKER, caller: CALLER, size: { cols: 120, rows: 40 },
      })
      address = t.address
      check(typeof address === 'string' && t.state === 'live', 'a live terminal', { address, state: t.state })
      await hc.call('terminal.label', { terminal: address, labels: { [CHAT_LABELS.harness]: 'claude', [CHAT_LABELS.session]: ref.sessionId, [CHAT_LABELS.config]: ref.configDir ?? configDir } })
      await until(() => stateOfWorker()?.labels[CHAT_LABELS.session] === ref!.sessionId, 'the labels event')
      const located = await reader.locate({ worker: WORKER, id: address, cwd, labels: stateOfWorker()!.labels })
      check(located?.path === ref.path && located.sessionId === ref.sessionId, 'locate by the labels gives the launch\'s transcript', located && relative(root, located.path))
    })

    await step('idle: StatusModel shows the worker idle, harness claude', async () => {
      await until(() => shown() === 'idle' && stateOfWorker()?.app === CLAUDE_APP, 'idle from 7501 with app=claude-code')
      const card = toWorkerCard(stateOfWorker()!)
      check(card.status === 'idle' && card.harness === 'claude' && card.turn === 0, 'card: idle, harness claude, turn 0', { status: card.status, harness: card.harness, turn: card.turn })
      follower = new TranscriptFollower({
        path: ref!.path,
        decoder: reader.createDecoder(undefined, ref),
        onEvent: (event: JournalEvent) => {
          if (event.type !== 'user/message') return
          const key = event.data.correlation.textKey
          if (key) sends.observe(WORKER, { kind: 'user-message', textKey: key, ts: event.time })
        },
      })
      follower.start()
    })

    const statesOf = (clientId: string): SendState[] => pendingLog.filter((p) => p.clientId === clientId).map((p) => p.state)

    await step('say hello: one send, working, the turn event, done, the answer in the transcript, delivered', async () => {
      const at = run.ms()
      const pending = sends.enqueue(WORKER, { text: 'say hello', clientId: 'e2e-say', mode: 'auto' })
      check(pending.state === 'sending' || pending.state === 'queued', 'the press is taken at once', pending.state)
      await until(() => sends.receipt('e2e-say')?.state === 'delivered', 'delivered by transcript evidence', 20_000)
      timings['sayDeliveredMs'] = run.ms() - at
      await until(() => shown() === 'done', 'done', 20_000)
      const mine = timeline.filter((e) => e.at >= at)
      const working = mine.findIndex((e) => e.kind === 'shown' && e.shown === 'working')
      const turn = mine.findIndex((e, i) => i > working && e.kind === 'event' && e.type === 'turn')
      const done = mine.findIndex((e, i) => i > turn && e.kind === 'shown' && e.shown === 'done')
      check(working >= 0 && turn > working && done > turn, 'shown working, then hc\'s turn event, then shown done', mine.map((e) => e.kind === 'shown' ? `shown:${e.shown}` : `${e.type}${e.state ? `:${e.state}` : ''}${e.turn !== undefined ? `:${e.turn}` : ''}`))
      await until(() => follower!.of('turn/end').length >= 1, 'turn/end in the transcript')
      const user = follower!.of('user/message')[0]
      check(user !== undefined && textOf(user.content) === 'say hello' && user.placement === 'transcript' && user.origin === 'human', 'user/message: say hello, typed', user && { text: textOf(user.content), origin: user.origin })
      check(user?.correlation.textKey === (prepareText('say hello', 'claude') as { key: string }).key, 'its textKey equals the send\'s key (the reconcile rule C6 relies on)')
      const answer = follower!.of('assistant/message').at(-1)
      check(answer !== undefined && textOf(answer.content) === 'hello', 'assistant/message: hello', answer && textOf(answer.content))
      check(follower!.of('turn/end')[0]?.reason === 'completed', 'turn/end completed')
      const turns = entriesToTurns(follower!.window.entries)
      const shownUser = turns.find((t) => t.role === 'user')?.parts.find((p) => p.kind === 'text')
      const shownAnswer = turns.find((t) => t.role === 'assistant')?.parts.find((p) => p.kind === 'text')
      check(shownUser?.kind === 'text' && shownUser.text === 'say hello' && shownAnswer?.kind === 'text' && shownAnswer.text === 'hello',
        'the projected cards (C1): a user turn "say hello" and an assistant turn "hello"', { turns: turns.length })
      const states = statesOf('e2e-say')
      check(states.at(-1) === 'delivered' && !states.includes('uncertain') && !states.includes('refused'), 'pending: sending, accepted, delivered', states)
      check(turnsTold.some((t) => t.turn === 'began') && turnsTold.some((t) => t.turn === 'ended'), 'the hub was told the turn began and ended (UserPromptSubmit, Stop)', turnsTold.map((t) => t.turn))
    })

    await step('locate by pid: sessions/<pid>.json and /proc agree with the launch', async () => {
      const t = await hc.call<HcTerminalLike>('terminal.get', { terminal: address })
      const pid = t.foreground?.pid ?? t.pid ?? undefined
      const byPid = await reader.locate({ worker: WORKER, id: address!, cwd, ...(pid !== undefined ? { pid } : {}) })
      check(typeof pid === 'number' && byPid?.path === ref!.path && byPid.configDir === configDir && byPid.sessionId === ref!.sessionId,
        'no labels: the foreground pid\'s CLAUDE_CONFIG_DIR, session file and procStart find the same transcript', { pid, foreground: t.foreground?.argv?.map((a) => basename(a)).slice(0, 2) })
    })

    await step('seen: markSeen writes herdr.seen through hc and done becomes idle', async () => {
      const write = markSeen(stateOfWorker()!)
      const turn = stateOfWorker()!.turn
      check(write !== null && write.params.labels['herdr.seen'] === String(turn), 'markSeen: herdr.seen = the turn', write?.params.labels)
      if (write) await hc.call(write.method, write.params)
      await until(() => shown() === 'idle', 'idle after the seen label')
      const card = toWorkerCard(stateOfWorker()!)
      check(card.seenTurn === turn && card.unseen === false, 'card: idle, seenTurn = turn, not unseen', { seenTurn: card.seenTurn, turn: card.turn })
    })

    const heldCard = async (what: string): Promise<ApprovalCard> => {
      const card = await until(() => approvals.cards(WORKER)[0], `${what}: a held approval card`, 20_000)
      await until(() => { const c = toWorkerCard(stateOfWorker()!); return c.status === 'blocked' && c.blockedKind === 'permission' }, `${what}: hc reports blocked (permission)`)
      return card
    }
    const leftBlockedAfter = (t0: number) => until(() => releases.find((r) => r.at >= t0), 'the status to leave blocked', 20_000)
    const toolResults = () => follower!.of('tool/result').map((r) => ({ isError: r.isError, text: textOf(r.content) }))

    await step('allow: a held Bash card, hc blocked, settle allow, the tool result, done', async () => {
      const turnEnds = follower!.of('turn/end').length
      sends.enqueue(WORKER, { text: 'run echo hi', clientId: 'e2e-allow', mode: 'auto' })
      const card = await heldCard('allow')
      check(card.tool === 'Bash' && card.title === 'Bash command' && card.body.includes('echo hi') && card.worker === WORKER, 'card: Bash command, echo hi', { tool: card.tool, title: card.title, body: card.body })
      check(approvals.cards(WORKER).length === 1, 'exactly one card held')
      const t0 = Date.now()
      check(approvals.answer(WORKER, card.id, 'allow'), 'answer allow settles the held request')
      const left = await leftBlockedAfter(t0)
      timings['allowSettleToLeaveBlockedMs'] = left.at - t0
      check(left.to === 'working' && left.count === 0, 'the status left blocked for working; nothing was left to release', left)
      await until(() => toolResults().some((r) => r.text === 'ran: echo hi'), 'tool/result ran: echo hi')
      await until(() => shown() === 'done' && follower!.of('turn/end').length > turnEnds, 'done and turn/end', 20_000)
      check(toolResults().find((r) => r.text === 'ran: echo hi')?.isError === false, 'tool/result: ran: echo hi, not an error')
      check(follower!.of('tool/call').some((c) => c.name === 'Bash' && (c.input as { command?: string }).command === 'echo hi'), 'tool/call: Bash {command: echo hi}')
      check(follower!.of('turn/end').at(-1)?.reason === 'completed', 'turn/end completed')
      check(approvals.cards(WORKER).length === 0, 'no card is held any more')
      check(sends.receipt('e2e-allow')?.state === 'delivered', 'the prompt was delivered', statesOf('e2e-allow'))
    })

    await step('deny: settle deny, the denied tool result, the turn ends interrupted', async () => {
      const turnEnds = follower!.of('turn/end').length
      sends.enqueue(WORKER, { text: 'run echo bye', clientId: 'e2e-deny', mode: 'auto' })
      const card = await heldCard('deny')
      check(card.body.includes('echo bye'), 'card: echo bye', { body: card.body })
      const t0 = Date.now()
      check(approvals.answer(WORKER, card.id, 'deny'), 'answer deny settles the held request')
      const left = await leftBlockedAfter(t0)
      timings['denySettleToLeaveBlockedMs'] = left.at - t0
      await until(() => follower!.of('turn/end').length > turnEnds, 'turn/end after the deny')
      const denied = toolResults().find((r) => r.text.startsWith('denied:'))
      check(denied?.isError === true && denied.text.includes(DENY_MESSAGE), 'tool/result: denied with factory-floor\'s message, an error', denied)
      check(follower!.of('turn/end').at(-1)?.reason === 'interrupted', 'turn/end interrupted (the stop mark after a deny with interrupt)', follower!.of('turn/end').at(-1))
      check(!toolResults().some((r) => r.text === 'ran: echo bye'), 'the denied command never ran')
      // the fake reports idle after an interrupt; the allow step's turn was never marked read, so the card shows done
      // (the deny's own turn, which hc counts at blocked, is the prompt's and finishes nothing: K2)
      const after = stateOfWorker()!
      check(after.status?.state === 'idle' && left.to === 'done' && after.turn > (Number(after.labels['herdr.seen']) || 0),
        'blocked to the word idle, shown done (turn past the seen turn); no card held', { word: after.status?.state, shown: left.to, turn: after.turn, seen: after.labels['herdr.seen'] })
      check(approvals.cards(WORKER).length === 0, 'no card is held any more')
      check(sends.receipt('e2e-deny')?.state === 'delivered', 'the prompt was delivered', statesOf('e2e-deny'))
    })

    await step('terminal answer: the dialog answered in the terminal; leaving blocked releases the held card', async () => {
      const turnEnds = follower!.of('turn/end').length
      sends.enqueue(WORKER, { text: 'run echo maybe', clientId: 'e2e-term', mode: 'auto' })
      const card = await heldCard('terminal')
      // older than the hub's grace, so a status change may release it (approvals GRACE_MS)
      await until(() => Date.now() - card.at >= GRACE_MS + 250, 'the card to pass the grace', GRACE_MS + 5_000)
      const t0 = Date.now()
      await hc.call('terminal.keys', { terminal: address, keys: ['y', 'enter'], caller: CALLER })
      const left = await leftBlockedAfter(t0)
      timings['terminalAnswerToLeaveBlockedMs'] = left.at - t0
      check(left.count === 1, 'approvals.release freed the one held request when the status left blocked', left)
      await until(() => approvals.cards(WORKER).length === 0, 'the card to go')
      await until(() => toolResults().some((r) => r.text === 'ran: echo maybe'), 'tool/result ran: echo maybe')
      await until(() => shown() === 'done' && follower!.of('turn/end').length > turnEnds, 'done and turn/end', 20_000)
      check(follower!.of('turn/end').at(-1)?.reason === 'completed', 'turn/end completed')
      check(hubLog.some((line) => line.includes('released 1 held request')), 'the hub logged the release', hubLog.filter((l) => l.includes('released')))
    })

    await step('sends: exactly one terminal.send per prompt, never forced, every prompt delivered', async () => {
      const prompts = ['say hello', 'run echo hi', 'run echo bye', 'run echo maybe']
      const per = prompts.map((text) => sendCalls.filter((c) => c.text === text).length)
      check(sendCalls.length === prompts.length && per.every((n) => n === 1), 'one terminal.send per prompt', { calls: sendCalls.length, per })
      check(sendCalls.every((c) => c.params['force'] === undefined && c.params['caller'] === CALLER && c.params['wait'] === false), 'no force, caller floor:chat, wait false')
      check(sendCalls.every((c) => c.outcome === 'replied'), 'hc answered every send', sendCalls.map((c) => c.outcome))
      check(sendCalls.map((c) => String(c.params['if'] ?? 'none')).join(',') === 'idle,none,none,idle',
        'if:idle when the word was idle; none when it was done (wordOf)', sendCalls.map((c) => c.params['if'] ?? null))
      check(['e2e-say', 'e2e-allow', 'e2e-deny', 'e2e-term'].every((id) => sends.receipt(id)?.state === 'delivered'), 'all four delivered')
    })

    await step('race (FXB): a steer while the dialog is drawn but hc still says working is refused blocked, nothing typed', async () => {
      const turnEnds = follower!.of('turn/end').length
      sends.enqueue(WORKER, { text: 'slowrun echo race', clientId: 'e2e-race', mode: 'auto' })
      const t0 = Date.now()
      let drawn = false
      while (!drawn && Date.now() - t0 < 15_000) {
        const r = await hc.call<{ text?: unknown }>('terminal.read', { terminal: address, lines: 0, caller: CALLER }).catch(() => undefined)
        drawn = typeof r?.text === 'string' && claudeScreenDialog(r.text)
        if (!drawn) await sleep(20)
      }
      check(drawn, 'fake-claude drew its dialog on the screen')
      const shownAtDialog = shown()
      check(shownAtDialog === 'working', 'hc still shows working while the dialog stands (the 7501 lag)', { shown: shownAtDialog })
      const before = sendCalls.length
      sends.enqueue(WORKER, { text: 'say typed into the dialog', clientId: 'e2e-race-steer', mode: 'steer' })
      const receipt = await sends.settled('e2e-race-steer')
      timings['raceSteerRefusedMs'] = Date.now() - t0
      check(receipt?.state === 'refused' && receipt.reason === 'blocked', 'the steer is refused blocked', receipt)
      check(!statesOf('e2e-race-steer').includes('accepted'), 'the steer never read accepted', statesOf('e2e-race-steer'))
      check(sendCalls.length === before, 'no terminal.send for the steer', sendCalls.slice(before).map((c) => c.text))
      const card = await heldCard('race')
      check(approvals.answer(WORKER, card.id, 'deny'), 'the dialog is answered through the card (deny)')
      await until(() => follower!.of('turn/end').length > turnEnds, 'turn/end after the race deny', 20_000)
      await until(() => toolResults().at(-1)?.text.startsWith('denied:'), 'the denied tool result')
      check(!toolResults().some((r) => r.text === 'ran: echo race'), 'the command was not run', toolResults().slice(-2))
    })

    await step('close: kill gives closed; nothing was installed outside the hub folder', async () => {
      await hc.call('terminal.kill', { terminal: address })
      await until(() => shown() === 'closed' && finished.length === 1, 'closed')
      check(finished[0]?.exited === false && finished[0]?.reason === 'killed', 'finished: killed, not exited', finished[0])
      check(approvals.cards(WORKER).length === 0, 'no card held after the close')
      await sleep(200)
      const config = filesUnder(configDir)
      check(config.length === 1 && config[0] === relative(configDir, ref!.path), 'the config dir holds only the transcript (the session file went with the process)', config.map((f) => f.replace(ref!.sessionId, '<session>')))
      check(!config.some((f) => basename(f) === 'settings.json'), 'no settings.json was written into the config dir')
      check(readdirSync(home).sort().join(',') === 'claude-test,proj', 'HOME holds only the config dir and the project dir', readdirSync(home))
      const hub = filesUnder(approvalsDir)
      check(hub.includes(basename(settingsPath)) && hub.every((f) => /^[0-9a-f]{64}\.(json|key)$/.test(f) || f === 'hub.sock'), 'the hook files are in the hub folder only', hub.map((f) => f.replace(/^[0-9a-f]{64}/, '<sha256>')))
      check(lost.length === 0 && snapshots.length === 1, 'the subscription never dropped', { lost, snapshots: snapshots.length })
    })
  } finally {
    follower?.stop()
    unsubscribe()
    sends.observe(WORKER, { kind: 'gone' })
    approvals.stop()
    if (address !== undefined && stateOfWorker()?.live) {
      try { await hc.call('terminal.kill', { terminal: address }) } catch { /* the core is going */ }
    }
    connection.close()
    clearTimeout(watchdog)
  }

  const eventCounts: Record<string, number> = {}
  for (const e of follower?.events ?? []) eventCounts[e.type] = (eventCounts[e.type] ?? 0) + 1
  const report = {
    wp: 'C10', ok: run.ok, durationMs: run.ms(), hc: hcVersion ?? null, worker: WORKER, address: address ?? null,
    fakeClaudeVersion: shimVersion, timings,
    sends: sendCalls.map((c) => ({ at: c.at, text: c.text, if: c.params['if'] ?? null, outcome: c.outcome ?? null })),
    pending: pendingLog, releases: releases.map((r) => ({ count: r.count, to: r.to })), told: { turns: turnsTold, commands: commandsTold },
    status: timeline.map((e) => e.kind === 'shown' ? `${e.at} shown ${e.previous}->${e.shown}` : `${e.at} event ${e.type}${e.state !== undefined ? ` ${e.state}` : ''}${e.turn !== undefined ? ` ${e.turn}` : ''}`),
    transcript: { events: eventCounts, bytes: follower?.bytes ?? 0, reads: follower?.reads ?? 0 },
    hubLog, hcLog, steps: run.steps,
  }
  const text = `${JSON.stringify(report, null, 2)}\n`
  writeFileSync(join(logs, 'report.json'), text)
  if (reportCopy) {
    mkdirSync(dirname(reportCopy), { recursive: true })
    writeFileSync(reportCopy, text)
  }
  const passed = run.steps.filter((s) => s.ok).length
  console.log(`run-packages: ${run.ok ? 'all passed' : 'FAILED'}: ${passed}/${run.steps.length} steps in ${run.ms()} ms; report ${join(logs, 'report.json')}${reportCopy ? ` and ${reportCopy}` : ''}`)
  console.log(`run-packages: timings ${JSON.stringify(timings)}`)
  return run.ok ? 0 : 1
}
