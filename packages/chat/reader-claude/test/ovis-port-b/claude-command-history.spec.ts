// Derived from devswha/ovis@741a7f1d (MIT), server/claude-command-history.test.ts
// The cases about which rows end a background command, ported to reader-claude's decoder: an end is a
// task-notification notice event. The donor's reader of the transcript file (its chunks, slices, leases, rechecks and
// rewrites) has no counterpart here and is listed in NOT-PORTED.md.
import { expect, it } from 'vitest'
import { JournalWindow } from '@factory-floor/chat-model/journal-contract'
import { ClaudeJsonlDecoder } from '../../src/decoder.ts'
import { STREAM, decode } from '../helpers.ts'

const json = (entry: unknown): string => `${JSON.stringify(entry)}\n`
const notice = (id: string, status = 'completed'): string => json({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-10-01T12:00:00.000Z', content: `<task-notification><task-id>${id}</task-id><status>${status}</status><summary>Background command ${id} finished</summary></task-notification>` })
const filler = json({ type: 'progress', value: 'x'.repeat(1024) }).repeat(1024)
type Ends = { text: string; level?: string }[]
const endsOf = (events: { type: string; data: unknown }[]): Ends =>
  events.filter((e) => e.type === 'notice' && (e.data as { kind?: string }).kind === 'task-notification').map((e) => {
    const d = e.data as { text: string; level?: string }
    return { text: d.text, ...(d.level ? { level: d.level } : {}) }
  })
const ends = (text: string): Ends => endsOf(decode(Buffer.from(text)).events)
const timestamp = '2026-10-01T12:00:00.000Z'
/** A decoder fed piece by piece; each feed returns the durable events it added. */
function follow(stream = STREAM) {
  const d = new ClaudeJsonlDecoder(stream)
  const w = new JournalWindow()
  let seen = 0
  return (bytes: Uint8Array) => {
    for (const c of d.feed(bytes)) w.apply(c)
    const all = w.durable()
    const added = all.slice(seen)
    seen = all.length
    return added
  }
}
const mixed = notice('accepted')
  + json({ type: 'queue-operation', operation: 'remove', timestamp, content: JSON.parse(notice('removed')).content })
  + json({ type: 'user', timestamp, message: { content: [{ type: 'tool_result', content: JSON.parse(notice('quoted')).content }] } })
  + json({ type: 'user', timestamp, message: { content: [{ type: 'tool_result' }] }, toolUseResult: { task_type: 'shell', task_id: 'stopped' } })
  + json({ type: 'user', timestamp, message: { content: [{ type: 'tool_result', is_error: true }] }, toolUseResult: { task_type: 'shell', task_id: 'failed_stop' } })

it.fails('shares accepted notice and successful TaskStop semantics without accepting quoted output', () => {
  expect(ends(mixed).map((end) => end.level)).toEqual(['completed', 'cancelled'])
})

it('shares accepted notice and successful TaskStop semantics without accepting quoted output (the accepted notice only)', () => {
  expect(ends(mixed)).toEqual([{ text: 'Background command accepted finished', level: 'completed' }])
})

it.fails('takes no end from a row of another session', () => {
  const foreign = { ...JSON.parse(notice('foreign')), sessionId: 'other-session' }
  const own = { ...JSON.parse(notice('own')), sessionId: 'this-session' }
  const events = follow('claude:this-session')(Buffer.from(json(foreign) + json(own) + notice('unnamed')))
  expect(endsOf(events).map((end) => end.text)).toEqual(['Background command own finished', 'Background command unnamed finished'])
})

it('reads through oversized and malformed records, which prove nothing', () => {
  const { decoder, events } = decode(Buffer.from(`${'x'.repeat(2 * 1024 * 1024)}\nnot json\n${notice('accepted')}`))
  expect(decoder.stats().malformed).toBe(2)
  expect(endsOf(events).map((end) => end.text)).toEqual(['Background command accepted finished'])
})

it('answers a request at once while a record waits to be written whole, and reads it once it is', () => {
  const record = notice('finished')
  const feed = follow()
  expect(feed(Buffer.from(record.slice(0, -4)))).toEqual([])
  expect(endsOf(feed(Buffer.from(record.slice(-4)))).map((end) => end.text)).toEqual(['Background command finished finished'])
})

it('tells an end at once while the transcript grows, when its line begins exactly where a read chunk began', () => {
  const pad = json({ type: 'progress', value: '' })
  const first = json({ type: 'progress', value: 'x'.repeat(1024 * 1024 - Buffer.byteLength(pad)) })
  expect(Buffer.byteLength(first)).toBe(1024 * 1024)
  const feed = follow()
  const all = Buffer.from(first + notice('same') + filler)
  const events = [...feed(all.subarray(0, 1024 * 1024)), ...feed(all.subarray(1024 * 1024)), ...feed(Buffer.from(notice('next')))]
  expect(endsOf(events).map((end) => end.text)).toEqual(['Background command same finished', 'Background command next finished'])
})

it('tells the ends it read at once while the transcript only grows, before any check of it', () => {
  const feed = follow()
  const events = (bytes: string) => feed(Buffer.from(bytes))
  expect(endsOf(events(notice('same') + filler)).map((end) => end.text)).toEqual(['Background command same finished'])
  expect(endsOf(events(notice('next'))).map((end) => end.text)).toEqual(['Background command next finished'])
  // the same end delivered again is not a second end
  expect(endsOf(events(notice('same')))).toEqual([])
})
