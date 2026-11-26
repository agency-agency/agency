// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-model.ts
// Changed: trimmed for the floor: no layout documents, no OpenCode session notes, no Letta titles, no host platform; a labels change is an `updated`, not a `layout`. K2: the one model of a core's terminals (orchestrator resolution 14): it keeps each terminal's facts (CoreTerminal) for clients to read, takes hc's seq and the subscription's label filter, a seed replaces everything, a second rest report waits for its turn too, the last 7501 app names the agent, and a turn that ended on a prompt (blocked) is not a finished one; chat-status's StatusModel, which ripped the same file, is a view over it.
/**
 * The core model: what hc's snapshot and events say of a core's terminals and agents, as each
 * terminal's facts and as change records, so every consumer (the floor's executor, the chat
 * overlay) shows a terminal's state by one rule. A status that leaves `working` for idle or done is
 * told only with the `turn` event that counts it: the turn decides done, not the word before it.
 */

import { paneAgent } from './agent-identity.ts'
import type { AgentStatus } from './attention.ts'
import type { HcEvent } from './events.ts'
import { agentOf, agentStatusOf, agyPlanReview, type HcForeground, type HcStatus, foregroundOf, isRecord, onOtherMachine, reportedFacts, shownStatusOf } from './status.ts'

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

/** A status report as hc sends it in a record or a `status` event, hc's Status fields only; null when it is none. */
export function statusOf(reported: unknown): HcStatus | null {
  if (!isRecord(reported) || typeof reported['state'] !== 'string') return null
  const out: HcStatus = { state: reported['state'] }
  for (const key of ['app', 'kind', 'msg', 'title'] as const) {
    const value = reported[key]
    if (typeof value === 'string') out[key] = value
  }
  if (typeof reported['progress'] === 'number') out.progress = reported['progress']
  return out
}

/** A terminal's labels as hc sends them, its string values only. */
export function labelsOf(labels: unknown): Record<string, string> {
  if (!isRecord(labels)) return {}
  return Object.fromEntries(Object.entries(labels).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/** The process in front of a terminal with all four of hc's fields (the schema always sends them). */
export type CoreForeground = Required<HcForeground>

/** hc's record of the process in front of a terminal (status.ts `foregroundOf`), argv defaulting to its name alone and cwd to ''; null for none. */
export function coreForegroundOf(value: unknown): CoreForeground | null {
  const front = foregroundOf(value)
  return front && { pid: front.pid, name: front.name, argv: front.argv ?? [front.name], cwd: front.cwd ?? '' }
}

/** What the core model keeps of one terminal: hc's facts of it, and what the status rule reads. A new object on every change. */
export interface CoreTerminal {
  /** hc's address (`t7`) */
  address: string
  name: string | null
  /** the launch folder; `foreground.cwd` is where it is now */
  cwd: string
  argv: string[]
  pid: number | null
  /** the terminal's own title (OSC 0/2) */
  title: string | null
  labels: Record<string, string>
  /** the root OSC 7501 record; null when the program never said, or after it exited */
  status: HcStatus | null
  /**
   * The last 7501 `app` the program named. Each report replaces the whole record, and a report may leave `app` out, so
   * it is kept until hc clears the status (the program exited, or the shell came back to the front).
   */
  app: string | null
  /** whether the program ever sent a 7501 report */
  reported: boolean
  turn: number
  /** the turn the terminal had when this model first saw it (the done rule without a `herdr.seen` label) */
  firstTurn: number
  /**
   * The last turn that ended at rest, which the done rule reads. hc counts a turn each time the status leaves `working`,
   * so a prompt (`blocked`) counts one too; the person answers it, and a rest straight after the answer (a deny's
   * `idle`) ends no turn of its own. An explicit `done` straight after the prompt does end it (an allow the program
   * never reported `working` after). A record carries no word for its last turn: read from one, it is the turn. So the
   * prompt rule holds only while this model saw the prompt's `turn` event: on first sight of a blocked terminal, or a
   * seed after a gap (`missed`, a new subscription) that holds both the prompt and its answer, the record's turn is
   * taken as a rest, and a deny there shows done.
   */
  restTurn: number
  foreground: CoreForeground | null
  /** false once hc says `finished` */
  live: boolean
  /** why it ended (exited, killed, server_stop, ...), or why its program was lost */
  reason: string | null
  exitCode: number | null
  /**
   * A working → idle/done report waiting for the `turn` event that follows it: a turn decides done, not the status
   * before it (hc sends the status first, then the turn).
   */
  held: boolean
}

/**
 * One terminal record (`terminal.list`, a snapshot, a `created` or `restarted` event) as a CoreTerminal; null when it is
 * not a record of this core's own. `firstTurn` is the turn the model first saw it at, when it saw it before.
 */
export function terminalOf(record: unknown, firstTurn?: number): CoreTerminal | null {
  if (!isRecord(record) || typeof record['address'] !== 'string' || onOtherMachine(record['address'])) return null
  const turn = typeof record['turn'] === 'number' ? record['turn'] : 0
  const argv = record['argv']
  const status = statusOf(record['status'])
  return {
    address: record['address'],
    name: typeof record['name'] === 'string' && record['name'] !== '' ? record['name'] : null,
    cwd: typeof record['cwd'] === 'string' ? record['cwd'] : '',
    argv: Array.isArray(argv) && argv.every((word) => typeof word === 'string') ? argv : [],
    pid: typeof record['pid'] === 'number' ? record['pid'] : null,
    title: typeof record['title'] === 'string' && record['title'] !== '' ? record['title'] : null,
    labels: labelsOf(record['labels']),
    status,
    app: status?.app ?? null,
    reported: record['reported'] === true,
    turn,
    // a remembered first turn past this record's turn is another terminal's (a core that started afresh)
    firstTurn: firstTurn !== undefined && firstTurn <= turn ? firstTurn : turn,
    restTurn: turn,
    foreground: coreForegroundOf(record['foreground']),
    live: record['state'] !== 'finished',
    reason: typeof record['reason'] === 'string' ? record['reason'] : null,
    exitCode: typeof record['exit_code'] === 'number' ? record['exit_code'] : null,
    held: false,
  }
}

/**
 * What a terminal shows by the one rule: working while a rest report waits for its turn, else its program's word as
 * status.ts `shownStatusOf` shows it over the last turn that ended at rest. A finished terminal keeps its last word
 * here; a client shows it closed.
 */
export function terminalShown(terminal: Pick<CoreTerminal, 'status' | 'held' | 'restTurn' | 'labels' | 'firstTurn'>): AgentStatus {
  if (terminal.held) return 'working'
  return shownStatusOf(terminal.status, terminal.restTurn, terminal.labels, terminal.firstTurn)
}

/** The agent a terminal runs (agent-identity.ts `paneAgent`): the last 7501 app first, then the process in front, then what it launched. */
export function terminalAgent(terminal: Pick<CoreTerminal, 'status' | 'app' | 'foreground' | 'argv' | 'pid'>): string | null {
  const front = terminal.foreground
  return paneAgent({
    reported: terminal.status?.app ?? terminal.app,
    foreground: front?.argv.length ? front.argv : front?.name ? [front.name] : null,
    foregroundPid: front?.pid ?? null,
    launcher: terminal.argv.length ? { argv: terminal.argv, pid: terminal.pid } : null,
  })
}

/**
 * What the core model learned from hc's snapshot or one event, each change in the order it happened:
 * - `status`: what a terminal shows changed, or its program reported a status that did not wait
 *   for the turn's end: `shown` as `terminalShown` shows it, `agent` the agent it runs,
 *   `status` its program's own report;
 * - `created`, `exited` (a program that ended by itself, always followed by `closed`), `closed`
 *   (also a terminal killed or removed, gone from a fresh snapshot, or out of the label filter),
 *   `updated` (what a fresh read shows of it changed: kind, message, progress, labels, a lost or
 *   restarted program, the agent in front).
 */
export type CoreChange =
  | { type: 'status'; terminal: string; status: HcStatus | null; shown: AgentStatus; agent: string | null }
  | { type: 'created' | 'exited' | 'closed' | 'updated'; terminal?: string }

/** The turn each terminal had when this process first saw it (the `herdr.seen` fallback of attention.ts). */
export type FirstTurn = (terminal: { address: string; turn: number }) => number

/**
 * What the core model is told from outside: `firstTurn`, the turn each terminal had when this
 * process first saw it (by default the model's own memory: the first turn it saw while the terminal
 * stayed in view); `observeSeen`, told each terminal's turn and labels as they are learned; `labels`,
 * the label filter the subscription was made with (`events.subscribe {labels}`): a terminal whose
 * labels stop matching leaves (hc still sends that `labels` event), and one that starts matching
 * arrives with the `record` hc sends.
 */
export interface CoreModelOptions {
  firstTurn?: FirstTurn
  observeSeen?: (address: string, turn: number, labels: Record<string, string>) => void
  labels?: Record<string, string>
}

/**
 * What hc's snapshot and events say of this core's terminals. `seed` takes hc's snapshot (the
 * answer of `events.subscribe`, or a `missed`) and replaces everything; `event` each event after it.
 * Events given before the first seed wait for it and are answered by it; another machine's are none
 * of this core's.
 */
export interface CoreModel {
  /** `seq` is the snapshot's (hc's seq restarts with each core process, so it is taken as it is): an event at or below it is in it. */
  seed: (terminals: unknown, seq?: number) => CoreChange[]
  /** `seq` is hc's number for the event: one at or below the last applied is stale and dropped. */
  event: (event: HcEvent, seq?: number | null) => CoreChange[]
  terminal: (address: string) => CoreTerminal | undefined
  /** every terminal in view, in the order the snapshot listed them, then created */
  terminals: () => CoreTerminal[]
  /** whether a snapshot has been seeded */
  readonly seeded: boolean
  /** the seq of the last snapshot or event applied; -1 before the first seed, or after a seed hc gave none */
  readonly seq: number
}

/** Events kept while no snapshot is in; past this many the seed answers for them anyway. */
const EARLY_MAX = 10_000

export function coreModel({ firstTurn, observeSeen, labels: filterLabels }: CoreModelOptions = {}): CoreModel {
  const filter = filterLabels && Object.keys(filterLabels).length > 0 ? { ...filterLabels } : undefined
  const matches = (labels: Record<string, string>) => !filter || Object.entries(filter).every(([key, value]) => labels[key] === value)
  let known = new Map<string, CoreTerminal>()
  /** what each terminal was last told as showing */
  const told = new Map<string, AgentStatus>()
  /** what each terminal's last report said beyond its state (kind, message, progress) */
  const reported = new Map<string, string>()
  let early: { event: HcEvent; seq: number | null | undefined }[] | null = []
  let lastSeq = -1

  /**
   * A record (a snapshot's, a `created`, a newly matching `labels` record) as its terminal, the first turn kept from
   * `before`, and its last rest turn too while the turn has not moved.
   */
  const recordOf = (record: unknown, before: CoreTerminal | undefined): CoreTerminal | null => {
    if (!isRecord(record) || typeof record['address'] !== 'string') return null
    const turn = typeof record['turn'] === 'number' ? record['turn'] : 0
    const terminal = terminalOf(record, firstTurn ? firstTurn({ address: record['address'], turn }) : before?.firstTurn)
    return terminal && before && before.turn === terminal.turn ? { ...terminal, restTurn: before.restTurn } : terminal
  }
  const store = (terminal: CoreTerminal): void => {
    known.set(terminal.address, terminal)
    told.set(terminal.address, terminalShown(terminal))
    observeSeen?.(terminal.address, terminal.turn, terminal.labels)
  }
  const update = (before: CoreTerminal, patch: Partial<CoreTerminal>): CoreTerminal => {
    const next = { ...before, ...patch }
    known.set(next.address, next)
    return next
  }
  const forget = (address: string): void => {
    known.delete(address)
    told.delete(address)
    reported.delete(address)
  }
  const toldOf = (terminal: CoreTerminal, shown: AgentStatus): CoreChange => ({ type: 'status', terminal: terminal.address, status: terminal.status, shown, agent: terminalAgent(terminal) })
  const changed = (type: 'created' | 'exited' | 'closed' | 'updated', address: string | undefined): CoreChange => (address ? { type, terminal: address } : { type })
  /** A turn or a look (the `herdr.seen` label) that changes what a terminal shows is told as its status. */
  const retell = (terminal: CoreTerminal): CoreChange[] => {
    const shown = terminalShown(terminal)
    if (shown === told.get(terminal.address)) return []
    told.set(terminal.address, shown)
    return [toldOf(terminal, shown)]
  }

  const event = (event: HcEvent, seq?: number | null): CoreChange[] => {
    // another machine's terminal is none of this core's workers
    if (event.machine !== undefined || (event.terminal !== undefined && onOtherMachine(event.terminal))) return []
    if (early) {
      if (early.length < EARLY_MAX) early.push({ event, seq })
      return []
    }
    if (typeof seq === 'number') {
      if (seq <= lastSeq) return []
      lastSeq = seq
    }
    const address = event.terminal
    const data = event.data ?? {}
    const before = address === undefined ? undefined : known.get(address)
    switch (event.type) {
      case 'status': {
        if (!address) return []
        const report = data['status']
        // a new kind, message or progress step (or one gone) is an update
        const facts = shownFacts(report)
        const was = reported.get(address) ?? NO_FACTS
        reported.set(address, facts)
        const changes = facts !== was ? [changed('updated', address)] : []
        const status = statusOf(report)
        if (!before) return [...changes, { type: 'status', terminal: address, status, shown: agentStatusOf(status), agent: agentOf({ status, foreground: null }) }]
        const word = shownStatusOf(status, before.restTurn, before.labels, before.firstTurn)
        // a turn ends with this status, then the `turn` event that counts it: whether it is done is decided there
        // (a second rest report before that turn event waits too)
        const held = (before.held || before.status?.state === 'working') && (word === 'idle' || word === 'done')
        // the program's own `done` straight after a prompt (an allow it never reported `working` after) ends the
        // prompt's turn at rest; a deny's `idle` does not (C12)
        const doneAfterPrompt = before.status?.state === 'blocked' && !agyPlanReview(before.status) && status?.state === 'done' && before.turn > before.restTurn
        const next = update(before, {
          ...(doneAfterPrompt ? { restTurn: before.turn } : {}),
          status,
          app: status === null ? null : (status.app ?? before.app),
          reported: typeof data['reported'] === 'boolean' ? data['reported'] : before.reported,
          held,
        })
        if (held) return changes
        const shown = terminalShown(next)
        told.set(address, shown)
        return [...changes, toldOf(next, shown)]
      }
      case 'turn': {
        if (!before || typeof data['turn'] !== 'number') return []
        // `state`: the word the turn ended on. A prompt's turn is not a finished one (agy's plan review is its rest)
        const prompt = data['state'] === 'blocked' && !agyPlanReview(before.status)
        const next = update(before, { turn: data['turn'], restTurn: prompt ? before.restTurn : data['turn'], held: false })
        observeSeen?.(next.address, next.turn, next.labels)
        return retell(next)
      }
      case 'created': {
        const terminal = recordOf(event.data, before)
        if (terminal && (address === undefined || terminal.address === address)) store(terminal)
        return [changed('created', address)]
      }
      case 'restarted': {
        // a kept terminal's program started again: its record replaces what was known
        const terminal = recordOf(event.data, before)
        if (!terminal || terminal.address !== address) return [changed('updated', address)]
        known.set(address, terminal)
        observeSeen?.(address, terminal.turn, terminal.labels)
        return [changed('updated', address), ...retell(terminal)]
      }
      case 'finished':
        if (before) {
          update(before, {
            live: false,
            reason: typeof data['reason'] === 'string' ? data['reason'] : null,
            exitCode: typeof data['exit_code'] === 'number' ? data['exit_code'] : null,
            foreground: null,
            pid: null,
            held: false,
          })
        }
        // hc's `killed` is a terminal.kill (the floor stopping a worker, `hc kill`); a signal sent
        // from anywhere else finishes as `exited`: only a program that ended by itself is an exit
        if (data['reason'] !== 'killed') return [changed('exited', address), changed('closed', address)]
        return [changed('closed', address)]
      case 'removed':
        if (address) forget(address)
        return [changed('closed', address)]
      case 'lost':
        // a kept terminal whose program was lost stays live: it has no pid and no process in front
        if (before) {
          update(before, {
            pid: null,
            foreground: null,
            reason: typeof data['reason'] === 'string' ? data['reason'] : null,
            exitCode: typeof data['exit_code'] === 'number' ? data['exit_code'] : null,
          })
        }
        return [changed('updated', address)]
      case 'labels': {
        const labels = labelsOf(data['labels'])
        if (!before) {
          // `record`: the terminal newly matches the subscription's label filter
          const terminal = recordOf(data['record'], undefined)
          if (!terminal || terminal.address !== address) return []
          store({ ...terminal, labels })
          return [changed('created', address)]
        }
        if (!matches(labels)) {
          forget(before.address)
          return [changed('closed', address)]
        }
        const next = update(before, { labels })
        observeSeen?.(next.address, next.turn, labels)
        return [...retell(next), changed('updated', address)]
      }
      case 'title':
        // a title changes many times and shows in the next read
        if (before) update(before, { title: typeof data['title'] === 'string' && data['title'] !== '' ? data['title'] : null })
        return []
      case 'foreground': {
        // a program that reports nothing is named from the process in front of it
        if (!before) return []
        const agent = terminalAgent(before)
        const next = update(before, { foreground: coreForegroundOf(event.data) })
        if (terminalAgent(next) === agent) return []
        return [changed('updated', address), toldOf(next, told.get(next.address) ?? terminalShown(next))]
      }
      default:
        // size, keep and doc change nothing a terminal shows
        return []
    }
  }

  const seed = (terminals: unknown, seq?: number): CoreChange[] => {
    // what each terminal reported as the stream starts: a first event that drops a message or progress is a change
    const here = (Array.isArray(terminals) ? terminals : []).filter((terminal) => !isRecord(terminal) || typeof terminal['address'] !== 'string' || !onOtherMachine(terminal['address']))
    for (const terminal of here) {
      if (!isRecord(terminal) || typeof terminal['address'] !== 'string' || reported.has(terminal['address'])) continue
      reported.set(terminal['address'], shownFacts(terminal['status']))
    }
    const before = known
    known = new Map()
    for (const record of here) {
      const address = isRecord(record) && typeof record['address'] === 'string' ? record['address'] : undefined
      const terminal = address === undefined ? null : recordOf(record, before.get(address))
      if (terminal && matches(terminal.labels)) store(terminal)
    }
    const changes: CoreChange[] = []
    // a terminal the fresh snapshot no longer lists is gone
    for (const address of before.keys()) {
      if (known.has(address)) continue
      told.delete(address)
      reported.delete(address)
      changes.push(changed('closed', address))
    }
    lastSeq = typeof seq === 'number' && Number.isFinite(seq) ? seq : -1
    const waiting = early ?? []
    early = null
    for (const next of waiting) changes.push(...event(next.event, next.seq))
    return changes
  }

  return {
    seed,
    event,
    terminal: (address) => known.get(address),
    terminals: () => [...known.values()],
    get seeded() {
      return early === null
    },
    get seq() {
      return lastSeq
    },
  }
}
