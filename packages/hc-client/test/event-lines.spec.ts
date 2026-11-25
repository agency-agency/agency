// Derived from herdrdev/herdr-app@3e6d564 (Apache-2.0), src/hc.rs
// Changed: the Rust tests the_event_stream_keeps_the_terminals_as_the_core_has_them, a_seen_write_stays_known_under_a_later_lower_one and document_and_missed_events_survive_arbitrary_frame_boundaries in vitest, plus the spike's removed-before-created case.
import { describe, expect, it } from 'vitest'
import { EventLines } from '../src/event-lines.ts'

const enc = (text: string) => new TextEncoder().encode(text)
const event = (seq: number, kind: string, t: string, data: unknown) => `${JSON.stringify({ method: 'event', params: { seq, type: kind, terminal: t, data } })}\n`
const rec = (a: string) => ({ address: a, state: 'live', title: '', labels: {}, status: null })
const addresses = (l: EventLines) => l.live().map((t) => t['address'])

describe('EventLines', () => {
  it('the event stream keeps the terminals as the core has them', () => {
    const lines = new EventLines({ seq: 5, terminals: [rec('t1')] })
    expect(addresses(lines)).toEqual(['t1'])
    expect(lines.push(enc(event(5, 'title', 't1', { title: 'old' }))).terminals).toBe(false)
    const got = lines.push(enc(`${event(6, 'created', 't2', rec('t2'))}${event(7, 'title', 't1', { title: 'hi' })}`))
    expect(got).toEqual({ terminals: true, docs: false })
    expect(addresses(lines)).toEqual(['t1', 't2'])
    expect(lines.live()[0]!['title']).toBe('hi')
    lines.push(enc(event(8, 'status', 't2', { status: { state: 'working' }, records: {}, reported: true })))
    lines.push(enc(event(9, 'foreground', 't2', { pid: 7, name: 'vim', argv: ['vim'], cwd: '/src' })))
    expect((lines.live()[1]!['status'] as { state: string }).state).toBe('working')
    expect((lines.live()[1]!['foreground'] as { cwd: string }).cwd).toBe('/src')
    lines.push(enc(event(10, 'finished', 't1', { reason: 'exited', exit_code: 0, signal: null, finished_ms: 1 })))
    expect(addresses(lines)).toEqual(['t2'])
    expect(lines.get('t1')).toMatchObject({ state: 'finished', reason: 'exited', exit_code: 0 })
    lines.push(enc(event(11, 'removed', 't2', {})))
    expect(addresses(lines)).toEqual([])
    const missed = lines.push(enc(`${JSON.stringify({ method: 'missed', params: { seq: 20, terminals: [rec('t9')] } })}\n`))
    expect(missed).toEqual({ terminals: true, docs: true })
    expect(addresses(lines)).toEqual(['t9'])
    expect(lines.lastSeq).toBe(20)
    expect(lines.push(enc(`${JSON.stringify({ method: 'event', params: { seq: 21, type: 'doc' } })}\n`)).docs).toBe(true)
  })

  it('a seen write stays known under a later, lower one', () => {
    const labels = (seq: number, seen: string) => event(seq, 'labels', 't1', { labels: { 'herdr.seen': seen } })
    const lines = new EventLines({ seq: 1, terminals: [{ address: 't1', state: 'live', labels: {} }] })
    expect(lines.takeSeen()).toEqual([new Map(), true])
    lines.push(enc(`${labels(2, '5')}${labels(3, '4')}`))
    expect((lines.live()[0]!['labels'] as Record<string, string>)['herdr.seen']).toBe('4')
    expect(lines.takeSeen()).toEqual([new Map([['t1', 5]]), false])
    expect(lines.takeSeen()).toEqual([new Map(), false])
    lines.push(enc(`${JSON.stringify({ method: 'missed', params: { seq: 9, terminals: [] } })}\n`))
    expect(lines.takeSeen()[1]).toBe(true)
  })

  it('document and missed events survive arbitrary frame boundaries', () => {
    for (const line of [enc('{"method":"event","params":{"type":"doc"}}\n'), enc('{"method":"missed","params":{"terminals":[]}}\n')]) {
      for (let at = 1; at < line.length; at++) {
        const lines = new EventLines()
        expect(lines.push(line.slice(0, at)).docs).toBe(false)
        expect(lines.push(line.slice(at)).docs).toBe(true)
      }
      const lines = new EventLines()
      let refresh = false
      for (let at = 0; at < line.length; at += 3) refresh ||= lines.push(line.slice(at, at + 3)).docs
      expect(refresh).toBe(true)
    }
  })

  it('ignores a removed for a terminal it never saw created (a spawn_failed run)', () => {
    const lines = new EventLines({ seq: 0, terminals: [rec('t1')] })
    expect(lines.push(enc(event(1, 'removed', 't3', {}))).terminals).toBe(false)
    expect(addresses(lines)).toEqual(['t1'])
  })
})
