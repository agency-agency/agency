// Derived from devswha/ovis@741a7f1d (MIT), server/transcript-records.ts
// Port: the Claude branch of isContextClear, and claudePeerNotice and claudePeerId, returning plain values instead of
// card parts. hcNotes and withHcNotes belong to chat-model (C1); the omo, pi and handback readers were left out.

type Row = Record<string, unknown>
const record = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}

const CLEAR_ENVELOPE = /^\s*<command-name>\s*\/clear\s*<\/command-name>(?:\s*<command-message>clear<\/command-message>)?(?:\s*<command-args>\s*<\/command-args>)?\s*$/

/**
 * The `/clear` envelope Claude Code records when the person clears the context: what follows is a fresh history.
 * Only a whole local-command envelope counts; quoting /clear in prose is not a reset.
 */
export function isContextClear(value: unknown): boolean {
  const entry = record(value)
  const message = record(entry.message)
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary || message.role !== 'user' || typeof message.content !== 'string') return false
  return CLEAR_ENVELOPE.test(message.content)
}

export interface PeerNotice { text: string; source: string }

/**
 * Another Claude session's message (Claude Code cross-session messaging). Claude records it as a meta `user` row
 * when it arrives between turns, and as a queued_command attachment when it arrives mid-turn; both carry
 * `origin: { kind: "peer", name, body }`.
 */
export function claudePeerNotice(value: unknown): PeerNotice | null {
  const entry = record(value)
  const queued = entry.type === 'attachment' ? record(entry.attachment) : null
  if (queued !== null && queued.type !== 'queued_command') return null
  if (queued === null && !(entry.type === 'user' && entry.isMeta === true)) return null
  const origin = record(queued !== null ? queued.origin : entry.origin)
  if (origin.kind !== 'peer') return null
  const envelope = queued !== null ? queued.prompt : record(entry.message).content
  const parsed = typeof envelope === 'string' ? /<cross-session-message\b([^>]*)>\n?([\s\S]*?)\n?<\/cross-session-message>/.exec(envelope) : null
  const body = typeof origin.body === 'string' ? origin.body : parsed?.[2] ?? ''
  const name = typeof origin.name === 'string' && origin.name.trim() ? origin.name.trim() : /\bfrom-name="([^"]+)"/.exec(parsed?.[1] ?? '')?.[1] ?? ''
  return body.trim() ? { text: body, source: `peer:${name}` } : null
}

/**
 * One delivery of another session's message, as Claude identifies it: the sender and its message id. Claude can
 * record the same delivery twice (queued mid-turn, then echoed as a meta row); the second is the same notice.
 */
export function claudePeerId(value: unknown): string | null {
  const entry = record(value)
  const queued = entry.type === 'attachment' ? record(entry.attachment) : null
  const origin = record(queued !== null ? queued.origin : entry.origin)
  return origin.kind === 'peer' && typeof origin.from === 'string' && typeof origin.msg_id === 'string' && origin.from && origin.msg_id
    ? `${origin.from}|${origin.msg_id}` : null
}
