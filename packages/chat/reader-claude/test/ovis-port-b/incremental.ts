// Derived from devswha/ovis@741a7f1d (MIT), server/claude-incremental.test.ts
// The donor's appendRecords helper and record builders, over reader-claude's decoder and chat-model's Projector: after
// every record (fed in two halves, so a torn line is seen first), the incremental projection must equal a cold decode
// of everything written so far.
import { expect } from 'vitest'
import { JournalWindow } from '@factory-floor/chat-model/journal-contract'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'
import { projectEntries } from '@factory-floor/chat-model/project'
import { Projector } from '@factory-floor/chat-model/projector'
import { ClaudeJsonlDecoder } from '../../src/decoder.ts'
import { STREAM } from '../helpers.ts'

export const jsonl = (...records: unknown[]) => records.map((record) => JSON.stringify(record)).join('\n')
export const stamp = (ms: number) => new Date(Date.UTC(2026, 9, 1) + ms).toISOString()
export const user = (content: unknown, parentUuid?: string) => ({ type: 'user', parentUuid, message: { role: 'user', content } })
export const assistant = (content: unknown[], stop_reason?: string | null, timestamp = stamp(0)) => ({ type: 'assistant', timestamp, message: { role: 'assistant', content, stop_reason } })
export const call = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input })
export const result = (tool_use_id: string, content: unknown, is_error = false) => ({ type: 'tool_result', tool_use_id, content, is_error })
export const info = (content: string, ms: number) => ({ type: 'system', subtype: 'informational', content, timestamp: stamp(ms) })
export const local = (content: string, ms: number) => ({ type: 'system', subtype: 'local_command', content: `<local-command-stderr>${content}</local-command-stderr>`, timestamp: stamp(ms) })
export const notification = (id: string, use: string, result: string, status = 'completed', summary = 'Agent "Reviewer" finished') => `<task-notification><task-id>${id}</task-id><tool-use-id>${use}</tool-use-id><status>${status}</status><summary>${summary}</summary><result>${result}</result></task-notification>`
export const enqueue = (content: string) => ({ type: 'queue-operation', operation: 'enqueue', content })
export const notifiedAttachment = (prompt: string) => ({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt } })
export const peerOrigin = { kind: 'peer', from: 'session-one', msg_id: 'message-one', name: 'Reviewer', body: 'Review ready' }
export const peerAttachment = { type: 'attachment', attachment: { type: 'queued_command', origin: peerOrigin } }
export const peerEcho = { ...user('Review ready'), isMeta: true, origin: peerOrigin }
export const tools = (turns: ConversationTurn[]) => turns.flatMap((turn) => turn.parts.flatMap((part) => (part.kind === 'tool' ? [part] : [])))
export const notices = (turns: ConversationTurn[]) => turns.flatMap((turn) => turn.parts.flatMap((part) => (part.kind === 'notice' ? [part] : [])))

/** A cold read of `bytes`: one feed, no finish (the file may still grow), projected. */
export function cold(bytes: Uint8Array): ConversationTurn[] {
  const d = new ClaudeJsonlDecoder(STREAM)
  const w = new JournalWindow()
  for (const c of d.feed(bytes)) w.apply(c)
  return projectEntries(w.entries).turns
}

/** One decoder and one Projector fed record by record, each record in two halves; checked against a cold read each time. */
export class Follower {
  readonly decoder = new ClaudeJsonlDecoder(STREAM)
  readonly projector = new Projector({ historyBase: 'h' })
  readonly written: Buffer[] = []
  write(record: unknown): void {
    this.writeBytes(Buffer.from(`${JSON.stringify(record)}\n`))
  }
  writeBytes(line: Buffer): void {
    const before = this.projector.turns()
    const half = Math.max(1, Math.floor(line.length / 2))
    const torn = this.projector.applyAll(this.decoder.feed(line.subarray(0, half)))
    // a record not yet written whole changes nothing
    expect(torn).toEqual([])
    expect(this.projector.turns()).toEqual(before)
    this.projector.applyAll(this.decoder.feed(line.subarray(half)))
    this.written.push(line)
    expect(this.projector.turns()).toEqual(cold(Buffer.concat(this.written)))
  }
  turns(): ConversationTurn[] {
    return this.projector.turns()
  }
  /** The row Claude Code writes after each completed turn. Only the next record settles an open reply, so until it
   * comes the reply that ended the turn is still commentary in a live read (GAPS.md item 1). */
  settle(): ConversationTurn[] {
    this.write(TURN_DURATION)
    return this.turns()
  }
}

export const TURN_DURATION = { type: 'system', subtype: 'turn_duration', durationMs: 1000 }

export function appendRecords(records: unknown[]): ConversationTurn[] {
  const f = new Follower()
  for (const record of records) f.write(record)
  return f.turns()
}
