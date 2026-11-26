// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/snapshot.ts
// Port (C4): one worker's state (WorkerState) instead of a Herdr v1 pane, plus toWorkerCard and markSeen. X1: the
// pure status helpers of snapshot.ts (onOtherMachine, isRecord, agyPlanReview, agentStatusOf, foregroundOf) are
// @factory-floor/hc-client's, the one home of the Ovis rips (orchestrator resolution 14). K2: so is the state itself:
// a WorkerState is hc-client's CoreTerminal, read from records by its terminalOf and shown by its terminalShown and
// terminalAgent. This file keeps the card mapping over them.
//
// One worker's state as hc's records and events tell it, and what the page shows of it.
import type { WorkerCard } from '@factory-floor/chat-model/api'
import type { HarnessId } from '@factory-floor/chat-model/reader'
import { agyPlanReview, type CoreTerminal, terminalAgent, terminalShown } from '@factory-floor/hc-client'
import { knownStatus, SEEN_LABEL, seenTurnOf } from './words.ts'

/**
 * hc-client's record readers under chat's names: `stateOf(record, firstTurn?)` is one terminal record as a WorkerState
 * (null when it is not this core's own), `foregroundOf` the process in front with all four fields, `statusOf` and
 * `labelsOf` a 7501 record and a label set as hc sends them.
 */
export { coreForegroundOf as foregroundOf, labelsOf, statusOf, terminalOf as stateOf } from '@factory-floor/hc-client'

type ShownStatus = WorkerCard['status']

/** What the status model keeps of one terminal: hc-client's core model's facts of it (CoreTerminal). */
export type WorkerState = CoreTerminal

/**
 * What a worker shows. Status comes only from OSC 7501: a program that never reported is unknown, whatever its title or
 * foreground say. A finished terminal is closed. A working → idle/done report shows working until its turn event. The
 * rule is hc-client's (terminalShown); chat shows the words it knows (words.ts), every other one as unknown.
 */
export function shownStatusOf(state: WorkerState): ShownStatus {
  if (!state.live) return 'closed'
  return knownStatus(terminalShown(state))
}

/** The harness a worker runs, read from hc's facts (hc-client's terminalAgent; the sticky `app` first). */
export function harnessOf(state: WorkerState): HarnessId | null {
  return terminalAgent(state)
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
