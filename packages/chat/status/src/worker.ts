// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/snapshot.ts
// Port (C4): onOtherMachine, isRecord, agyPlanReview, agentStatusOf, shownStatusOf, reportedFacts and foregroundOf as
// functions of one worker's state (WorkerState) instead of a Herdr v1 pane; adds toWorkerCard and markSeen.
//
// One worker's state as hc's records and events tell it, and what the page shows of it.
import type { WorkerCard } from '@factory-floor/chat-model/api'
import type { HcForeground, HcStatus } from '@factory-floor/chat-model/hc-port'
import type { HarnessId } from '@factory-floor/chat-model/reader'
import { SEEN_LABEL, knownStatus, seenTurnOf, shownStatusOfWord } from './attention.ts'
import { agentOf } from './identity.ts'

type ShownStatus = WorkerCard['status']

/** What the status model keeps of one terminal: only what the card and the status rules read. */
export interface WorkerState {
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
  reported: boolean
  turn: number
  /** the turn the terminal had when this process first saw it (the done rule without a `herdr.seen` label) */
  firstTurn: number
  foreground: HcForeground | null
  /** false once hc says `finished` */
  live: boolean
  /** why it ended (exited, killed, server_stop, ...), or why its program was lost */
  reason: string | null
  exitCode: number | null
  /**
   * A working → idle/done report waiting for the `turn` event that follows it: a turn decides done, not the status
   * before it (Ovis core-model rule; hc sends the status first, then the turn).
   */
  held: boolean
}

/** A terminal on another machine the core reaches is `machine/t7`; chat shows this core's own only. */
export function onOtherMachine(address: string): boolean {
  return address.includes('/')
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * agy reports `blocked` permission "Approve plan" when a turn ends on an artifact for review, while its input box takes
 * the reply as at any rest: that is a finished turn, not a dialog.
 */
export function agyPlanReview(status: HcStatus | null | undefined): boolean {
  return status?.app === 'antigravity' && status.state === 'blocked' && status.kind === 'permission' && status.msg === 'Approve plan'
}

/** A program's 7501 report in chat's words: error and unknown words are unknown, never done. */
export function agentStatusOf(status: HcStatus | null | undefined) {
  return agyPlanReview(status) ? 'done' : knownStatus(status?.state)
}

/** A 7501 record as hc sends it in a terminal record or a `status` event; null when it is none. */
export function statusOf(value: unknown): HcStatus | null {
  if (!isRecord(value) || typeof value['state'] !== 'string') return null
  const out: HcStatus = { state: value['state'] }
  for (const key of ['kind', 'msg', 'app', 'title'] as const) {
    const v = value[key]
    if (typeof v === 'string') out[key] = v
  }
  if (typeof value['progress'] === 'number') out.progress = value['progress']
  return out
}

/** hc's record of the process in front of a terminal; null for none or another shape. */
export function foregroundOf(value: unknown): HcForeground | null {
  if (!isRecord(value) || typeof value['pid'] !== 'number' || typeof value['name'] !== 'string') return null
  const argv = value['argv']
  const cwd = value['cwd']
  return {
    pid: value['pid'],
    name: value['name'],
    argv: Array.isArray(argv) && argv.every((word) => typeof word === 'string') ? argv : [value['name']],
    cwd: typeof cwd === 'string' ? cwd : '',
  }
}

/** A terminal's labels as hc sends them, string values only. */
export function labelsOf(labels: unknown): Record<string, string> {
  if (!isRecord(labels)) return {}
  return Object.fromEntries(Object.entries(labels).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/**
 * One terminal record (`terminal.list`, a snapshot, a `created` or `restarted` event) as a WorkerState; null when it is
 * not a record of this core's own. `firstTurn` is the turn this process first saw it at, when it saw it before.
 */
export function stateOf(record: unknown, firstTurn?: number): WorkerState | null {
  if (!isRecord(record) || typeof record['address'] !== 'string' || onOtherMachine(record['address'])) return null
  const turn = typeof record['turn'] === 'number' ? record['turn'] : 0
  const argv = record['argv']
  return {
    address: record['address'],
    name: typeof record['name'] === 'string' && record['name'] !== '' ? record['name'] : null,
    cwd: typeof record['cwd'] === 'string' ? record['cwd'] : '',
    argv: Array.isArray(argv) && argv.every((word) => typeof word === 'string') ? argv : [],
    pid: typeof record['pid'] === 'number' ? record['pid'] : null,
    title: typeof record['title'] === 'string' && record['title'] !== '' ? record['title'] : null,
    labels: labelsOf(record['labels']),
    status: statusOf(record['status']),
    app: statusOf(record['status'])?.app ?? null,
    reported: record['reported'] === true,
    turn,
    // a remembered first turn past this record's turn is another terminal's (a core that started afresh)
    firstTurn: firstTurn !== undefined && firstTurn <= turn ? firstTurn : turn,
    foreground: foregroundOf(record['foreground']),
    live: record['state'] !== 'finished',
    reason: typeof record['reason'] === 'string' ? record['reason'] : null,
    exitCode: typeof record['exit_code'] === 'number' ? record['exit_code'] : null,
    held: false,
  }
}

/**
 * What a worker shows. Status comes only from OSC 7501: a program that never reported is unknown, whatever its title or
 * foreground say. A finished terminal is closed. A working → idle/done report shows working until its turn event.
 */
export function shownStatusOf(state: WorkerState): ShownStatus {
  if (!state.live) return 'closed'
  if (state.held) return 'working'
  return shownStatusOfWord(agentStatusOf(state.status), state.turn, state.labels, state.firstTurn)
}

/** The harness a worker runs, read from hc's facts (identity.ts agentOf). */
export function harnessOf(state: WorkerState): HarnessId | null {
  const front = state.foreground
  return agentOf({
    reported: state.status?.app ?? state.app,
    foreground: front?.argv.length ? front.argv : front?.name ? [front.name] : null,
    foregroundPid: front?.pid ?? null,
    launcher: state.argv.length ? { argv: state.argv, pid: state.pid } : null,
  })
}

const BLOCKED_KINDS = new Set(['permission', 'question', 'auth'])

/** What the service adds to a card from its own records: the bound transcript and the launch record's harness. */
export interface CardExtra {
  harness?: HarnessId
  bound?: boolean
  source?: string
}

/**
 * The page's card of a worker. The kind and message show only while blocked; progress only while working or blocked,
 * and only as a whole percent (Ovis `reportedFacts`). `unseen` is true while the card shows done: a finished turn
 * nobody has looked at.
 */
export function toWorkerCard(state: WorkerState, extra: CardExtra = {}): WorkerCard {
  const shown = shownStatusOf(state)
  const status = agyPlanReview(state.status) ? null : state.status
  const harness = extra.harness ?? harnessOf(state) ?? undefined
  const title = state.title ?? (status?.title || undefined)
  const kind = status?.kind
  const msg = status?.msg
  const progress = status?.progress
  return {
    worker: state.name ?? state.address,
    id: state.address,
    ...(harness !== undefined ? { harness } : {}),
    ...(title !== undefined ? { title } : {}),
    cwd: state.foreground?.cwd || state.cwd,
    status: shown,
    ...(shown === 'blocked' && typeof kind === 'string' && BLOCKED_KINDS.has(kind)
      ? { blockedKind: kind as NonNullable<WorkerCard['blockedKind']> }
      : {}),
    ...(shown === 'blocked' && typeof msg === 'string' && msg.trim() !== '' ? { msg } : {}),
    ...((shown === 'working' || shown === 'blocked') && typeof progress === 'number' && Number.isInteger(progress) && progress >= 0 && progress <= 100
      ? { progress }
      : {}),
    turn: state.turn,
    seenTurn: seenTurnOf(state.labels),
    unseen: shown === 'done',
    bound: extra.bound ?? false,
    ...(extra.source !== undefined ? { source: extra.source } : {}),
  }
}

/** The one hc call that marks a worker read on every Herdr client; the caller applies it (`hc.call(w.method, w.params)`). */
export interface SeenWrite {
  method: 'terminal.label'
  params: { terminal: string; labels: Record<string, string> }
}

/**
 * Mark a worker read: `herdr.seen` becomes its turn. It only raises the label (a newer read from any client stands),
 * and writes nothing for a finished terminal. `looked` caps the turn when the caller knows which one the person saw.
 */
export function markSeen(state: WorkerState, looked?: number): SeenWrite | null {
  if (!state.live) return null
  const turn = Math.min(state.turn, looked ?? Infinity)
  const seen = seenTurnOf(state.labels)
  if (seen !== null && seen >= turn) return null
  return { method: 'terminal.label', params: { terminal: state.address, labels: { [SEEN_LABEL]: String(turn) } } }
}
