// The page's steer, queue and cancel controls (plan P3 C14), pure so the specs drive them without a DOM;
// client/main.ts draws them.
//  - Composer: Send (mode auto: waits for the running turn to end, then sends with `if: idle`; it reads Queue while the
//    worker works) and Steer (mode steer: sends now, the agent takes it into the running turn). Ctrl+Enter sends,
//    Ctrl+Shift+Enter steers.
//  - Pending list: Cancel takes back an item that was never typed (queued or held). Send again presses a held item once
//    more with the same clientId, which is the only way a held item moves (C6: nothing is sent on its own).
//  - Interrupt asks first. Confirm calls terminal.interrupt (POST interrupt); the line reads Stopped only once the
//    reader reports the stop mark, the user-role turn whose lone part is the `Stopped` notice (chat-model project.ts).
// No control retries anything: a POST that may have reached the server is reported as such and left alone.
import type { PendingSend, ShownStatus, WorkerCard } from '@factory-floor/chat-model/api'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'

export type SendMode = 'auto' | 'steer'

// ---- composer --------------------------------------------------------------------------------------------------------

export interface ButtonView {
  disabled: boolean
  title: string
}

export interface ComposerButtons {
  send: ButtonView & { label: 'Send' | 'Queue' }
  steer: ButtonView
  interrupt: ButtonView
}

/** The composer's three buttons for a worker. `posting`: a send POST of this page is in flight. */
export function composerButtons(worker: WorkerCard, page: { gone: boolean; posting: boolean }): ComposerButtons {
  const ended = page.gone || worker.status === 'closed'
  const working = worker.status === 'working'
  const blocked = worker.status === 'blocked'
  const sendTitle = ended
    ? 'The worker has ended.'
    : working
      ? 'Waits for the running turn to end, then sends.'
      : blocked
        ? 'Held while the worker waits on a question or a permission; press Send again on it later.'
        : 'Sends when the worker is idle.'
  const steerTitle = ended
    ? 'The worker has ended.'
    : blocked
      ? 'The worker waits on a question or a permission: answer that first.'
      : working
        ? 'Sends now: the agent takes it into the running turn.'
        : 'Sends now, without waiting for idle.'
  return {
    send: { label: working ? 'Queue' : 'Send', disabled: ended || page.posting, title: sendTitle },
    steer: { disabled: ended || blocked || page.posting, title: steerTitle },
    interrupt: { disabled: ended, title: ended ? 'The worker has ended.' : 'Stops the running turn (asks first).' },
  }
}

/** Which send a key press in the box asks for: Ctrl/Cmd+Enter sends, with Shift it steers; anything else is typing. */
export function keySend(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): SendMode | null {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return null
  return e.shiftKey ? 'steer' : 'auto'
}

/** The body of POST send for a fresh press (auto sends no mode, as before C14) or a re-press of a held item. */
export function sendBody(text: string, clientId: string, mode: SendMode | undefined): { text: string; clientId: string; mode?: 'steer' } {
  return mode === 'steer' ? { text, clientId, mode: 'steer' } : { text, clientId }
}

// ---- the pending list --------------------------------------------------------------------------------------------------

export type PendingAction = 'resend' | 'cancel'

export const ACTION_LABELS: Readonly<Record<PendingAction, string>> = { resend: 'Send again', cancel: 'Cancel' }

/**
 * What the person can do with one item the server lists: Cancel what was never typed, and press a held item again.
 * A typed item (sending, accepted, agent-queued, uncertain) has no control: nothing takes back what the terminal took.
 */
export function pendingActions(p: PendingSend): PendingAction[] {
  if (p.state === 'held') return ['resend', 'cancel']
  if (p.state === 'queued') return ['cancel']
  return []
}

/** The note after POST cancel answered (or failed). */
export function cancelNote(answer: { status: number; error?: string } | 'dropped'): string {
  if (answer === 'dropped') return 'Cancel: the connection dropped; the list shows whether it was taken back.'
  if (answer.status === 200) return 'Cancelled before it was sent.'
  if (answer.status === 409) return 'Too late to cancel: the terminal already took it.'
  if (answer.status === 503) return 'Cancel is not available for this worker.'
  return `Cancel failed (${answer.error ?? `HTTP ${answer.status}`}).`
}

// ---- interrupt -------------------------------------------------------------------------------------------------------

/** How long the confirmation stays open without an answer. */
export const CONFIRM_MS = 8_000
/** How many of the newest turns are looked at for a stop mark (older pages loaded later are never a new stop). */
export const STOP_TAIL = 4

/** What the conversation showed when the person confirmed: its stop marks, and the newest turn's time. */
export interface StopBaseline {
  marks: readonly string[]
  after: string | null
}

export type InterruptState =
  | { phase: 'idle' }
  | { phase: 'confirming'; since: number }
  /** POST interrupt in flight. */
  | { phase: 'sending'; base: StopBaseline }
  | { phase: 'sent'; base: StopBaseline }
  | { phase: 'stopped' }
  /**
   * The interrupt went out, but the worker settled on a new answer with no stop mark: there was no running turn left to
   * stop (a turn that ended as the person confirmed, or a model that put the command in the background while OSC 7501
   * still said working). A stop mark that shows later still makes it Stopped.
   */
  | { phase: 'ended'; base: StopBaseline }
  | { phase: 'failed'; reason: string; maybeSent: boolean; base: StopBaseline }

export const IDLE_INTERRUPT: InterruptState = { phase: 'idle' }

function isStopTurn(t: ConversationTurn): boolean {
  return t.role === 'user' && t.parts.length === 1 && t.parts[0]?.kind === 'notice' && t.parts[0].source === 'stopped'
}

/** The identities of the stop marks among the newest `tail` turns: the turn's time plus its count among equal times. */
export function stopMarks(turns: readonly ConversationTurn[], tail = STOP_TAIL): string[] {
  const marks: string[] = []
  const seen = new Map<string, number>()
  for (const t of turns.slice(-tail)) {
    if (!isStopTurn(t)) continue
    const ts = t.ts ?? '?'
    const n = seen.get(ts) ?? 0
    seen.set(ts, n + 1)
    marks.push(`${ts}#${n}`)
  }
  return marks
}

/** The newest time the conversation shows (the last turn's end, else its start); null when it has none. */
function newestTime(turns: readonly ConversationTurn[]): string | null {
  const last = turns.at(-1)
  return last ? (last.end_ts ?? last.ts ?? null) : null
}

export function stopBaseline(turns: readonly ConversationTurn[]): StopBaseline {
  return { marks: stopMarks(turns), after: newestTime(turns) }
}

/** A stop mark the baseline did not have, no older than what was shown then (a Load earlier page is never one). */
function newStop(turns: readonly ConversationTurn[], base: StopBaseline): boolean {
  const tail = turns.slice(-STOP_TAIL)
  const marks = stopMarks(tail, STOP_TAIL)
  let k = 0
  for (const t of tail) {
    if (!isStopTurn(t)) continue
    const mark = marks[k++]!
    if (base.marks.includes(mark)) continue
    if (base.after === null || t.ts === null || t.ts >= base.after) return true
  }
  return false
}

/** Interrupt pressed: ask first. A press while the request is in flight or already asking changes nothing. */
export function pressInterrupt(s: InterruptState, now: number): InterruptState {
  return s.phase === 'confirming' || s.phase === 'sending' ? s : { phase: 'confirming', since: now }
}

/** The person confirmed: the page POSTs interrupt now and remembers which stop marks were already there. */
export function confirmInterrupt(s: InterruptState, turns: readonly ConversationTurn[]): InterruptState {
  return s.phase === 'confirming' ? { phase: 'sending', base: stopBaseline(turns) } : s
}

/** Keep going, or no answer within CONFIRM_MS: nothing is sent. */
export function dismissInterrupt(s: InterruptState): InterruptState {
  return s.phase === 'confirming' ? IDLE_INTERRUPT : s
}

export function expireInterrupt(s: InterruptState, now: number): InterruptState {
  return s.phase === 'confirming' && now - s.since >= CONFIRM_MS ? IDLE_INTERRUPT : s
}

/** How POST interrupt answered: a 5xx or a dropped connection may still have reached hc, a 4xx/503 did not. */
export function interruptOutcome(answer: { status: number; error?: string } | 'dropped'): { ok: true } | { ok: false; reason: string; maybeSent: boolean } {
  if (answer === 'dropped') return { ok: false, reason: 'the connection dropped', maybeSent: true }
  if (answer.status === 200) return { ok: true }
  const reason = answer.error ?? `HTTP ${answer.status}`
  return { ok: false, reason, maybeSent: answer.status >= 500 && answer.status !== 503 }
}

/** The POST answered. A stop mark that arrived first wins: the line stays Stopped. */
export function interruptAnswered(s: InterruptState, outcome: ReturnType<typeof interruptOutcome>): InterruptState {
  if (s.phase !== 'sending') return s
  return outcome.ok ? { phase: 'sent', base: s.base } : { phase: 'failed', reason: outcome.reason, maybeSent: outcome.maybeSent, base: s.base }
}

/**
 * The conversation or the status changed. Stopped once a stop mark shows that was not there when the person
 * confirmed. Also Stopped when the request went through, the worker no longer works, and the newest turn is a stop mark
 * (the projector shows two stops in a row as one).
 */
export function observeInterrupt(s: InterruptState, turns: readonly ConversationTurn[], status: ShownStatus): InterruptState {
  if (s.phase !== 'sending' && s.phase !== 'sent' && s.phase !== 'failed' && s.phase !== 'ended') return s
  if (s.phase === 'failed' && !s.maybeSent) return s
  if (newStop(turns, s.base)) return { phase: 'stopped' }
  const last = turns.at(-1)
  const settled = status !== 'working' && status !== 'blocked'
  if (s.phase === 'sent' && settled && last !== undefined && isStopTurn(last)) return { phase: 'stopped' }
  if (s.phase === 'sent' && settled && answeredSince(turns, s.base)) return { phase: 'ended', base: s.base }
  return s
}

/** An assistant turn that started after everything shown when the person confirmed (the turn then running is not one). */
function answeredSince(turns: readonly ConversationTurn[], base: StopBaseline): boolean {
  if (base.after === null) return false
  return turns.slice(-STOP_TAIL).some((t) => t.role === 'assistant' && typeof t.ts === 'string' && t.ts > base.after!)
}

/** A new send clears the interrupt line: a finished one, and a wait for a stop mark the person has moved on from. */
export function afterSend(s: InterruptState): InterruptState {
  return s.phase === 'stopped' || s.phase === 'failed' || s.phase === 'sent' || s.phase === 'ended' ? IDLE_INTERRUPT : s
}

/** The words beside the Interrupt button. */
export function interruptLine(s: InterruptState): string {
  switch (s.phase) {
    case 'idle': return ''
    case 'confirming': return 'Stop the running turn?'
    case 'sending': return 'Interrupting…'
    case 'sent': return 'Interrupt sent; waiting for the stop mark in the transcript.'
    case 'stopped': return 'Stopped.'
    case 'ended': return 'The turn ended with no stop mark: nothing was running to stop.'
    case 'failed': return s.maybeSent ? `Interrupt: ${s.reason}; it may have reached the worker.` : `Interrupt failed (${s.reason}).`
  }
}
