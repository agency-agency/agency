// ChatService (plan P3 C7): the chat API (chat-model api.ts ChatApi) over one hc core, the harness readers, a transcript
// follower per followed worker, the OSC 7501 status model, the send queue and the approval hub. Framework-free: no
// Cordis import; the plugin (C9) builds one and provides it as ctx.chat.
//
// The joins, each in one place:
// - hc.subscribe feeds the StatusModel (a snapshot seeds it, events apply, `lost` shows every worker unknown and holds
//   sends). Its changes go to the alert scheduler (feedAlerts), the send queue (status, reconnect, gone), the approval
//   hub (a status leaving blocked releases held requests; finished or removed forgets them) and the followers' pages
//   (`worker` and `gone` events).
// - A worker is bound to a transcript lazily, on its first snapshot or follow: the launch's own ref (prepareLaunch,
//   bind), else the reader named by the floor.chat.harness label or the first whose detect() takes the terminal, then
//   that reader's locate() (which reads the floor.chat.session and floor.chat.config labels first). A worker with no
//   transcript still has a card (bound false) and can be sent to. The binding is dropped and found again when a new
//   terminal takes the worker's name, when the terminal restarts, and when the approval hook tells a /clear.
// - One follower per worker, shared by every page that follows it and stopped `lingerMs` (30 s) after the last one
//   left. Its card changes become `conversation` events with rev = the previous rev + 1 (the web page's contract); a
//   (re)opened file or a cleared history is a `replace` carrying the newest page only. Its user/message and
//   inbox/op events are the send queue's evidence (chat-send evidenceOf): an enqueue puts a typed send in the agent's
//   queue, its prompt delivers it (C14).
// - send goes through the SendQueue (never a blind retry); answer through the hub; markSeen writes herdr.seen.
// - A worker the floor did not launch is adopted (C13, ./adopt.ts): its reader is asked with hc's foreground pid, then
//   with the pids of the job below it, and the floor.chat.* labels are written once a transcript is found. Adoption is
//   also tried eagerly, without a page, when a terminal changes and a reader takes what runs in it. A new agent in front
//   of an adopted terminal (the person quit claude and started it again) is adopted afresh.
// - followWorkers is the index's one stream: every card once, then each card that changed, and `gone`.
// - usage reads a transcript whole and sums the tokens its model responses used (N4: a workflow node's budget charge).
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'

import type { Alert, ChatApi, ChatEvent, ChatSnapshot, SendReceipt, TurnChange, WorkerCard, WorkersEvent } from '@factory-floor/chat-model/api'
import { CHAT_CALLER } from '@factory-floor/chat-model/api'
import { CHAT_LABELS, liveOptedIn } from '@factory-floor/chat-model/labels'
import type { HcEventLike, HcLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import type { JournalDecoder, JournalEvent } from '@factory-floor/chat-model/journal-contract'
import { HistoryChangedError } from '@factory-floor/chat-model/paging'
import type { ConversationResponse, ConversationTurn } from '@factory-floor/chat-model/protocol'
import type { HarnessId, HarnessReader, LaunchPlan, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { transcriptUsage, type TranscriptUsage } from '@factory-floor/chat-model/usage'
import type { ChatApprovals, CommandEvent, TurnEvent } from '@factory-floor/chat-approvals'
import { evidenceOf, receiptOf, SendQueue, type SendQueueOptions } from '@factory-floor/chat-send'
import {
  AlertScheduler,
  feedAlerts,
  markSeen as seenWrite,
  StatusModel,
  toWorkerCard,
  type AlertSchedulerOptions,
  type StatusChange,
  type WorkerState,
} from '@factory-floor/chat-status'
import { ChatError, UnknownWorkerError } from '@factory-floor/chat-model/errors'

import { adopt, labelsToWrite, readersFor, type AdoptOptions } from './adopt.ts'
import { TranscriptFollower, type FollowReason, type FollowerInfo } from './follower.ts'
import { LIVE_POLL_MS, LiveTail, type LiveOptions } from './live.ts'

/** What the service needs of the approval hub: chat-approvals' ChatApprovals, or a test double. */
export type ApprovalsPort = Pick<ChatApprovals, 'decorateLaunch' | 'cards' | 'answer' | 'release' | 'forget' | 'stop'>

/** The callbacks the service hands an approvals factory (see `chatApprovals` in ./approvals.ts). */
export interface ApprovalHooks {
  stateDir: string
  onChange(worker: string): void
  onTurn(worker: string, turn: TurnEvent): void
  onCommand(worker: string, command: CommandEvent): void
  log(line: string): void
}

/** A worker served from a transcript file alone (chat-dev --file): read-only, no hc terminal, sends refused. */
export interface FileWorker {
  worker: string
  ref: TranscriptRef
  /** The reader that decodes it; else the service's reader of `ref.harness`. */
  reader?: HarnessReader
}

export interface FollowOptions {
  /** Poll interval of a follower (500 ms). */
  pollMs?: number
  /** Use fs.watch as well as the poll (true). */
  watch?: boolean
  /** The first load's window (TRANSCRIPT_WINDOW_BYTES). */
  windowBytes?: number
  /** A follower with no page left stops after this (30 s). */
  lingerMs?: number
  /** A followed worker with no transcript found tries again after this (2 s). */
  relocateMs?: number
}

export interface ChatServiceOptions {
  /** The hc core. Absent: a service of file workers only. */
  hc?: HcLike | null
  readers?: readonly HarnessReader[]
  /** The approval hub, or a factory given the service's hooks (`chatApprovals()` from ./approvals.ts); null: none. */
  approvals?: ApprovalsPort | ((hooks: ApprovalHooks) => ApprovalsPort) | null
  /** The service's own folder (the approval hub lives in <stateDir>/approvals). */
  stateDir?: string
  /** hc's ledger name for chat sends (CHAT_CALLER, 'floor:chat'). */
  caller?: string
  now?: () => number
  files?: readonly FileWorker[]
  follow?: FollowOptions
  alerts?: Omit<AlertSchedulerOptions, 'onAlert' | 'now'>
  /** Every alert, besides the `alert` event to the worker's pages. */
  onAlert?: (alert: Alert) => void
  send?: Pick<SendQueueOptions, 'timeoutMs' | 'timers'>
  /** Adopting workers the floor did not launch (C13). `eager` (true): try without a page, when a terminal changes. */
  adopt?: AdoptOptions & { eager?: boolean }
  /** N3: the live preview of an answer still being written (./live.ts); `pollMs: 0` turns it off. */
  live?: LiveOptions
  log?: (line: string) => void
}

/** ctx.chat's launch hook (plan P3 §3.3), plus where a wrapper puts the agent's own arguments. */
export interface PrepareLaunch {
  harness?: HarnessId
  argv: string[]
  cwd: string
  env: Record<string, string>
  worker: string
  /**
   * Where the agent's own arguments start in argv (1: after the program). A wrapper (`node fake-claude.mjs ...`) says
   * 2 and names `harness`; the reader then decorates as if argv[argStart - 1] were the harness's own program.
   */
  argStart?: number
  /** The agent's version, when the caller knows it (a wrapper must say it for the approval hook's version gate). */
  version?: string | null
}

export interface PreparedLaunch {
  argv: string[]
  env: Record<string, string>
  binding?: TranscriptRef
}

/** What the service holds for one worker, for tests and the debug log. */
export interface WorkerInfo {
  worker: string
  binding: TranscriptRef | null
  source: string | null
  listeners: number
  rev: number
  follower: FollowerInfo | null
}

interface Binding {
  reader: HarnessReader
  ref: TranscriptRef
  /** The terminal it was bound on; a new terminal under the name is a new binding. */
  address?: string
  /** Set when this service adopted it (it wrote the labels): hc's foreground pid then, to see a new agent replace it. */
  adoptedFront?: number | null
}

interface Entry {
  key: string
  file?: FileWorker
  binding?: Binding
  locating?: Promise<void>
  lastLocate?: number
  /** Locate without the session label: the labelled session is over (a /clear). */
  skipSessionLabel?: boolean
  retry?: ReturnType<typeof setTimeout>
  /** An eager adoption put off by the locate gap (one at a time). */
  adoptLater?: ReturnType<typeof setTimeout>
  /** Locates in a row that found nothing: each doubles the gap before the next eager one (adoptGap). */
  misses?: number
  /** The foreground pid those misses asked about: another program in front starts the count over. */
  missedFront?: number | null
  follower?: TranscriptFollower
  linger?: ReturnType<typeof setTimeout>
  listeners: Set<(e: ChatEvent) => void>
  rev: number
  /** Ids of the journal events already given as evidence. */
  evidenced: Set<string>
  /** N3: the screen reader of the live preview, while a page follows a working worker (and its hold after). */
  live?: LiveTail
  /** FXR: the terminal address that LiveTail reads, pinned when it started. Another address under the name stops it. */
  liveAddress?: string
}

const LINGER_MS = 30_000
const RELOCATE_MS = 2_000
/** A status-driven locate is skipped within this long of the last one (the retry timer covers the rest). */
const LOCATE_GAP_MS = 250
/** The longest gap between two eager adoptions of a terminal no reader binds (an agent whose store it cannot read). */
const ADOPT_GAP_MAX_MS = 30_000
const EVIDENCED_KEPT = 4_096
/** The largest transcript `usage` reads whole (64 MiB); a bigger one is left unmeasured. */
export const USAGE_MAX_BYTES = 64 * 1024 * 1024

/**
 * Why a binding is dropped, as the log says it, and whether the session the floor.chat.session label names is over
 * (the agent cleared its context, or another agent took the front): the next locate then does not read the label.
 */
const REBIND = {
  cleared: { why: 'the agent cleared its context', sessionOver: true },
  newAgent: { why: 'a new agent is in front of the terminal', sessionOver: true },
  restarted: { why: 'the terminal restarted', sessionOver: false },
  newTerminal: { why: 'a new terminal took the name', sessionOver: false },
} as const
type Rebind = (typeof REBIND)[keyof typeof REBIND]

export class ChatService implements ChatApi {
  readonly #hc: HcLike | null
  readonly #readers: readonly HarnessReader[]
  readonly #approvals: ApprovalsPort | null
  readonly #model = new StatusModel()
  readonly #alerts: AlertScheduler
  readonly #sends: SendQueue | null
  readonly #now: () => number
  readonly #follow: Required<FollowOptions>
  readonly #log: (line: string) => void
  readonly #nonce = globalThis.crypto.randomUUID().slice(0, 8)
  readonly #entries = new Map<string, Entry>()
  /** Refs from prepareLaunch and bind, by worker name, until the terminal shows up (and after). */
  readonly #launched = new Map<string, TranscriptRef>()
  readonly #files = new Map<string, FileWorker>()
  readonly #adopt: AdoptOptions & { eager: boolean }
  readonly #live: LiveOptions
  readonly #caller: string
  /** The index pages' listeners (followWorkers). */
  readonly #watchers = new Set<(e: WorkersEvent) => void>()
  /** While a snapshot or a lost is applied, the index gets one whole list at the end instead of each card. */
  #batching = false
  #connected = false
  #closed = false
  #unsubscribe: (() => void) | undefined

  constructor(opts: ChatServiceOptions = {}) {
    this.#hc = opts.hc ?? null
    this.#readers = opts.readers ?? []
    this.#now = opts.now ?? Date.now
    this.#log = opts.log ?? ((line) => console.error(`chat: ${line}`))
    this.#follow = {
      pollMs: opts.follow?.pollMs ?? 500,
      watch: opts.follow?.watch ?? true,
      windowBytes: opts.follow?.windowBytes ?? 0,
      lingerMs: opts.follow?.lingerMs ?? LINGER_MS,
      relocateMs: opts.follow?.relocateMs ?? RELOCATE_MS,
    }
    this.#alerts = new AlertScheduler({
      ...opts.alerts,
      now: this.#now,
      onAlert: (alert) => {
        this.#emit(alert.worker, { type: 'alert', alert })
        opts.onAlert?.(alert)
      },
    })
    for (const file of opts.files ?? []) this.#files.set(file.worker, file)
    this.#adopt = { ...opts.adopt, eager: opts.adopt?.eager ?? true }
    this.#live = opts.live ?? {}
    this.#caller = opts.caller ?? CHAT_CALLER

    const hooks: ApprovalHooks = {
      stateDir: opts.stateDir ?? '',
      onChange: (worker) => this.#emit(worker, { type: 'approvals', approvals: this.#approvals?.cards(worker) ?? [] }),
      onTurn: () => {},
      onCommand: (worker, command) => {
        if (command.name === 'clear') this.#background(this.#rebind(worker, REBIND.cleared), `rebind of ${worker}`)
      },
      log: (line) => this.#log(line),
    }
    const approvals = opts.approvals ?? null
    this.#approvals = typeof approvals === 'function' ? approvals(hooks) : approvals

    if (this.#hc) {
      const model = this.#model
      this.#sends = new SendQueue({
        hc: this.#hc,
        caller: this.#caller,
        now: this.#now,
        statusOf: (worker) => this.#card(worker)?.status,
        harnessOf: (worker) => this.#harnessOf(worker),
        terminalOf: (worker) => model.find(worker)?.address ?? worker,
        wordOf: (worker) => {
          const state = model.find(worker)
          if (!state) return undefined
          return state.status?.state ?? (state.reported ? undefined : null)
        },
        dialogOf: (worker) => {
          // FXB: the worker's reader, when it can see its harness's dialogs on the screen (Claude)
          const harness = this.#harnessOf(worker)
          const reader = this.#entries.get(worker)?.binding?.reader ?? (harness !== undefined ? this.#readerOf(harness) : undefined)
          const see = reader?.screenDialog
          return see ? (screen: string) => see.call(reader, screen) : undefined
        },
        ...opts.send,
        log: (message, detail) => this.#log(`send: ${message}${detail ? ` ${JSON.stringify(detail)}` : ''}`),
      })
      this.#sends.onChange((worker, pending) => this.#emit(worker, { type: 'pending', pending }))
      try {
        this.#unsubscribe = this.#hc.subscribe({
          snapshot: (terminals, seq) => this.#onSnapshot(terminals, seq),
          event: (event) => this.#onEvent(event),
          lost: (why) => this.#onLost(why),
        })
      } catch (error) {
        this.#log(`hc subscribe failed: ${String(error)}`)
      }
    } else {
      this.#sends = null
      this.#connected = true
    }
  }

  // ---- ChatApi ------------------------------------------------------------------------------------------------------

  workers(): WorkerCard[] {
    const cards: WorkerCard[] = []
    for (const file of this.#files.values()) cards.push(this.#fileCard(file))
    for (const state of this.#model.workers()) cards.push(this.#cardOf(state))
    return cards
  }

  async snapshot(worker: string, opts: { before?: string; limit?: number } = {}): Promise<ChatSnapshot> {
    const key = this.#keyOrThrow(worker)
    const entry = this.#entry(key)
    await this.#bindIfNeeded(entry)
    const follower = this.#followerFor(entry)
    if (entry.listeners.size === 0) this.#linger(entry)
    const binding = entry.binding
    const { conversation, captured: rev } = follower && binding
      ? await follower.conversation(binding.reader.source, opts, () => entry.rev)
      : { conversation: this.#empty(opts), captured: entry.rev }
    const card = this.#card(key)
    if (!card) throw new UnknownWorkerError(worker)
    return {
      worker: card,
      conversation,
      pending: this.#sends?.list(key) ?? [],
      approvals: this.#approvals?.cards(key) ?? [],
      rev,
      live: entry.live?.shown ?? null,
    }
  }

  follow(worker: string, onEvent: (e: ChatEvent) => void): () => void {
    const key = this.#keyOrThrow(worker)
    const entry = this.#entry(key)
    entry.listeners.add(onEvent)
    if (entry.linger !== undefined) {
      clearTimeout(entry.linger)
      entry.linger = undefined
    }
    this.#background(this.#bindIfNeeded(entry).then(() => this.#followerFor(entry)), `locate of ${key}`)
    this.#liveCheck(key)
    let done = false
    return () => {
      if (done) return
      done = true
      entry.listeners.delete(onEvent)
      if (entry.listeners.size === 0) {
        this.#linger(entry)
        this.#liveStop(entry)
      }
    }
  }

  async send(worker: string, req: { text: string; clientId: string; mode?: 'auto' | 'steer' }): Promise<SendReceipt> {
    const key = this.#keyOrThrow(worker)
    if (!this.#sends || this.#files.has(key)) return { clientId: req.clientId, state: 'refused', reason: 'unavailable' }
    return receiptOf(this.#sends.enqueue(key, req))
  }

  async interrupt(worker: string): Promise<void> {
    const key = this.#keyOrThrow(worker)
    if (!this.#sends || this.#files.has(key)) throw new ChatError('unavailable', 'this worker has no terminal')
    await this.#sends.interrupt(key)
  }

  /** Takes back a send that was never typed (queued or held); false when it was sent, settled or is unknown (C14). */
  async cancel(worker: string, clientId: string): Promise<boolean> {
    const key = this.#keyOrThrow(worker)
    if (!this.#sends || this.#files.has(key)) return false
    return this.#sends.cancel(key, clientId)
  }

  async answer(worker: string, approvalId: string, decision: 'allow' | 'deny'): Promise<void> {
    const key = this.#keyOrThrow(worker)
    if (!this.#approvals || !this.#approvals.answer(key, approvalId, decision)) {
      throw new ChatError('unknown_approval', 'no such request is held (answered, released or never asked)')
    }
  }

  async markSeen(worker: string): Promise<void> {
    const key = this.#keyOrThrow(worker)
    if (this.#files.has(key) || !this.#hc) return
    const state = this.#model.find(key)
    if (!state) throw new UnknownWorkerError(worker)
    const write = seenWrite(state)
    if (write) await this.#hc.call(write.method, write.params)
  }

  /** The index's stream: every card at once (`workers`), then each card that changed and each worker gone. */
  followWorkers(onEvent: (e: WorkersEvent) => void): () => void {
    if (this.#closed) throw new ChatError('unavailable', 'the chat service is closed')
    this.#watchers.add(onEvent)
    this.#tell(onEvent, { type: 'workers', workers: this.workers() })
    return () => { this.#watchers.delete(onEvent) }
  }

  // ---- ctx.chat's launch side (plan P3 §3.3) --------------------------------------------------------------------------

  /**
   * Decorates a launch: the reader adds what it needs to find the transcript (Claude: --session-id), the approval hub
   * its private hook (Claude 2.1.286 or newer: --settings). Never throws: on any failure the input comes back as it was.
   */
  async prepareLaunch(p: PrepareLaunch): Promise<PreparedLaunch> {
    try {
      const argStart = p.argStart ?? 1
      if (!Number.isInteger(argStart) || argStart < 1 || argStart > p.argv.length) return { argv: p.argv, env: p.env }
      let plan: LaunchPlan = { argv: [...p.argv], env: { ...p.env }, cwd: p.cwd }
      const program = p.argv.slice(argStart - 1)
      const reader = p.harness !== undefined
        ? this.#readers.find((r) => r.harness === p.harness)
        : this.#readers.find((r) => r.detect({ worker: p.worker, id: '', argv: program, cwd: p.cwd }))
      let binding: TranscriptRef | undefined
      if (reader?.decorateLaunch) {
        if (argStart === 1) {
          const d = reader.decorateLaunch(plan, { worker: p.worker })
          plan = d.plan
          binding = d.ref
        } else {
          // a wrapper: show the reader the harness's own program in the agent's place, then put the wrapper back
          const d = reader.decorateLaunch({ ...plan, argv: [reader.harness, ...p.argv.slice(argStart)] }, { worker: p.worker })
          plan = { ...d.plan, argv: [...p.argv.slice(0, argStart), ...d.plan.argv.slice(1)] }
          binding = d.ref
        }
      }
      if (this.#approvals) {
        const harness = reader?.harness ?? p.harness
        plan = await this.#approvals.decorateLaunch(plan, {
          worker: p.worker,
          ...(harness !== undefined ? { harness } : {}),
          argStart,
          ...(p.version !== undefined ? { version: p.version } : {}),
        })
      }
      if (binding) this.#launched.set(p.worker, binding)
      return { argv: plan.argv, env: plan.env, ...(binding ? { binding } : {}) }
    } catch (error) {
      this.#log(`prepareLaunch of ${p.worker} left undecorated: ${messageOf(error)}`)
      return { argv: p.argv, env: p.env }
    }
  }

  /** Records a worker's transcript and writes the floor.chat.* labels through hc. Never throws. */
  async bind(worker: string, ref: TranscriptRef): Promise<void> {
    try {
      this.#launched.set(worker, ref)
      const key = this.#key(worker) ?? worker
      const entry = this.#entries.get(key)
      if (entry && !entry.file) {
        const reader = this.#readerOf(ref.harness)
        if (reader && !sameRef(entry.binding?.ref, ref)) this.#setBinding(entry, { reader, ref, ...addressOf(this.#model.find(key)) })
      }
      await this.#writeLabels(worker, ref)
    } catch (error) {
      this.#log(`bind of ${worker} failed: ${messageOf(error)}`)
    }
  }

  /**
   * The tokens a transcript's model responses used so far (N4), read whole with its harness's reader: the floor charges a
   * workflow node's Ticket the output tokens its worker reported. Undefined when no reader of this service reads the harness,
   * the file is missing or over `USAGE_MAX_BYTES`, or no response reported usage. Never throws.
   */
  async usage(ref: TranscriptRef): Promise<TranscriptUsage | undefined> {
    const reader = this.#readerOf(ref.harness)
    if (!reader) return undefined
    try {
      if ((await stat(ref.path)).size > USAGE_MAX_BYTES) {
        this.#log(`usage of ${ref.path} not read: over ${USAGE_MAX_BYTES} bytes`)
        return undefined
      }
      const decoder = (reader.createDecoder as (checkpoint?: unknown, r?: TranscriptRef) => JournalDecoder<unknown>)(undefined, ref)
      return transcriptUsage(decoder, await readFile(ref.path))
    } catch (error) {
      this.#log(`usage of ${ref.path} not read: ${messageOf(error)}`)
      return undefined
    }
  }

  /** What the service holds for a worker (tests, the debug log). */
  info(worker: string): WorkerInfo | undefined {
    const key = this.#key(worker)
    if (key === undefined) return undefined
    const entry = this.#entries.get(key)
    return {
      worker: key,
      binding: entry?.binding?.ref ?? null,
      source: entry?.binding?.reader.source ?? null,
      listeners: entry?.listeners.size ?? 0,
      rev: entry?.rev ?? 0,
      follower: entry?.follower?.info() ?? null,
    }
  }

  /** Whether hc's subscription is up (false from a `lost` until the next snapshot). */
  get connected(): boolean { return this.#connected }

  /** Stops everything: the subscription, the followers, the timers, the approval hub. */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#watchers.clear()
    try { this.#unsubscribe?.() } catch { /* already gone */ }
    this.#alerts.dispose()
    const stops: Promise<void>[] = []
    for (const entry of this.#entries.values()) {
      if (entry.linger !== undefined) clearTimeout(entry.linger)
      if (entry.retry !== undefined) clearTimeout(entry.retry)
      if (entry.adoptLater !== undefined) clearTimeout(entry.adoptLater)
      if (entry.follower) stops.push(entry.follower.stop())
      entry.follower = undefined
      this.#liveStop(entry)
    }
    try { this.#approvals?.stop() } catch (error) { this.#log(`approvals stop: ${String(error)}`) }
    await Promise.all(stops)
  }

  // ---- hc ----------------------------------------------------------------------------------------------------------

  #onSnapshot(terminals: HcTerminalLike[], seq: number): void {
    if (this.#closed) return
    const changes = this.#model.seed(terminals, seq)
    this.#connected = true
    feedAlerts(this.#alerts, this.#model, changes, { seed: true })
    this.#batching = true
    try {
      this.#applyChanges(changes)
    } finally {
      this.#batching = false
    }
    this.#indexAll()
    // the model is current again before the queue hears hc is back (statusOf is read fresh)
    this.#sends?.connection(true)
    for (const entry of this.#entries.values()) {
      if (entry.listeners.size === 0) continue
      this.#emitCard(entry.key)
      this.#liveCheck(entry.key)
    }
  }

  #onEvent(event: HcEventLike): void {
    if (this.#closed) return
    const changes = this.#model.apply(event)
    feedAlerts(this.#alerts, this.#model, changes)
    this.#applyChanges(changes)
    if ((event.type === 'restarted' || event.type === 'lost') && typeof event.terminal === 'string') {
      const state = this.#model.get(event.terminal)
      if (state) {
        const key = keyOf(state)
        this.#sends?.observe(key, { kind: 'reconnect' })
        if (event.type === 'restarted') this.#background(this.#rebind(key, REBIND.restarted), `rebind of ${key}`)
      }
    }
    // N3b: a labels change may add or take back the floor.chat.live opt-in, though the card shows no change
    if (event.type === 'labels' && typeof event.terminal === 'string') {
      const state = this.#model.get(event.terminal)
      if (state) this.#liveCheck(keyOf(state))
    }
    // a new process in front may be a new agent, though the card shows no change (C13)
    if (event.type === 'foreground' && typeof event.terminal === 'string') {
      const state = this.#model.get(event.terminal)
      if (state) this.#adoptSoon(keyOf(state))
    }
  }

  #onLost(why: string): void {
    if (this.#closed) return
    this.#log(`hc subscription lost (${why}): workers show unknown, sends are held`)
    this.#connected = false
    this.#sends?.connection(false)
    for (const entry of this.#entries.values()) {
      if (entry.listeners.size === 0) continue
      this.#emitCard(entry.key)
      this.#liveCheck(entry.key)
    }
    this.#indexAll()
  }

  #applyChanges(changes: readonly StatusChange[]): void {
    for (const change of changes) {
      const key = change.worker
      switch (change.type) {
        case 'created': {
          const entry = this.#entries.get(key)
          if (entry?.binding?.address !== undefined && entry.binding.address !== change.terminal) {
            this.#background(this.#rebind(key, REBIND.newTerminal), `rebind of ${key}`)
          }
          this.#emitCard(key)
          this.#liveCheck(key)
          this.#relocateSoon(key)
          this.#adoptSoon(key)
          break
        }
        case 'removed': {
          this.#sends?.observe(key, { kind: 'gone' })
          this.#approvals?.forget(key)
          if (this.#model.find(key)) {
            this.#emitCard(key)
            // a namesake is left: the preview read the removed terminal, so it stops unless the namesake opted in itself
            this.#liveCheck(key)
          } else {
            this.#emit(key, { type: 'gone' })
            this.#drop(key)
            if (!this.#batching) for (const watcher of [...this.#watchers]) this.#tell(watcher, { type: 'gone', worker: key })
          }
          break
        }
        case 'status': {
          this.#sends?.observe(key, { kind: 'status', status: change.shown })
          if (change.previous === 'blocked' && change.shown !== 'blocked') this.#approvals?.release(key, 'status left blocked')
          this.#emitCard(key)
          this.#liveCheck(key)
          this.#relocateSoon(key)
          this.#adoptSoon(key)
          break
        }
        case 'updated':
          this.#emitCard(key)
          this.#liveCheck(key)
          this.#relocateSoon(key)
          this.#adoptSoon(key)
          break
        case 'finished':
          this.#approvals?.forget(key)
          break
      }
    }
  }

  // ---- binding -----------------------------------------------------------------------------------------------------

  async #bindIfNeeded(entry: Entry): Promise<void> {
    if (entry.binding || this.#closed) return
    if (entry.file) {
      const reader = entry.file.reader ?? this.#readerOf(entry.file.ref.harness)
      if (reader) entry.binding = { reader, ref: entry.file.ref }
      return
    }
    if (entry.locating) return entry.locating
    const launched = this.#launched.get(entry.key)
    const state = this.#model.find(entry.key)
    if (launched && !entry.skipSessionLabel) {
      const reader = this.#readerOf(launched.harness)
      if (reader) {
        this.#setBinding(entry, { reader, ref: launched, ...addressOf(state) })
        return
      }
    }
    if (!state) return
    const probe = probeOf(entry.key, state, entry.skipSessionLabel === true)
    const labelled = state.labels[CHAT_LABELS.harness]
    const input = { readers: this.#readers, probe, launchArgv: state.argv, ...(labelled ? { harness: labelled } : {}) }
    if (readersFor(input.readers, probe, input.launchArgv, input.harness).length === 0) return
    entry.lastLocate = this.#now()
    const located = adopt(input, this.#adopt)
      .then((found) => {
        if (!found || entry.binding || this.#closed) return
        const { reader, ref } = found
        // the labels are written when they do not say this transcript yet: a hand-started worker, or a /clear
        entry.misses = 0
        const write = labelsToWrite(this.#model.find(entry.key)?.labels ?? state.labels, ref)
        this.#setBinding(entry, { reader, ref, address: state.address, ...(write ? { adoptedFront: probe.pid ?? null } : {}) })
        if (entry.skipSessionLabel) {
          entry.skipSessionLabel = false
          this.#launched.delete(entry.key)
        }
        if (write) {
          this.#log(`adopted ${entry.key}: ${ref.harness} session ${ref.sessionId} (pid ${found.pid ?? '?'}, ${found.via})`)
          this.#background(this.#writeLabels(entry.key, ref), `labels of ${entry.key}`)
        }
      })
      .catch((error) => this.#log(`locate of ${entry.key} failed: ${messageOf(error)}`))
      .finally(() => {
        entry.locating = undefined
        if (entry.binding) return
        entry.misses = (entry.misses ?? 0) + 1
        entry.missedFront = frontPid(state)
        this.#retryLater(entry)
      })
    entry.locating = located
    return located
  }

  #setBinding(entry: Entry, binding: Binding): void {
    const old = entry.follower
    entry.binding = binding
    entry.follower = undefined
    if (old) void old.stop()
    if (entry.retry !== undefined) {
      clearTimeout(entry.retry)
      entry.retry = undefined
    }
    this.#emitCard(entry.key)
    if (entry.listeners.size > 0 || old) this.#followerFor(entry)
    this.#liveCheck(entry.key)
  }

  /** Drops the binding and finds the transcript again (without the session label when it is over). */
  async #rebind(key: string, reason: Rebind): Promise<void> {
    const entry = this.#entries.get(key)
    if (!entry || entry.file || this.#closed) return
    this.#log(`rebinding ${key}: ${reason.why}`)
    // the launch's own ref is over only when it is the binding being dropped (a newer launch keeps its own)
    if (sameRef(entry.binding?.ref, this.#launched.get(key))) this.#launched.delete(key)
    entry.skipSessionLabel = reason.sessionOver
    const old = entry.follower
    entry.binding = undefined
    entry.follower = undefined
    if (old) {
      await old.stop()
      // the page's conversation is over: show an empty one until the new transcript is read
      this.#conversation(entry, { verb: 'replace', turns: [] })
    }
    this.#emitCard(key)
    await this.#bindIfNeeded(entry)
    if (entry.binding && entry.listeners.size > 0) this.#followerFor(entry)
  }

  #relocateSoon(key: string): void {
    const entry = this.#entries.get(key)
    if (!entry || entry.binding || entry.listeners.size === 0) return
    if (entry.lastLocate !== undefined && this.#now() - entry.lastLocate < LOCATE_GAP_MS) return
    this.#background(this.#bindIfNeeded(entry).then(() => this.#followerFor(entry)), `locate of ${key}`)
  }

  #retryLater(entry: Entry): void {
    if (entry.retry !== undefined || entry.listeners.size === 0 || this.#closed) return
    entry.retry = setTimeout(() => {
      entry.retry = undefined
      if (entry.binding || entry.listeners.size === 0) return
      this.#background(this.#bindIfNeeded(entry).then(() => this.#followerFor(entry)), `locate of ${entry.key}`)
    }, this.#follow.relocateMs)
    entry.retry.unref?.()
  }

  async #writeLabels(worker: string, ref: TranscriptRef): Promise<void> {
    if (!this.#hc) return
    const labels: Record<string, string> = { [CHAT_LABELS.harness]: ref.harness, [CHAT_LABELS.session]: ref.sessionId }
    if (ref.configDir) labels[CHAT_LABELS.config] = ref.configDir
    await this.#hc.call('terminal.label', { terminal: this.#model.find(worker)?.address ?? worker, labels })
  }

  /**
   * Adoption without a page (C13): a terminal changed, nothing binds it yet and a reader takes what runs in it (no
   * /proc read before that). Spaced by adoptGap: LOCATE_GAP_MS, doubled for each locate in a row that found nothing,
   * so an agent no reader can bind (its store unreadable, two Codex sessions in one folder) is asked at most every
   * ADOPT_GAP_MAX_MS however often its card changes. Another program in front starts the count over. A new agent in
   * front of an adopted terminal is adopted afresh.
   */
  #adoptSoon(key: string): void {
    if (!this.#adopt.eager || this.#closed || this.#files.has(key)) return
    const state = this.#model.find(key)
    if (!state || !state.live) return
    const existing = this.#entries.get(key)
    const bound = existing?.binding
    if (bound) {
      if (bound.adoptedFront === undefined) return
      const front = state.foreground?.pid ?? null
      if (front === null || front === bound.adoptedFront) return
      // only a program a reader knows by its argv: the sticky 7501 app may still be the agent that just left
      const { app: _app, ...probe } = probeOf(key, state, true)
      if (readersFor(this.#readers, probe).length === 0) return
      this.#background(this.#rebind(key, REBIND.newAgent), `rebind of ${key}`)
      return
    }
    if (this.#launched.has(key) || existing?.locating) return
    if (existing && existing.missedFront !== frontPid(state)) existing.misses = 0
    const gap = adoptGap(existing?.misses ?? 0)
    const since = existing?.lastLocate === undefined ? Infinity : this.#now() - existing.lastLocate
    if (existing && since < gap) {
      // a change inside the gap (a quick turn: working, then done) still gets its try, once the gap is over
      if (existing.adoptLater === undefined) {
        existing.adoptLater = setTimeout(() => {
          existing.adoptLater = undefined
          if (this.#entries.get(key) === existing) this.#adoptSoon(key)
        }, gap - since)
        existing.adoptLater.unref?.()
      }
      return
    }
    const probe = probeOf(key, state, existing?.skipSessionLabel === true)
    const labelled = state.labels[CHAT_LABELS.harness]
    if (readersFor(this.#readers, probe, state.argv, labelled || undefined).length === 0) return
    this.#background(this.#bindIfNeeded(this.#entry(key)), `locate of ${key}`)
  }

  #readerOf(harness: string): HarnessReader | undefined {
    return this.#readers.find((r) => r.harness === harness)
  }

  /** Work the service does not wait for: its failure is logged, never left an unhandled rejection (the floor exits on one). */
  #background(work: Promise<unknown>, what: string): void {
    work.catch((error: unknown) => this.#log(`${what} failed: ${messageOf(error)}`))
  }

  // ---- following ---------------------------------------------------------------------------------------------------

  #followerFor(entry: Entry): TranscriptFollower | undefined {
    if (entry.follower) return entry.follower
    const binding = entry.binding
    if (!binding || this.#closed) return undefined
    const follower: TranscriptFollower = new TranscriptFollower({
      ref: binding.ref,
      reader: binding.reader,
      pollMs: this.#follow.pollMs,
      watch: this.#follow.watch,
      ...(this.#follow.windowBytes > 0 ? { windowBytes: this.#follow.windowBytes } : {}),
      nonce: this.#nonce,
      onChange: (reason, changes) => this.#onFollow(entry, follower, reason, changes),
      onEvents: (events) => this.#evidence(entry, binding.reader, events),
      log: (line) => this.#log(line),
    })
    entry.follower = follower
    follower.start()
    return follower
  }

  #onFollow(entry: Entry, follower: TranscriptFollower, reason: FollowReason, changes: readonly TurnChange[]): void {
    if (entry.follower !== follower) return
    if (reason === 'open' || reason === 'missing') {
      this.#conversation(entry, { verb: 'replace', turns: follower.newest() })
      return
    }
    for (const change of changes) {
      // a replace carries the newest page only: the page shows a page, and the whole window can be megabytes
      this.#conversation(entry, change.verb === 'replace' ? { verb: 'replace', turns: follower.newest() } : change)
    }
    entry.live?.transcriptChanged()
  }

  #conversation(entry: Entry, change: TurnChange): void {
    entry.rev += 1
    this.#emit(entry.key, { type: 'conversation', rev: entry.rev, change })
  }

  #evidence(entry: Entry, reader: HarnessReader, events: readonly JournalEvent[]): void {
    const sends = this.#sends
    if (!sends) return
    for (const event of events) {
      if (event.type !== 'user/message' && event.type !== 'inbox/op') continue
      // a follower that opens the file again (after its linger, a rotation) decodes the same events again
      if (entry.evidenced.has(event.id)) continue
      entry.evidenced.add(event.id)
      if (entry.evidenced.size > EVIDENCED_KEPT) entry.evidenced.delete(entry.evidenced.values().next().value as string)
      // an enqueue makes a typed send agent-queued; the prompt it becomes delivers that one first, so one enqueue and
      // one prompt settle one send, never two of the same text (chat-send steer.ts)
      const evidence = evidenceOf(event, { echoesClientId: reader.echoesClientId })
      if (evidence) sends.observe(entry.key, evidence)
    }
  }

  #linger(entry: Entry): void {
    if (entry.linger !== undefined) clearTimeout(entry.linger)
    entry.linger = setTimeout(() => {
      entry.linger = undefined
      if (entry.listeners.size > 0) return
      const follower = entry.follower
      entry.follower = undefined
      void follower?.stop()
    }, this.#follow.lingerMs)
    entry.linger.unref?.()
  }

  #drop(key: string): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    this.#entries.delete(key)
    if (entry.linger !== undefined) clearTimeout(entry.linger)
    if (entry.retry !== undefined) clearTimeout(entry.retry)
    if (entry.adoptLater !== undefined) clearTimeout(entry.adoptLater)
    void entry.follower?.stop()
    this.#liveStop(entry)
    if (sameRef(entry.binding?.ref, this.#launched.get(key))) this.#launched.delete(key)
  }

  // ---- the live preview (N3) -----------------------------------------------------------------------------------------

  /**
   * Starts the screen reads of a followed, working worker that opted in (N3b: the floor.chat.live label) and whose
   * reader can read its screen; settles them otherwise. Without the opt-in no LiveTail exists, so no terminal.read.
   */
  #liveCheck(key: string): void {
    const entry = this.#entries.get(key)
    if (!entry || entry.file || !this.#hc || this.#closed || (this.#live.pollMs ?? LIVE_POLL_MS) <= 0) return
    if (entry.listeners.size === 0) return this.#liveStop(entry)
    const state = this.#model.find(key)
    if (!state || !liveOptedIn(state.labels)) {
      // the opt-in was taken back while a preview showed: the page clears it now
      return this.#liveEnd(key, entry)
    }
    // FXR: the tail reads the address it started on; another terminal under the name gets a tail of its own
    if (entry.live && entry.liveAddress !== state.address) this.#liveEnd(key, entry)
    const harness = this.#harnessOf(key)
    const reader = entry.binding?.reader ?? (harness !== undefined ? this.#readerOf(harness) : undefined)
    // the harness changed under a running tail: its reader no longer fits the screen
    if (!reader?.screenAnswer) return this.#liveEnd(key, entry)
    const working = this.#card(key)?.status === 'working'
    if (!entry.live) {
      if (!working) return
      const hc = this.#hc
      const address = state.address
      entry.liveAddress = address
      entry.live = new LiveTail({
        // FXR: the opt-in is checked on every read, by the pinned address, not once when the tail started: a read of a
        // terminal that is gone, renamed away or not labelled (any more) fails, and never falls back to the bare name
        read: async (timeoutMs) => {
          const now = this.#model.find(key)
          if (!now || now.address !== address) throw new Error('the terminal read is not the one the preview started on')
          if (!liveOptedIn(now.labels)) throw new Error('the terminal has not opted in to the live preview')
          const r = await hc.call<{ text?: unknown }>('terminal.read', { terminal: address, lines: 0, caller: this.#caller }, { timeoutMs })
          return typeof r?.text === 'string' ? r.text : ''
        },
        answer: (screen, previous) => reader.screenAnswer?.(screen, { previous }) ?? null,
        landed: () => newestAssistantText(entry.follower?.newest() ?? []),
        emit: (live) => this.#emit(key, { type: 'live', live }),
        now: this.#now,
        log: (line) => this.#log(`${key} ${line}`),
      }, this.#live)
    }
    if (working) entry.live.working()
    else entry.live.settled()
  }

  #liveStop(entry: Entry): void {
    entry.live?.stop()
    entry.live = undefined
    entry.liveAddress = undefined
  }

  /** Stops the tail and clears a preview the page still shows. */
  #liveEnd(key: string, entry: Entry): void {
    if (entry.live?.shown) this.#emit(key, { type: 'live', live: null })
    this.#liveStop(entry)
  }

  // ---- cards -------------------------------------------------------------------------------------------------------

  #key(worker: string): string | undefined {
    if (this.#files.has(worker)) return worker
    const state = this.#model.find(worker)
    return state ? keyOf(state) : undefined
  }

  #keyOrThrow(worker: string): string {
    if (this.#closed) throw new ChatError('unavailable', 'the chat service is closed')
    const key = this.#key(worker)
    if (key === undefined) throw new UnknownWorkerError(worker)
    return key
  }

  #entry(key: string): Entry {
    let entry = this.#entries.get(key)
    if (!entry) {
      const file = this.#files.get(key)
      entry = { key, ...(file ? { file } : {}), listeners: new Set(), rev: 0, evidenced: new Set() }
      this.#entries.set(key, entry)
    }
    return entry
  }

  #card(worker: string): WorkerCard | undefined {
    const file = this.#files.get(worker)
    if (file) return this.#fileCard(file)
    const state = this.#model.find(worker)
    return state ? this.#cardOf(state) : undefined
  }

  #cardOf(state: WorkerState): WorkerCard {
    const binding = this.#entries.get(keyOf(state))?.binding
    const card = toWorkerCard(state, binding
      ? { harness: binding.ref.harness, bound: true, source: binding.reader.source }
      : { bound: false })
    if (this.#connected) return card
    // hc is unreachable: nothing it said can be trusted to still hold
    const { blockedKind: _k, msg: _m, progress: _p, ...rest } = card
    return { ...rest, status: 'unknown', unseen: false }
  }

  #fileCard(file: FileWorker): WorkerCard {
    const reader = file.reader ?? this.#readerOf(file.ref.harness)
    return {
      worker: file.worker,
      id: `file:${file.worker}`,
      harness: file.ref.harness,
      title: basename(file.ref.path),
      ...(file.ref.cwd ? { cwd: file.ref.cwd } : {}),
      status: 'unknown',
      turn: 0,
      seenTurn: null,
      unseen: false,
      bound: reader !== undefined,
      ...(reader ? { source: reader.source } : {}),
    }
  }

  #harnessOf(worker: string): HarnessId | undefined {
    return this.#entries.get(worker)?.binding?.ref.harness ?? this.#launched.get(worker)?.harness ?? this.#card(worker)?.harness
  }

  #emitCard(key: string): void {
    this.#indexCard(key)
    const entry = this.#entries.get(key)
    if (!entry || entry.listeners.size === 0) return
    const card = this.#card(key)
    if (card) this.#emit(key, { type: 'worker', worker: card })
  }

  /** One card to every index page (not while a snapshot or a lost is applied: those send the whole list). */
  #indexCard(key: string): void {
    if (this.#watchers.size === 0 || this.#batching) return
    const card = this.#card(key)
    if (!card) return
    for (const watcher of [...this.#watchers]) this.#tell(watcher, { type: 'worker', worker: card })
  }

  #indexAll(): void {
    if (this.#watchers.size === 0) return
    const workers = this.workers()
    for (const watcher of [...this.#watchers]) this.#tell(watcher, { type: 'workers', workers })
  }

  #tell(watcher: (e: WorkersEvent) => void, event: WorkersEvent): void {
    try {
      watcher(event)
    } catch (error) {
      this.#log(`an index listener threw: ${String(error)}`)
    }
  }

  #emit(key: string, event: ChatEvent): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    for (const listener of [...entry.listeners]) {
      try {
        listener(event)
      } catch (error) {
        this.#log(`a listener of ${key} threw: ${String(error)}`)
      }
    }
  }

  #empty(opts: { before?: string }): ConversationResponse {
    if (opts.before !== undefined) throw new HistoryChangedError()
    return { source: 'none', turns: [], history_id: `${this.#nonce}-unbound`, cursor: null }
  }
}

/** The text parts of the newest assistant turn, joined; null when there is none. */
function newestAssistantText(turns: readonly ConversationTurn[]): string | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!
    if (turn.role !== 'assistant') continue
    const text = turn.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n')
    return text === '' ? null : text
  }
  return null
}

/** The gap before the next eager adoption after `misses` locates in a row found nothing. */
function adoptGap(misses: number): number {
  return Math.min(ADOPT_GAP_MAX_MS, LOCATE_GAP_MS * 2 ** misses)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function keyOf(state: WorkerState): string {
  return state.name ?? state.address
}

function addressOf(state: WorkerState | undefined): { address?: string } {
  return state ? { address: state.address } : {}
}

function sameRef(a: TranscriptRef | undefined, b: TranscriptRef | undefined): boolean {
  return a !== undefined && b !== undefined && a.path === b.path && a.sessionId === b.sessionId && a.harness === b.harness
}

/** The pid a reader is asked about: hc's foreground process, else the one the terminal launched. */
function frontPid(state: WorkerState): number | null {
  return state.foreground?.pid ?? state.pid ?? null
}

/** A reader's view of a worker: what runs in front of its terminal (hc's foreground), else what it launched. */
function probeOf(worker: string, state: WorkerState, skipSessionLabel: boolean): WorkerProbe {
  const front = state.foreground
  const pid = frontPid(state)
  const argv = front?.argv.length ? front.argv : state.argv
  const cwd = front?.cwd || state.cwd
  const labels = { ...state.labels }
  if (skipSessionLabel) delete labels[CHAT_LABELS.session]
  return {
    worker,
    id: state.address,
    ...(pid !== null ? { pid } : {}),
    ...(cwd ? { cwd } : {}),
    ...(argv.length > 0 ? { argv } : {}),
    ...(state.app ? { app: state.app } : {}),
    labels,
  }
}
