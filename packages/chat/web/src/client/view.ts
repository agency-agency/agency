// Plain words the page shows: the header line, a pending send's state, an alert. Pure, so the specs read them.
import type { Alert, PendingSend, SendState } from '@factory-floor/chat-model/api'
import type { ViewState } from './reducer.ts'

/** `worker · harness · status (kind) · turn 7, seen 6 · source`, then the status message when there is one. */
export function headerLine(state: ViewState): string {
  const w = state.worker
  const status = w.status + (w.status === 'blocked' && w.blockedKind ? ` (${w.blockedKind})` : '')
  const seen = w.seenTurn === null ? 'never seen' : `seen ${w.seenTurn}`
  const bits = [w.worker, w.harness ?? 'unknown harness', status, `turn ${w.turn}, ${seen}${w.unseen ? ' (unseen)' : ''}`]
  bits.push(w.bound ? (w.source ?? state.conversation.source) : 'no transcript bound')
  if (typeof w.progress === 'number') bits.push(`${w.progress}%`)
  if (state.gone) bits.push('gone')
  return bits.join(' · ') + (w.msg ? ` — ${w.msg}` : '')
}

const STATE_WORDS: Record<SendState, string> = {
  queued: 'queued',
  held: 'held: waits until the worker can take it',
  sending: 'sending',
  accepted: 'accepted by the terminal',
  'agent-queued': 'queued in the agent: it takes it at its next step',
  delivered: 'delivered',
  refused: 'refused',
  uncertain: 'uncertain: may have been sent, not retried',
}

/** A steer send (C14) reads `steer · <state>`; every other send reads as its state. */
export function pendingLabel(p: PendingSend): string {
  return (p.mode === 'steer' ? 'steer · ' : '') + STATE_WORDS[p.state] + (p.reason ? ` (${p.reason})` : '')
}

/** A send in one of these states can still change; the others are final. */
export function isOpenSend(state: SendState): boolean {
  return state === 'queued' || state === 'held' || state === 'sending' || state === 'accepted' || state === 'agent-queued'
}

export function alertLine(a: Alert): string {
  return a.kind === 'done' ? `${a.worker} finished its turn` : `${a.worker} is blocked${a.blockedKind ? ` (${a.blockedKind})` : ''}`
}

/** The conversation's own explanation when there are no turns to show. */
export function emptyLine(state: ViewState): string | null {
  if (state.turns.length > 0) return null
  if (!state.worker.bound) return 'No transcript is bound to this worker yet. Sending still works.'
  switch (state.conversation.unavailable) {
    case 'not_found': return 'The agent has not recorded a conversation yet.'
    case 'no_reader': return 'No reader knows this program.'
    case 'unreadable': return 'The transcript is gone or could not be read.'
    default: return 'No turns yet.'
  }
}

/** A tool's input as the page shows it: pretty JSON when it parses, else the text as recorded. */
export function prettyInput(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input)
    return typeof parsed === 'object' && parsed !== null ? JSON.stringify(parsed, null, 2) : input
  } catch {
    return input
  }
}

/** At most `max` characters, with a plain note of what was left out. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… (${text.length - max} more characters not shown)`
}
