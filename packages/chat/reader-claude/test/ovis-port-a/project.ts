// Derived from devswha/ovis@741a7f1d (MIT), src/lib/workBlocks.ts
// Only splitTurn (with isProse), restated because this package does not depend on chat-web, which holds the port;
// plus two helpers that decode Claude JSONL with the reader and project it with chat-model, as ChatService does.
import type { ConversationPart, ConversationTurn } from '@factory-floor/chat-model/protocol'
import { projectEntries } from '@factory-floor/chat-model/project'
import { decode, jsonl } from '../helpers.ts'

export function turnsOf(...rows: unknown[]): ConversationTurn[] {
  return projectEntries(decode(jsonl(...rows)).window.entries).turns
}

export function turnsOfBytes(bytes: Uint8Array): ConversationTurn[] {
  return projectEntries(decode(bytes).window.entries).turns
}

type TextPart = Extract<ConversationPart, { kind: 'text' }>
const isProse = (part: ConversationPart): part is TextPart => part.kind === 'text' && part.text.trim().length > 0
export function splitTurn(parts: ConversationPart[]): { work: ConversationPart[]; answer: TextPart[] } {
  return {
    work: parts.filter((p) => p.kind !== 'text' || (isProse(p) && p.phase === 'commentary')),
    answer: parts.filter((p): p is TextPart => isProse(p) && p.phase !== 'commentary'),
  }
}
