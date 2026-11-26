// The chat's per-worker send queue over hc `terminal.send` (plan P3 C6). Pure logic over Pick<HcLike, 'call'>: no
// socket, no file, no timer it does not get from its options. The rules are Ovis's three contracts
// (docs/agent-commands.md, LINEAGE.md concept row) restated for hc, which does the draft protection itself:
//   1. Never retry after an uncertain delivery. A send that may have reached the worker is never sent again: at most
//      one terminal.send per clientId, whatever happens.
//   2. Nothing typed is sent automatically after a disconnect. Held items go back to the person and need a new press.
//   3. An outcome changes only on evidence tied to that send. A reply records `accepted` and nothing more; `delivered`
//      needs the worker's transcript to show that message (or its echoed client id). A status or a timer proves nothing.
import { CHAT_CALLER } from '@factory-floor/chat-model/api'
import type { PendingSend, SendReceipt, SendState, ShownStatus } from '@factory-floor/chat-model/api'
import type { HcLike } from '@factory-floor/chat-model/hc-port'
import type { HarnessId } from '@factory-floor/chat-model/reader'
import { AGENT_QUEUE_CLEARED, clearedBy, deliveredBy, enqueuedBy, type AgentQueueEvidence } from './steer.ts'
import { prepareText, PROMPT_REFUSED } from './text.ts'

/** terminal.send without `wait`: hc may hold it up to draft_wait (60 s) behind a person's draft, plus slack. */
export const SEND_TIMEOUT_MS = 75_000
/** terminal.interrupt watches its own 10 s; the call gets 5 s more. */
export const INTERRUPT_TIMEOUT_MS = 15_000
/** If the hc client never settles a call, the queue gives up on it this long after its own timeout: uncertain. */
export const GUARD_GRACE_MS = 5_000
/** A transcript time may run this far behind the send's own clock reading and still count as after it. */
export const EVIDENCE_SKEW_MS = 1_000
/** Delivered and refused items kept in a worker's list; older ones leave it (their ids are still remembered). */
export const SETTLED_KEEP = 20
/** Accepted and uncertain items kept in a worker's list while they wait for evidence. */
export const OPEN_KEEP = 50
/** Client ids remembered after their item left a list, so a replayed request is never sent again. */
export const KNOWN_IDS_MAX = 50_000
export const CLIENT_ID_MAX = 128
/**
 * FXB (defect B, waves/S6.md): no typing into a worker whose harness draws dialogs within this long of its status
 * turning `working`; the screen is read after the hold. Claude draws a permission dialog before hc's OSC 7501 word says
 * `blocked`, and a typed Enter then answers the dialog's default (Yes).
 */
export const SETTLE_MS = 700
/** The one terminal.read before a guarded send gets this long; a read that fails or runs over lets the send go. */
export const SCREEN_READ_TIMEOUT_MS = 2_000

/**
 * hc reply kinds that mean nothing was typed (hc checks blocked and `if` atomically at typing time, and refuses the
 * rest before it starts). The plan's list plus the three other pre-typing kinds the v0.1.22 schema lists for
 * terminal.send (machine_unknown, invalid_params, config). `internal` is not here: it can come after the paste.
 */
export const HC_REFUSAL_KINDS: ReadonlySet<string> = new Set([
  'blocked', 'status_mismatch', 'not_found', 'finished', 'unavailable', 'name_taken', 'cancelled',
  'machine_unknown', 'invalid_params', 'config',
])

/**
 * The floor hc client's own kinds (packages/hc-client HcError) for a request that was never written: no core, the
 * live core refused, a failed hello, or a line closed or aborted before the write. They count only with
 * `uncertain: false`; `timeout` and `bad_frame` never count.
 */
export const LOCAL_UNSENT_KINDS: ReadonlySet<string> = new Set([
  'no_core', 'live_core_refused', 'incompatible', 'bad_hello', 'closed', 'aborted',
])

/**
 * A failure is definite, and the item `refused` with the kind as its reason, only when the error says
 * `uncertain: false` and its kind is one of the two sets above. Any other failure is `uncertain`.
 */
export const DEFINITE_KINDS: ReadonlySet<string> = new Set([...HC_REFUSAL_KINDS, ...LOCAL_UNSENT_KINDS])

export type SendMode = 'auto' | 'steer'

/** Why an item is `held`: it was never sent, and only a new press of the same clientId (or a cancel) moves it. */
export type HeldReason = 'blocked' | 'disconnected' | 'reconnect' | 'interrupted' | 'after-refused' | 'after-uncertain'

/**
 * What the queue is told about a worker. Only a user-message can settle a send; an agent-queue enqueue moves a typed
 * send to `agent-queued` and a cleared agent queue moves it back to `accepted` (steer.ts, C14).
 */
export type Evidence =
  | AgentQueueEvidence
  /** A user message the worker's transcript shows: `textKey` from the reader (chat-model textKey), `ts` in ms. */
  | { kind: 'user-message'; textKey: string; ts: number; correlation?: string }
  /** The worker's shown status changed (chat-status). */
  | { kind: 'status'; status: ShownStatus }
  /** The worker's terminal was restarted or reattached (hc `restarted`, `lost`): queued items go back to the person. */
  | { kind: 'reconnect' }
  /** The worker's terminal was removed. */
  | { kind: 'gone' }

export interface Timers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface SendQueueOptions {
  hc: Pick<HcLike, 'call'>
  /** hc's ledger name for chat sends; one stable caller per actor (S2 §8). */
  caller?: string
  now?: () => number
  /** The worker's shown status now; undefined when unknown to the caller. */
  statusOf(worker: string): ShownStatus | undefined
  harnessOf(worker: string): HarnessId | undefined
  /** The hc `terminal` parameter for a worker (its name or address); the worker itself when omitted. */
  terminalOf?(worker: string): string
  /**
   * The root OSC 7501 word hc holds for the worker (`status.state`), null when the program never reported. When
   * given, mode auto drops `if: 'idle'` for a `done` or never-reporting program, since hc refuses `if: idle` on
   * `done` (measured, spikes/hc-sandbox.md) and has no word to match on a silent one. Without it, auto always sends
   * `if: 'idle'`, as plan P3 says.
   */
  wordOf?(worker: string): string | null | undefined
  /**
   * FXB: how to see, on the worker's visible screen, a dialog its harness is drawing (Claude's permission or question
   * dialog, whose default an Enter would answer); undefined for a harness without one. When it gives one, each send to
   * that worker waits out `settleMs` after the status turned `working`, then reads the screen once (hc terminal.read,
   * lines 0) and refuses the item `blocked`, nothing typed, when a dialog shows. It narrows the race; it does not close
   * it: the dialog can still be drawn between that read and hc's typing.
   */
  dialogOf?(worker: string): ((screen: string) => boolean) | undefined
  /** The settle hold after `working` began, for a worker `dialogOf` guards. SETTLE_MS by default. */
  settleMs?: number
  timeoutMs?: number
  timers?: Timers
  log?(message: string, detail?: Record<string, unknown>): void
}

export interface EnqueueRequest {
  text: string
  clientId: string
  mode?: SendMode
}

interface Item {
  worker: string
  clientId: string
  text: string
  payload: string
  key: string
  mode: SendMode
  state: SendState
  /** When the person pressed (the first press, or the last re-press of a held item). */
  at: number
  reason?: string
  /** When terminal.send was called, on the queue's clock. */
  sentAt?: number
  /** Order of terminal.send calls, queue-wide. */
  sendSeq?: number
  /** The queue's own guard gave up on the call; a late answer from hc may still settle it. */
  guarded?: boolean
}

interface WorkerQueue {
  items: Item[]
  inFlight?: Item
}

const SETTLED: ReadonlySet<SendState> = new Set(['delivered', 'refused'])
/** Typed items that wait for transcript evidence (dismissable, and bounded by OPEN_KEEP). */
const WAITING: ReadonlySet<SendState> = new Set(['accepted', 'agent-queued', 'uncertain'])

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

const validClientId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= CLIENT_ID_MAX && !/[\u0000-\u001f\u007f-\u009f]/u.test(id)

export class SendQueue {
  readonly #hc: Pick<HcLike, 'call'>
  readonly #caller: string
  readonly #now: () => number
  readonly #statusOf: (worker: string) => ShownStatus | undefined
  readonly #harnessOf: (worker: string) => HarnessId | undefined
  readonly #terminalOf: (worker: string) => string
  readonly #wordOf: ((worker: string) => string | null | undefined) | undefined
  readonly #dialogOf: ((worker: string) => ((screen: string) => boolean) | undefined) | undefined
  readonly #settleMs: number
  readonly #timeoutMs: number
  readonly #timers: Timers
  readonly #log: (message: string, detail?: Record<string, unknown>) => void

  readonly #workers = new Map<string, WorkerQueue>()
  /** Every live item by clientId. */
  readonly #byId = new Map<string, Item>()
  /** Items that left their list (cancelled, dismissed, pruned): a replay of the id gets this answer, never a send. */
  readonly #left = new Map<string, PendingSend>()
  /** Every clientId terminal.send was ever called for (insertion-ordered, bounded). */
  readonly #dispatched = new Set<string>()
  readonly #listeners = new Set<(worker: string, pending: PendingSend[]) => void>()
  readonly #waiters = new Map<string, ((r: SendReceipt) => void)[]>()
  /** The last status the queue was told per worker, and when it last turned `working` (FXB settle hold). */
  readonly #seen = new Map<string, ShownStatus>()
  readonly #workingSince = new Map<string, number>()
  #connected = true
  #sendSeq = 0

  constructor(opts: SendQueueOptions) {
    this.#hc = opts.hc
    this.#caller = opts.caller ?? CHAT_CALLER
    this.#now = opts.now ?? Date.now
    this.#statusOf = opts.statusOf
    this.#harnessOf = opts.harnessOf
    this.#terminalOf = opts.terminalOf ?? ((w) => w)
    this.#wordOf = opts.wordOf
    this.#dialogOf = opts.dialogOf
    this.#settleMs = opts.settleMs ?? SETTLE_MS
    this.#timeoutMs = opts.timeoutMs ?? SEND_TIMEOUT_MS
    this.#timers = opts.timers ?? defaultTimers
    this.#log = opts.log ?? (() => {})
  }

  /** Whether the queue believes hc is connected (see connection()). */
  get connected(): boolean {
    return this.#connected
  }

  /**
   * A person pressed Send. Returns the item as it stands after the press. The same clientId again never sends twice:
   * it returns the existing item, except that a `held` item is pressed again (moved to the end of the queue).
   */
  enqueue(worker: string, req: EnqueueRequest): PendingSend {
    const clientId = req?.clientId
    if (!validClientId(clientId)) {
      return { clientId: String(clientId ?? ''), text: '', state: 'refused', at: this.#now(), reason: 'invalid_client_id' }
    }
    const existing = this.#byId.get(clientId)
    if (existing) {
      if (existing.state === 'held') this.#repress(existing)
      return this.#view(existing)
    }
    const remembered = this.#left.get(clientId)
    if (remembered) return { ...remembered }

    const mode: SendMode = req.mode === 'steer' ? 'steer' : 'auto'
    const at = this.#now()
    const prepared = typeof req.text === 'string'
      ? prepareText(req.text, this.#harnessOf(worker))
      : { ok: false as const, reason: PROMPT_REFUSED, why: 'empty' as const }
    const item: Item = prepared.ok
      ? { worker, clientId, text: prepared.text, payload: prepared.payload, key: prepared.key, mode, state: 'queued', at }
      : { worker, clientId, text: typeof req.text === 'string' ? req.text.slice(0, 200) : '', payload: '', key: '', mode,
          state: 'refused', at, reason: prepared.reason }
    if (!prepared.ok) this.#log('send refused before sending', { worker, clientId, why: prepared.why })
    const q = this.#queue(worker)
    q.items.push(item)
    this.#byId.set(clientId, item)
    if (item.state === 'queued') this.#admit(item)
    this.#prune(q)
    this.#pump(worker)
    this.#changed(worker)
    return this.#view(item)
  }

  /** The worker's items in queue order (oldest press first). */
  list(worker: string): PendingSend[] {
    return (this.#workers.get(worker)?.items ?? []).map((i) => this.#view(i))
  }

  /** The receipt for a clientId, live or remembered. */
  receipt(clientId: string): SendReceipt | undefined {
    const item = this.#byId.get(clientId)
    const p = item ? this.#view(item) : this.#left.get(clientId)
    return p ? receiptOf(p) : undefined
  }

  /** Resolves once the item has left `queued` and `sending` (or left the list). */
  settled(clientId: string): Promise<SendReceipt | undefined> {
    const now = this.receipt(clientId)
    if (!now || (now.state !== 'queued' && now.state !== 'sending')) return Promise.resolve(now)
    return new Promise((resolve) => {
      const list = this.#waiters.get(clientId) ?? []
      list.push(resolve)
      this.#waiters.set(clientId, list)
    })
  }

  /** Called with the worker and its whole list on every change. Returns the unsubscribe. */
  onChange(cb: (worker: string, pending: PendingSend[]) => void): () => void {
    this.#listeners.add(cb)
    return () => this.#listeners.delete(cb)
  }

  /** Takes back an item that was never sent (`queued` or `held`). Returns whether it did. */
  cancel(worker: string, clientId: string): boolean {
    const item = this.#byId.get(clientId)
    if (!item || item.worker !== worker || (item.state !== 'queued' && item.state !== 'held')) return false
    this.#remove(item, { ...this.#view(item), state: 'refused', reason: 'cancelled' })
    this.#pump(worker)
    this.#changed(worker)
    return true
  }

  /**
   * Drops a finished or waiting item from the list (accepted, agent-queued, uncertain, delivered, refused). Its id is
   * remembered, so the same request is never sent again. An item in flight cannot be dismissed. Returns whether it did.
   */
  dismiss(worker: string, clientId: string): boolean {
    const item = this.#byId.get(clientId)
    if (!item || item.worker !== worker || !(SETTLED.has(item.state) || WAITING.has(item.state))) {
      return false
    }
    if (this.#workers.get(worker)?.inFlight === item) return false
    this.#remove(item, this.#view(item))
    this.#changed(worker)
    return true
  }

  /** What the queue learns about a worker: a transcript user message, a status change, a reattach, or its removal. */
  observe(worker: string, evidence: Evidence): void {
    const q = this.#workers.get(worker)
    switch (evidence.kind) {
      case 'user-message': {
        if (!q) return
        const hit = deliveredBy(q.items, evidence, EVIDENCE_SKEW_MS)
        if (!hit) return
        hit.state = 'delivered'
        delete hit.reason
        this.#settle(hit)
        this.#prune(q)
        this.#changed(worker)
        return
      }
      case 'agent-queued': {
        // typed into a working agent, which holds it in its own queue: not delivered until its prompt shows
        if (!q) return
        const hit = enqueuedBy(q.items, evidence, EVIDENCE_SKEW_MS)
        if (!hit) return
        hit.state = 'agent-queued'
        delete hit.reason
        delete hit.guarded
        this.#settle(hit)
        this.#changed(worker)
        return
      }
      case 'agent-queue-cleared': {
        // the agent put its queue back into its input box: typed, not taken; only its prompt can still deliver it
        if (!q) return
        const back = clearedBy(q.items, evidence, EVIDENCE_SKEW_MS)
        for (const i of back) {
          i.state = 'accepted'
          i.reason = AGENT_QUEUE_CLEARED
        }
        if (back.length > 0) this.#changed(worker)
        return
      }
      case 'status': {
        if (evidence.status === 'working' && this.#seen.get(worker) !== 'working') this.#workingSince.set(worker, this.#now())
        this.#seen.set(worker, evidence.status)
        if (!q) return
        let moved = false
        if (evidence.status === 'blocked') moved = this.#hold(q, 'blocked')
        else if (evidence.status === 'closed') moved = this.#refuseWaiting(q, 'finished')
        const inFlight = q.inFlight
        this.#pump(worker)
        // a worker that left `working` lets the head go: the listeners see it `sending` (C14 fix)
        if (moved || q.inFlight !== inFlight) this.#changed(worker)
        return
      }
      case 'reconnect': {
        if (q && this.#hold(q, 'reconnect')) this.#changed(worker)
        return
      }
      case 'gone': {
        this.#seen.delete(worker)
        this.#workingSince.delete(worker)
        if (q && this.#refuseWaiting(q, 'gone')) this.#changed(worker)
        return
      }
    }
  }

  /**
   * hc's connection went down or came back. Down: every queued item is held. Up: nothing is sent; held items wait for
   * a new press. A call in flight is settled by the hc client (a drop after the write rejects as uncertain).
   */
  connection(up: boolean): void {
    this.#connected = up
    if (up) return
    for (const [worker, q] of this.#workers) if (this.#hold(q, 'disconnected')) this.#changed(worker)
  }

  /**
   * Interrupts the worker's turn (hc presses esc or ctrl+c; it never escalates). Queued items are held first, so
   * nothing the person queued goes into the turn that follows. Prompts never go through terminal.keys.
   */
  async interrupt(worker: string): Promise<unknown> {
    const q = this.#workers.get(worker)
    if (q && this.#hold(q, 'interrupted')) this.#changed(worker)
    return this.#hc.call('terminal.interrupt', { terminal: this.#terminalOf(worker) }, { timeoutMs: INTERRUPT_TIMEOUT_MS })
  }

  // ---- inside

  #queue(worker: string): WorkerQueue {
    let q = this.#workers.get(worker)
    if (!q) this.#workers.set(worker, (q = { items: [] }))
    return q
  }

  #view(i: Item): PendingSend {
    const p: PendingSend = { clientId: i.clientId, text: i.text, state: i.state, at: i.at }
    if (i.reason !== undefined) p.reason = i.reason
    if (i.mode === 'steer') p.mode = 'steer'
    return p
  }

  /** A fresh press: held while the worker is blocked or hc is down, refused when the worker has ended. */
  #admit(item: Item): void {
    const status = this.#statusOf(item.worker)
    if (!this.#connected) this.#setHeld(item, 'disconnected')
    else if (status === 'blocked') this.#setHeld(item, 'blocked')
    else if (status === 'closed') {
      item.state = 'refused'
      item.reason = 'finished'
    }
  }

  #repress(item: Item): void {
    const q = this.#queue(item.worker)
    q.items.splice(q.items.indexOf(item), 1)
    q.items.push(item)
    item.state = 'queued'
    delete item.reason
    item.at = this.#now()
    this.#admit(item)
    this.#pump(item.worker)
    this.#changed(item.worker)
  }

  #setHeld(item: Item, reason: HeldReason): void {
    item.state = 'held'
    item.reason = reason
    this.#settle(item)
  }

  /** Every queued item of the worker goes back to the person. Returns whether any moved. */
  #hold(q: WorkerQueue, reason: HeldReason): boolean {
    let moved = false
    for (const i of q.items) {
      if (i.state !== 'queued') continue
      this.#setHeld(i, reason)
      moved = true
    }
    return moved
  }

  /** Every item that was never sent (queued or held) is refused: the worker ended or went away. */
  #refuseWaiting(q: WorkerQueue, reason: string): boolean {
    let moved = false
    for (const i of q.items) {
      if (i.state !== 'queued' && i.state !== 'held') continue
      i.state = 'refused'
      i.reason = reason
      this.#settle(i)
      moved = true
    }
    if (moved) this.#prune(q)
    return moved
  }

  #pump(worker: string): void {
    const q = this.#workers.get(worker)
    if (!q || q.inFlight) return
    const head = q.items.find((i) => i.state === 'queued')
    if (!head) return
    const status = this.#statusOf(worker)
    let moved: boolean | undefined
    if (!this.#connected) moved = this.#hold(q, 'disconnected')
    else if (status === 'blocked') moved = this.#hold(q, 'blocked')
    else if (status === 'closed') moved = this.#refuseWaiting(q, 'finished')
    if (moved !== undefined) {
      if (moved) this.#changed(worker)
      return
    }
    // mode auto waits out a working turn (FIFO: everything behind it waits too); hc's `if: idle` guards the race
    if (head.mode === 'auto' && status === 'working') return
    const dialogOn = this.#dialogOf?.(worker)
    if (dialogOn) this.#look(q, head, dialogOn)
    else this.#dispatch(q, head)
  }

  /**
   * FXB: before typing into a worker whose harness draws dialogs, the settle hold after `working` began, then one read
   * of the visible screen. A dialog there (or a status that moved to blocked or closed meanwhile) refuses the item as
   * hc's own refusal would, nothing typed: the page keeps the text and the item never reads `accepted`. The item is
   * `sending` and in flight while it is looked at, so nothing behind it goes first and cancel cannot take it back.
   */
  #look(q: WorkerQueue, item: Item, dialogOn: (screen: string) => boolean): void {
    item.state = 'sending'
    delete item.reason
    q.inFlight = item
    // #looked catches its own throws (#lookThrew). This catch is for a throw from the log callback inside that
    // handling: nobody awaits the look, and an unhandled rejection is fatal to the floor (packages/boot/src/fail-loud.ts)
    this.#looked(q, item, dialogOn).catch(() => {})
  }

  async #looked(q: WorkerQueue, item: Item, dialogOn: (screen: string) => boolean): Promise<void> {
    const worker = item.worker
    /** terminal.send was called for the item: its answer settles it, whatever throws after. */
    let sent = false
    try {
      // the status can turn `working` again during the hold: wait out the newest start (bounded, a flapping status ends)
      for (let round = 0; round < 5; round++) {
        const since = this.#workingSince.get(worker)
        const wait = since === undefined ? 0 : since + this.#settleMs - this.#now()
        if (wait <= 0) break
        await new Promise<void>((resolve) => this.#timers.set(resolve, wait))
      }
      const screen = await this.#readScreen(worker)
      if (q.inFlight !== item || this.#byId.get(item.clientId) !== item || item.state !== 'sending') return
      q.inFlight = undefined
      const status = this.#statusOf(worker)
      let refused: string | undefined
      if (!this.#connected) {
        this.#setHeld(item, 'disconnected')
        this.#hold(q, 'disconnected')
      } else if (item.mode === 'auto' && status === 'working') {
        // a turn began during the hold: mode auto waits it out, as it would have before the look
        item.state = 'queued'
      } else if (status === 'blocked') refused = 'blocked'
      else if (status === 'closed') refused = 'finished'
      else if (screen !== undefined && dialogOn(screen)) refused = 'blocked'
      else {
        this.#dispatch(q, item)
        sent = true
        this.#changed(worker)
        return
      }
      if (refused !== undefined) {
        item.state = 'refused'
        item.reason = refused
        this.#settle(item)
        // FIFO, as after hc's own refusal: what was queued behind it goes back to the person
        this.#hold(q, 'after-refused')
        this.#prune(q)
        // logged once the item is refused: a log callback that throws must not leave it to #lookThrew to send
        this.#log('send refused before typing: the screen or status shows the worker is not taking input', {
          worker, clientId: item.clientId, reason: refused, dialog: refused === 'blocked' && status !== 'blocked',
        })
      }
      if (item.state !== 'queued') this.#pump(worker)
      this.#changed(worker)
    } catch (err) {
      this.#lookThrew(q, item, err, sent)
    }
  }

  /**
   * A throw inside the look: the dialog detector, a status, clock, timer or terminal callback (review-FX-landed
   * finding 2). It is logged and the item settles; it is never left `sending`. An item not yet sent goes on as after a
   * failed screen read: sent without the look, hc's own `blocked` check still holds. An item whose terminal.send step
   * threw is refused `queue_error`: every step of #dispatch that can throw comes before its hc call, so nothing was
   * typed, and what was queued behind it goes back to the person as after hc's own refusal. An item already sent or
   * settled when the throw came is left as it is.
   */
  #lookThrew(q: WorkerQueue, item: Item, err: unknown, sent: boolean): void {
    const worker = item.worker
    let outcome = 'the item was already sent or settled; left as it is'
    if (!sent && this.#byId.get(item.clientId) === item && item.state === 'sending') {
      if (q.inFlight === item) q.inFlight = undefined
      let again: unknown
      if (!this.#dispatched.has(item.clientId) && q.inFlight === undefined) {
        try {
          this.#dispatch(q, item)
          outcome = 'sending without the look'
        } catch (e) {
          again = e
        }
      }
      if (outcome !== 'sending without the look') {
        if (q.inFlight === item) q.inFlight = undefined
        item.state = 'refused'
        item.reason = 'queue_error'
        this.#settle(item)
        this.#hold(q, 'after-refused')
        this.#prune(q)
        outcome = `refused queue_error, nothing typed${again === undefined ? '' : ` (sending without the look threw too: ${String(again)})`}`
      }
    }
    this.#changed(worker)
    this.#log(`screen guard threw; ${outcome}`, { worker, clientId: item.clientId, error: String(err) })
  }

  /** The worker's visible screen (terminal.read lines 0), or undefined when the read fails or runs over. */
  async #readScreen(worker: string): Promise<string | undefined> {
    let timer: unknown
    try {
      const read = Promise.resolve(this.#hc.call<{ text?: unknown }>(
        'terminal.read', { terminal: this.#terminalOf(worker), lines: 0, caller: this.#caller }, { timeoutMs: SCREEN_READ_TIMEOUT_MS },
      ))
      const over = new Promise<undefined>((resolve) => {
        timer = this.#timers.set(() => resolve(undefined), SCREEN_READ_TIMEOUT_MS + GUARD_GRACE_MS)
      })
      const r = await Promise.race([read, over])
      if (r === undefined) {
        this.#log('screen read before a send never answered; sending without it', { worker })
        return undefined
      }
      return typeof r?.text === 'string' ? r.text : undefined
    } catch (err) {
      this.#log('screen read before a send failed; sending without it', { worker, error: String(err) })
      return undefined
    } finally {
      if (timer !== undefined) this.#timers.clear(timer)
    }
  }

  #ifFor(item: Item): 'idle' | undefined {
    if (item.mode === 'steer') return undefined
    if (!this.#wordOf) return 'idle'
    const word = this.#wordOf(item.worker)
    if (word === null || word === 'done') return undefined
    return 'idle'
  }

  #dispatch(q: WorkerQueue, item: Item): void {
    if (this.#dispatched.has(item.clientId)) {
      // unreachable by construction (an item leaves `queued` before its one call); kept as the last line of rule 1
      item.state = 'uncertain'
      item.reason = 'already_sent'
      this.#log('refusing a second terminal.send for one clientId', { worker: item.worker, clientId: item.clientId })
      this.#settle(item)
      return
    }
    this.#remember(item.clientId)
    item.state = 'sending'
    delete item.reason
    item.sentAt = this.#now()
    item.sendSeq = ++this.#sendSeq
    q.inFlight = item
    const params: Record<string, unknown> = {
      terminal: this.#terminalOf(item.worker), text: item.payload, caller: this.#caller, wait: false,
    }
    const cond = this.#ifFor(item)
    if (cond) params.if = cond
    const guard = this.#timers.set(() => this.#guardFired(item), this.#timeoutMs + GUARD_GRACE_MS)
    let call: Promise<unknown>
    try {
      call = Promise.resolve(this.#hc.call('terminal.send', params, { timeoutMs: this.#timeoutMs }))
    } catch (err) {
      call = Promise.reject(err)
    }
    call.then(
      () => this.#answered(item, guard, null),
      (err: unknown) => this.#answered(item, guard, err ?? new Error('terminal.send failed')),
    )
  }

  #guardFired(item: Item): void {
    const q = this.#workers.get(item.worker)
    if (!q || q.inFlight !== item) return
    if (item.state !== 'sending') {
      // the transcript already proved it (agent-queued or delivered) while hc never answered: the outcome stands, and
      // the slot frees so the queue behind it is not stuck on a call that will not settle
      q.inFlight = undefined
      this.#log('terminal.send never answered after its message was seen; slot freed', { worker: item.worker, clientId: item.clientId })
      this.#pump(item.worker)
      this.#changed(item.worker)
      return
    }
    item.guarded = true
    item.state = 'uncertain'
    item.reason = 'timeout'
    q.inFlight = undefined
    this.#log('terminal.send never answered; uncertain, not retried', { worker: item.worker, clientId: item.clientId })
    this.#hold(q, 'after-uncertain')
    this.#settle(item)
    this.#prune(q)
    this.#changed(item.worker)
  }

  /** hc answered the item's one terminal.send: `err` null for a reply. */
  #answered(item: Item, guard: unknown, err: unknown): void {
    this.#timers.clear(guard)
    const q = this.#workers.get(item.worker)
    const releasing = q?.inFlight === item
    if (releasing) q.inFlight = undefined
    const live = this.#byId.get(item.clientId) === item
    // the answer can move a send still in flight, or one the queue's own guard gave up on; delivered stays delivered
    const open = item.state === 'sending' || (item.state === 'uncertain' && item.guarded === true)
    if (live && open) {
      if (err === null) {
        item.state = 'accepted'
        delete item.reason
      } else {
        const { definite, kind } = classify(err)
        item.state = definite ? 'refused' : 'uncertain'
        item.reason = kind ?? 'unknown_outcome'
        // FIFO: what the person queued behind a send that did not go cleanly goes back to them
        if (releasing && q) this.#hold(q, definite ? 'after-refused' : 'after-uncertain')
      }
      delete item.guarded
      this.#settle(item)
      if (q) this.#prune(q)
    } else if (err !== null && (item.state === 'delivered' || item.state === 'agent-queued')) {
      this.#log(`terminal.send failed after its message was seen in the transcript; kept ${item.state}`, {
        worker: item.worker, clientId: item.clientId, kind: classify(err).kind,
      })
    }
    this.#pump(item.worker)
    this.#changed(item.worker)
  }

  #remove(item: Item, remembered: PendingSend): void {
    const q = this.#workers.get(item.worker)
    if (q) q.items.splice(q.items.indexOf(item), 1)
    this.#byId.delete(item.clientId)
    this.#left.set(item.clientId, remembered)
    while (this.#left.size > KNOWN_IDS_MAX) this.#left.delete(this.#left.keys().next().value as string)
    this.#settle(item, receiptOf(remembered))
  }

  #remember(clientId: string): void {
    this.#dispatched.add(clientId)
    while (this.#dispatched.size > KNOWN_IDS_MAX) this.#dispatched.delete(this.#dispatched.keys().next().value as string)
  }

  /** Keeps each worker's list bounded: the oldest settled items, then the oldest open ones, leave it. */
  #prune(q: WorkerQueue): void {
    const drop = (keep: number, pick: (i: Item) => boolean) => {
      const picked = q.items.filter(pick)
      for (const i of picked.slice(0, Math.max(0, picked.length - keep))) this.#remove(i, this.#view(i))
    }
    drop(SETTLED_KEEP, (i) => SETTLED.has(i.state))
    drop(OPEN_KEEP, (i) => WAITING.has(i.state) && q.inFlight !== i)
  }

  /** Wakes settled() waiters once an item has left queued and sending. */
  #settle(item: Item, receipt?: SendReceipt): void {
    const r = receipt ?? receiptOf(this.#view(item))
    if (r.state === 'queued' || r.state === 'sending') return
    const waiting = this.#waiters.get(item.clientId)
    if (!waiting) return
    this.#waiters.delete(item.clientId)
    for (const w of waiting) w(r)
  }

  #changed(worker: string): void {
    if (this.#listeners.size === 0) return
    const pending = this.list(worker)
    for (const cb of this.#listeners) {
      try {
        cb(worker, pending)
      } catch (err) {
        this.#log('send queue listener threw', { worker, error: String(err) })
      }
    }
  }
}

export function receiptOf(p: PendingSend): SendReceipt {
  const r: SendReceipt = { clientId: p.clientId, state: p.state }
  if (p.reason !== undefined) r.reason = p.reason
  return r
}

/** Whether a failed terminal.send definitely typed nothing, and its hc kind. Anything unclear is not definite. */
export function classify(err: unknown): { definite: boolean; kind?: string } {
  const e = err !== null && typeof err === 'object' ? (err as { kind?: unknown; uncertain?: unknown }) : {}
  const kind = typeof e.kind === 'string' && e.kind ? e.kind : undefined
  const definite = e.uncertain === false && kind !== undefined && DEFINITE_KINDS.has(kind)
  return kind === undefined ? { definite } : { definite, kind }
}
