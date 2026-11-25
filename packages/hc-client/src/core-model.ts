// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-model.ts
// Changed: trimmed for the floor: no layout documents, no OpenCode session notes, no Letta titles, no host platform; a labels change is an `updated`, not a `layout`.
/**
 * The core model: what hc's snapshot and events say of a core's terminals and agents, as change
 * records, so every consumer (the floor's executor, the chat overlay) shows a terminal's state by
 * one rule. A status that leaves `working` for idle or done is told only with the `turn` event that
 * counts it: the turn decides done, not the word before it.
 */

import type { AgentStatus } from './attention.ts'
import type { HcEvent } from './events.ts'
import { agentOf, agentStatusOf, type HcForeground, type HcStatus, foregroundOf, isRecord, onOtherMachine, reportedFacts, shownStatusOf } from './status.ts'

/**
 * What of a status the rows draw beyond its state, as `coreModel` compares reports: the kind and
 * message of a blocked agent, and its progress.
 */
function shownFacts(report: unknown): string {
  if (!isRecord(report) || typeof report['state'] !== 'string') return NO_FACTS
  const facts = reportedFacts({
    state: report['state'],
    ...(typeof report['app'] === 'string' ? { app: report['app'] } : {}),
    ...(typeof report['kind'] === 'string' ? { kind: report['kind'] } : {}),
    ...(typeof report['msg'] === 'string' ? { msg: report['msg'] } : {}),
    ...(typeof report['progress'] === 'number' ? { progress: report['progress'] } : {}),
  })
  return JSON.stringify([facts.agent_kind ?? null, facts.agent_message ?? null, facts.agent_progress ?? null])
}
const NO_FACTS = JSON.stringify([null, null, null])

/** A status report as hc sends it in a record or a `status` event; null when it is none. */
function statusOf(reported: unknown): HcStatus | null {
  if (!isRecord(reported) || typeof reported['state'] !== 'string') return null
  const { app, kind, msg } = reported
  return { state: reported['state'], ...(typeof app === 'string' ? { app } : {}), ...(typeof kind === 'string' ? { kind } : {}), ...(typeof msg === 'string' ? { msg } : {}) }
}

/** A terminal's labels as hc sends them, its string values only. */
function labelsOf(labels: unknown): Record<string, string> {
  if (!isRecord(labels)) return {}
  return Object.fromEntries(Object.entries(labels).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/**
 * What the core model learned from hc's snapshot or one event, each change in the order it happened:
 * - `status`: what a terminal shows changed, or its program reported a status that did not wait
 *   for the turn's end: `shown` as status.ts `shownStatusOf` shows it, `agent` the agent it runs,
 *   `status` its program's own report;
 * - `created`, `exited` (a program that ended by itself, always followed by `closed`), `closed`
 *   (also a terminal killed or removed), `updated` (what a fresh read shows of it changed: kind,
 *   message, progress, labels, a lost or restarted program, the agent in front).
 */
export type CoreChange =
  | { type: 'status'; terminal: string; status: HcStatus | null; shown: AgentStatus; agent: string | null }
  | { type: 'created' | 'exited' | 'closed' | 'updated'; terminal?: string }

/** The turn each terminal had when this process first saw it (the `herdr.seen` fallback of attention.ts). */
export type FirstTurn = (terminal: { address: string; turn: number }) => number

/**
 * What the core model is told from outside: `firstTurn`, the turn each terminal had when this
 * process first saw it; `observeSeen`, told each terminal's turn and labels as they are learned.
 */
export interface CoreModelOptions {
  firstTurn: FirstTurn
  observeSeen?: (address: string, turn: number, labels: Record<string, string>) => void
}

/**
 * What hc's snapshot and events say of this core's terminals, as change records. `seed` takes the
 * terminals of hc's snapshot at the start of the stream; `event` each event after it. Events given
 * before the seed wait for it and are answered by it; another machine's are none of this core's.
 */
export function coreModel({ firstTurn, observeSeen }: CoreModelOptions): { seed: (terminals: unknown) => CoreChange[]; event: (event: HcEvent) => CoreChange[] } {
  type Known = { status: HcStatus | null; front: HcForeground | null; argv: string[] | undefined; pid: number | null; turn: number; first: number; labels: Record<string, string>; shown: AgentStatus }
  const known = new Map<string, Known>()
  /** the agent a terminal runs, read as status.ts `agentOf` reads it */
  const agentNow = (status: HcStatus | null, entry: Known | undefined) => agentOf({ status, foreground: entry?.front ?? null, argv: entry?.argv, pid: entry?.pid ?? null })
  let early: HcEvent[] | null = []
  const remember = (record: unknown) => {
    if (!isRecord(record) || typeof record['address'] !== 'string') return
    const status = statusOf(record['status'])
    const turn = typeof record['turn'] === 'number' ? record['turn'] : 0
    const labels = labelsOf(record['labels'])
    const first = firstTurn({ address: record['address'], turn })
    known.set(record['address'], { status, front: foregroundOf(record['foreground']), argv: Array.isArray(record['argv']) && record['argv'].every((word) => typeof word === 'string') ? record['argv'] : undefined, pid: typeof record['pid'] === 'number' ? record['pid'] : null, turn, first, labels, shown: shownStatusOf(status, turn, labels, first) })
    observeSeen?.(record['address'], turn, labels)
  }
  const told = (address: string, status: HcStatus | null, shown: AgentStatus): CoreChange => ({ type: 'status', terminal: address, status, shown, agent: agentNow(status, known.get(address)) })
  const changed = (type: 'created' | 'exited' | 'closed' | 'updated', address: string | undefined): CoreChange => (address ? { type, terminal: address } : { type })
  /** A turn or a look (the `herdr.seen` label) that changes what a terminal shows is told as its status. */
  const retell = (address: string): CoreChange[] => {
    const entry = known.get(address)
    if (!entry) return []
    const shown = shownStatusOf(entry.status, entry.turn, entry.labels, entry.first)
    if (shown === entry.shown) return []
    entry.shown = shown
    return [told(address, entry.status, shown)]
  }
  /** what each terminal's last report said beyond its state (kind, message, progress) */
  const reported = new Map<string, string>()
  const event = (event: HcEvent): CoreChange[] => {
    // another machine's terminal is none of this core's workers
    if (event.machine !== undefined || (event.terminal !== undefined && onOtherMachine(event.terminal))) return []
    if (early) {
      early.push(event)
      return []
    }
    const address = event.terminal
    switch (event.type) {
      case 'status': {
        if (!address) return []
        const report = event.data?.['status']
        // a new kind, message or progress step (or one gone) is an update
        const facts = shownFacts(report)
        const before = reported.get(address) ?? NO_FACTS
        reported.set(address, facts)
        const changes = facts !== before ? [changed('updated', address)] : []
        const status = statusOf(report)
        const entry = known.get(address)
        if (!entry) return [...changes, told(address, status, agentStatusOf(status))]
        const was = entry.status?.state
        entry.status = status
        const shown = shownStatusOf(status, entry.turn, entry.labels, entry.first)
        // a turn ends with this status, then the `turn` event that counts it: whether it is done is decided there
        if (was === 'working' && (shown === 'idle' || shown === 'done')) return changes
        entry.shown = shown
        return [...changes, told(address, status, shown)]
      }
      case 'turn': {
        const entry = address ? known.get(address) : undefined
        if (!entry || typeof event.data?.['turn'] !== 'number') return []
        entry.turn = event.data['turn']
        observeSeen?.(address!, entry.turn, entry.labels)
        return retell(address!)
      }
      case 'created':
        remember(event.data)
        return [changed('created', address)]
      case 'finished':
        // hc's `killed` is a terminal.kill (the floor stopping a worker, `hc kill`); a signal sent
        // from anywhere else finishes as `exited`: only a program that ended by itself is an exit
        if (event.data?.['reason'] !== 'killed') return [changed('exited', address), changed('closed', address)]
        return [changed('closed', address)]
      case 'removed':
        if (address) {
          known.delete(address)
          reported.delete(address)
        }
        return [changed('closed', address)]
      case 'lost':
      case 'restarted':
        return [changed('updated', address)]
      case 'labels': {
        const entry = address ? known.get(address) : undefined
        if (!entry) return []
        entry.labels = labelsOf(event.data?.['labels'])
        observeSeen?.(address!, entry.turn, entry.labels)
        return [...retell(address!), changed('updated', address)]
      }
      case 'foreground': {
        // a program that reports nothing is named from the process in front of it
        const entry = address ? known.get(address) : undefined
        if (!entry) return []
        const before = agentNow(entry.status, entry)
        entry.front = foregroundOf(event.data)
        if (agentNow(entry.status, entry) === before) return []
        return [changed('updated', address), told(address!, entry.status, entry.shown)]
      }
      default:
        // size, title and doc change many times and show in the next read
        return []
    }
  }
  const seed = (terminals: unknown): CoreChange[] => {
    // what each terminal reported as the stream starts: a first event that drops a message or progress is a change
    const here = (Array.isArray(terminals) ? terminals : []).filter((terminal) => !isRecord(terminal) || typeof terminal['address'] !== 'string' || !onOtherMachine(terminal['address']))
    for (const terminal of here) {
      if (!isRecord(terminal) || typeof terminal['address'] !== 'string' || reported.has(terminal['address'])) continue
      reported.set(terminal['address'], shownFacts(terminal['status']))
    }
    for (const record of here) remember(record)
    const waiting = early ?? []
    early = null
    return waiting.flatMap((next) => event(next))
  }
  return { seed, event }
}
