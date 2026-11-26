/**
 * Brain delivery (plan P2 F18): how what the floor has for the brain reaches the brain's hc terminal. The brain is the
 * standing worker whose `worker-binding:` row has role `brain` (`agency up` launches it, `agency adopt … --as` binds one).
 * Three durable queues end here: the assessor's `assessment` effect (candidate cards, through `assessor.useDeliver`), and
 * the brain inbox's `relay` (reports, follow-ups, failures that wake it) and `notice` (receipts it reads at its next turn).
 *
 * Each message is typed into the terminal as one line of JSON, and only while the brain can take it: a live terminal on
 * the core hc follows, carrying this floor's labels and the bound pid, whose OSC 7501 word is `idle` (sent with hc's
 * `if: idle` guard) or `done` (hc's `if` cannot say `done`; a blocked brain is still refused by hc). A brain that is
 * working, blocked or gone makes the message wait (`Later`: no failure counted, the effect retries). hc has no way to add
 * text to a terminal without waking its program, so a notice is typed like a relay and costs the brain a turn. A send that
 * got no answer counts as delivered: the floor never types the same message twice.
 */
import type { Candidate } from '@factory-floor/core'
import { HcBlocked, HcFinished, HcNotFound, HcPortError, HcStatusMismatch, LABEL, type HcPort, type HcTerminal } from '@factory-floor/hc'
import { KV, Later, type Effects, type EffectPayloads, type Store, type WorkerBinding } from '@factory-floor/store'
import type { CandidateCard, DeliverCandidate, QueueAssessor } from './assessor.ts'

/** Where brain delivery logs. */
export interface BrainLog {
  info(format: string, ...args: unknown[]): void
  warn(format: string, ...args: unknown[]): void
}

/** What brain delivery reads and calls. */
export interface BrainHost {
  readonly store: Pick<Store, 'get' | 'keys'>
  /** The `floor.id` label every terminal of this floor carries. */
  readonly masterId: string
  /** hc as the floor's caller (`floor:<master id>`). */
  readonly hc: Pick<HcPort, 'get' | 'send'>
  /** The id of the core hc follows now, or null while it follows none. */
  core(): string | null
  readonly log: BrainLog
}

/** hc error kinds after which nothing was typed and the message can wait for the next attempt. */
const WAITING_KINDS = new Set(['no_core', 'unavailable', 'cancelled', 'unreachable'])

/** The brain's standing binding, when one is bound. */
export function brainBinding(store: Pick<Store, 'get' | 'keys'>): WorkerBinding | undefined {
  for (const key of store.keys(KV.workers.binding)) {
    const binding = store.get(key)
    if (binding?.role === 'brain') return binding
  }
  return undefined
}

/**
 * How text may go into a program whose OSC 7501 word is `word`: guarded by hc's `if: idle`; unguarded, when the word is
 * `done` (hc's `if` cannot say it) or the program never reported a word at all; or not now.
 */
export function typeGuard(word: string | null, reported: boolean): 'idle' | 'unguarded' | 'wait' {
  if (word === 'idle') return 'idle'
  if (word === 'done') return 'unguarded'
  if (word === null && !reported) return 'unguarded'
  return 'wait'
}

/** A notice as the brain reads it: one JSON line with its summary and facts. */
export function noticeText(value: Record<string, unknown>, summary: string): string {
  return JSON.stringify({ kind: 'notice', summary, ...value })
}

/** Why the brain's terminal cannot take text now, or the terminal when it can. */
export function brainReadiness(host: Pick<BrainHost, 'masterId'>, brain: WorkerBinding, core: string | null, terminal: HcTerminal | undefined):
  { ready: true; terminal: HcTerminal } | { ready: false; why: string } {
  if (core === null) return { ready: false, why: 'hc is not connected' }
  if (core !== brain.core) return { ready: false, why: `the brain ${brain.worker} ran on core ${brain.core}, and hc follows ${core} now: agency up --existing` }
  if (!terminal || terminal.state !== 'live') return { ready: false, why: `the brain's terminal ${brain.address} has ended: agency up --existing` }
  if (terminal.labels[LABEL.id] !== host.masterId || terminal.labels[LABEL.worker] !== brain.worker) {
    return { ready: false, why: `terminal ${brain.address} no longer carries this floor's labels for ${brain.worker}` }
  }
  if (brain.pid !== undefined && typeof terminal.pid === 'number' && terminal.pid !== brain.pid) {
    return { ready: false, why: `another program (pid ${terminal.pid}, not ${brain.pid}) runs in ${brain.address}` }
  }
  return { ready: true, terminal }
}

/** Types the floor's messages into the brain's terminal, one at a time. */
export class BrainDelivery {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly host: BrainHost) {}

  /** The assessor's deliverer: a candidate card. */
  readonly deliver: DeliverCandidate = (_candidate: Candidate, card: CandidateCard) => this.type(`candidate ${card.eval_id}`, JSON.stringify(card))
  /** The `relay` effect handler. */
  readonly relay = (payload: EffectPayloads['relay'], requestId: string): Promise<void> => this.type(`relay ${requestId}`, payload.text)
  /** The `notice` effect handler. */
  readonly notice = (payload: EffectPayloads['notice'], name: string): Promise<void> =>
    this.type(`notice ${name}`, noticeText(payload.value, payload.summary))

  /**
   * Types `text` into the brain once it can take it. Calls run one after another, so a second message meets the brain
   * busy with the first and waits.
   * @throws Later while no brain is bound, hc follows no core or another one, or the brain is not idle.
   */
  type(what: string, text: string): Promise<void> {
    const run = this.chain.then(() => this.typeNow(what, text))
    this.chain = run.catch(() => {})
    return run
  }

  private async typeNow(what: string, text: string): Promise<void> {
    const { host } = this
    const brain = brainBinding(host.store)
    if (!brain) throw new Later(`No brain is bound (agency up, or agency adopt <terminal> --as <brain>); the ${what} waits`)
    const core = host.core()
    const terminal = core === null || core !== brain.core ? undefined : await this.read(brain.address, what)
    const readiness = brainReadiness(host, brain, core, terminal)
    if (!readiness.ready) throw new Later(`${readiness.why}; the ${what} waits`)
    const word = readiness.terminal.status?.state ?? null
    const guard = typeGuard(word, readiness.terminal.reported)
    if (guard === 'wait') throw new Later(`the brain ${brain.worker} is ${word}; the ${what} waits for it to be idle`)
    try {
      await host.hc.send(brain.address, text, guard === 'idle' ? { if: 'idle' } : {})
    } catch (error) {
      if (error instanceof HcPortError && error.uncertain) {
        host.log.warn('the %s to the brain %s got no answer from hc; it counts as delivered and is never typed twice (read %s)', what, brain.worker, brain.address)
        return
      }
      if (error instanceof HcStatusMismatch || error instanceof HcBlocked || error instanceof HcFinished || error instanceof HcNotFound
        || (error instanceof HcPortError && WAITING_KINDS.has(error.kind))) {
        throw new Later(`the brain ${brain.worker} did not take the ${what}: ${error.message}`)
      }
      throw error
    }
  }

  private async read(address: string, what: string): Promise<HcTerminal | undefined> {
    try {
      return await this.host.hc.get(address)
    } catch (error) {
      if (error instanceof HcPortError && (error.uncertain || WAITING_KINDS.has(error.kind))) throw new Later(`hc did not answer: ${error.message}; the ${what} waits`)
      throw error
    }
  }
}

/** The relay and notice handlers registered on an Effects queue, and the delivery they hand their rows to now. */
interface Slot { current?: BrainDelivery }
const SLOTS = new WeakMap<Effects, Slot>()
const NO_BRAIN_PLUGIN = 'No brain delivery runs in this process'

/**
 * Makes `delivery` the way candidates, relays and notices reach the brain, until the returned disposer runs. The `relay`
 * and `notice` effect handlers are registered on `runtime.effects` once; while no delivery is attached their rows wait.
 * @throws when a brain delivery is attached already.
 */
export function attachBrain(runtime: { readonly effects: Effects; readonly assessor: Pick<QueueAssessor, 'useDeliver'> }, delivery: BrainDelivery): () => void {
  let slot = SLOTS.get(runtime.effects)
  if (!slot) {
    const created: Slot = slot = {}
    const through = <K extends 'relay' | 'notice'>(kind: K) => (payload: EffectPayloads[K], key: string): Promise<void> => {
      const current = created.current
      if (!current) throw new Later(NO_BRAIN_PLUGIN)
      return kind === 'relay' ? current.relay(payload as EffectPayloads['relay'], key) : current.notice(payload as EffectPayloads['notice'], key)
    }
    // Relays and notices reach the brain in the order they were queued; a waiting one holds back those after it.
    runtime.effects.handle('relay', through('relay'), { ordered: true, retry: [2000, 30_000] })
    runtime.effects.handle('notice', through('notice'), { ordered: true, retry: [2000, 30_000] })
    SLOTS.set(runtime.effects, slot)
  }
  if (slot.current) throw new Error('A brain delivery is attached already')
  const undeliver = runtime.assessor.useDeliver(delivery.deliver)
  slot.current = delivery
  const attached = slot
  return () => {
    undeliver()
    if (attached.current === delivery) attached.current = undefined
  }
}
