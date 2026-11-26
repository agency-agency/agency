// Derived from devswha/ovis@741a7f1d (MIT), src/lib/workBlocks.ts
// Only splitTurn (with isProse), restated because this package does not depend on chat-web, which holds the port;
// plus Ovis's parseCodexTranscript expressed as reader-codex's decoder projected by chat-model, and its record builders.
import type { ConversationPart, ConversationTurn } from '@factory-floor/chat-model/protocol'
import { JournalWindow } from '@factory-floor/chat-model/journal-contract'
import { projectEntries } from '@factory-floor/chat-model/project'
import { CodexRolloutDecoder } from '../../src/index.ts'

export const ts = '2026-09-22T01:00:00.000Z'
export const item = (payload: unknown, timestamp = ts) => ({ type: 'response_item', timestamp, payload })
export const event = (payload: unknown, timestamp = ts) => ({ type: 'event_msg', timestamp, payload })
export const message = (role: string, text: string, phase?: string) => item({
  type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }], ...(phase ? { phase } : {}),
})
/** A prompt as Codex writes it: the model's copy in the response lane and the display copy in the event lane. Ovis's
 * parser reads the first; reader-codex reads the second and treats the first as model input (C3), so the port writes
 * both wherever the donor's case means a typed prompt. */
export const prompt = (text: string, timestamp = ts) => [message('user', text), event({ type: 'user_message', message: text }, timestamp)]
/** A completed turn as Codex writes it, task_started to task_complete: reader-codex marks the last message the answer
 * when the turn ends, not from the message's own `phase` (GAPS.md item 1), and Ovis's synthetic records carry neither. */
export const turn = (...records: unknown[]) => [event({ type: 'task_started' }), ...records, event({ type: 'task_complete' })]
export const jsonl = (...records: unknown[]) => records.map((record) => JSON.stringify(record)).join('\n')

/** Ovis's parseCodexTranscript: the whole text decoded (a last unterminated line too) and projected. */
export function parseCodexTranscript(text: string | Uint8Array): ConversationTurn[] {
  const d = new CodexRolloutDecoder('codex:test')
  const w = new JournalWindow()
  for (const c of [...d.feed(typeof text === 'string' ? Buffer.from(text) : text), ...d.finish()]) w.apply(c)
  return projectEntries(w.entries).turns
}

export const tools = (turns: ConversationTurn[]) => turns.flatMap((turn) => turn.parts.flatMap((part) => (part.kind === 'tool' ? [part] : [])))

type TextPart = Extract<ConversationPart, { kind: 'text' }>
const isProse = (part: ConversationPart): part is TextPart => part.kind === 'text' && part.text.trim().length > 0
export function splitTurn(parts: ConversationPart[]): { work: ConversationPart[]; answer: TextPart[] } {
  return {
    work: parts.filter((p) => p.kind !== 'text' || (isProse(p) && p.phase === 'commentary')),
    answer: parts.filter((p): p is TextPart => isProse(p) && p.phase !== 'commentary'),
  }
}
