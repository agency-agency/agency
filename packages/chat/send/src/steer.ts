// Steer and the agent's own queue (plan P3 C14). A steer send goes out at once, with no `if: idle`, into a running turn.
// Claude does not take a typed prompt mid-step: it holds it in its own queue and writes that down. What the reader
// shows, in order (reader-claude fixtures synthetic/queued.jsonl and golden/queued-while-working.jsonl):
//   queue-operation enqueue <text>                    -> inbox/op enqueue {textKey}
//   queue-operation remove <text> absorbed_mid_turn   -> inbox/op remove   (ignored here: the prompt follows)
//   attachment queued_command <text>                  -> user/message placement 'queued' {textKey}
// or, when the turn ended first, a `user` record opening the next turn (user/message placement 'transcript').
// So a typed send walks accepted -> agent-queued (the enqueue) -> delivered (its prompt enters the conversation).
// popAll (inbox/op clear) empties the agent's queue back into its input box: what was agent-queued is accepted again
// (typed, not taken), and only its prompt can still deliver it.
//
// Rules (C6's three contracts still hold; nothing here sends):
//   - an outcome moves only on evidence tied to the send: the textKey of its own text, written after it was sent;
//   - duplicate texts settle in send order, and an item already in the agent's queue is the first a prompt proves,
//     so one enqueue plus one prompt settles one send, never two;
//   - no state here triggers a send, a retry or a re-press.
import type { SendState } from '@factory-floor/chat-model/api'
import type { JournalEvent } from '@factory-floor/chat-model/journal-contract'
import type { Evidence } from './queue.ts'

/** What the agent's transcript says about its own queue of typed prompts. */
export type AgentQueueEvidence =
  /** The agent took a typed prompt into its queue (Claude's queue-operation enqueue). `ts` in ms. */
  | { kind: 'agent-queued'; textKey: string; ts: number }
  /** The agent emptied its queue back into its input (Claude's queue-operation popAll): nothing there is taken. */
  | { kind: 'agent-queue-cleared'; ts: number }

/** The fields of a queue item the matching reads. */
export interface SentItem {
  clientId: string
  /** chat-model textKey of the text that was typed. */
  key: string
  state: SendState
  /** When terminal.send was called, on the queue's clock; unset while never sent. */
  sentAt?: number
  /** Order of terminal.send calls. */
  sendSeq?: number
}

/** A typed item the transcript has not proven yet: an enqueue can name it, a prompt can deliver it. */
export const TYPED_OPEN: ReadonlySet<SendState> = new Set(['sending', 'accepted', 'uncertain'])
/** Every state a user message can settle. */
export const AWAITING_PROMPT: ReadonlySet<SendState> = new Set([...TYPED_OPEN, 'agent-queued'])

/** The journal events that are send evidence, as the queue's Evidence. Everything else is undefined. */
export function evidenceOf(event: JournalEvent, opts: { echoesClientId?: boolean } = {}): Evidence | undefined {
  if (event.type === 'user/message') {
    const c = event.data.correlation
    if (!c.textKey) return undefined
    return {
      kind: 'user-message',
      textKey: c.textKey,
      ts: event.time,
      ...(opts.echoesClientId === true && c.rpcId ? { correlation: c.rpcId } : {}),
    }
  }
  if (event.type === 'inbox/op') {
    if (event.data.op === 'enqueue' && event.data.textKey) return { kind: 'agent-queued', textKey: event.data.textKey, ts: event.time }
    if (event.data.op === 'clear') return { kind: 'agent-queue-cleared', ts: event.time }
  }
  return undefined
}

const sentBefore = (i: SentItem, ts: number, skewMs: number): boolean => i.sentAt !== undefined && i.sentAt - skewMs <= ts

function oldestSent<T extends SentItem>(items: readonly T[], pick: (i: T) => boolean): T | undefined {
  let best: T | undefined
  for (const i of items) if (pick(i) && (!best || (i.sendSeq ?? 0) < (best.sendSeq ?? 0))) best = i
  return best
}

/** The send an agent-queue enqueue names: the oldest typed, unproven item with that textKey, sent before it. */
export function enqueuedBy<T extends SentItem>(items: readonly T[], ev: { textKey: string; ts: number }, skewMs: number): T | undefined {
  return oldestSent(items, (i) => TYPED_OPEN.has(i.state) && i.key === ev.textKey && sentBefore(i, ev.ts, skewMs))
}

/**
 * The send a transcript user message proves. With a correlation (a harness that echoes the client id), the awaiting
 * item of that clientId. Else, by textKey and sent before the message: the oldest item in the agent's queue first, then
 * the oldest typed one.
 */
export function deliveredBy<T extends SentItem>(
  items: readonly T[],
  ev: { textKey: string; ts: number; correlation?: string },
  skewMs: number,
): T | undefined {
  if (ev.correlation !== undefined) {
    return oldestSent(items, (i) => AWAITING_PROMPT.has(i.state) && i.clientId === ev.correlation && sentBefore(i, ev.ts, skewMs))
  }
  const fits = (i: T) => i.key === ev.textKey && sentBefore(i, ev.ts, skewMs)
  return oldestSent(items, (i) => i.state === 'agent-queued' && fits(i)) ?? oldestSent(items, (i) => TYPED_OPEN.has(i.state) && fits(i))
}

/** What a cleared agent queue puts back to `accepted`: every item in the agent's queue sent before the clear. */
export function clearedBy<T extends SentItem>(items: readonly T[], ev: { ts: number }, skewMs: number): T[] {
  return items.filter((i) => i.state === 'agent-queued' && sentBefore(i, ev.ts, skewMs))
}

/** The reason an item carries after its agent queue was emptied back into the agent's input. */
export const AGENT_QUEUE_CLEARED = 'agent-queue-cleared'
