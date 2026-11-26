// The row model (rows.ts) over the ripped Ovis rules (work-blocks.ts, chat-rows.ts).
import { describe, expect, it } from 'vitest'
import type { ConversationPart, ConversationTurn } from '@factory-floor/chat-model/protocol'
import { appendChatRowSlots, createChatRowSlots, insertedTurns } from '../src/client/chat-rows.ts'
import { buildRow, buildRows, noticeLine, settledParts, toolLine } from '../src/client/rows.ts'
import type { RowItem } from '../src/client/rows.ts'
import { clip, prettyInput } from '../src/client/view.ts'
import { formatWorkDuration, isLiveWorkTurn, splitTurn, workSummary } from '../src/client/work-blocks.ts'
import { demoTurns } from '../src/dev/fixture-api.ts'

const tool = (name: string, extra: Partial<Extract<ConversationPart, { kind: 'tool' }>> = {}): ConversationPart => ({
  kind: 'tool', name, summary: `${name} args`, input: '{"a":1}', output: 'out', ...extra,
})
const assistant = (parts: ConversationPart[], ts = '2026-11-26T01:00:00.000Z', end_ts?: string): ConversationTurn =>
  ({ role: 'assistant', ts, ...(end_ts ? { end_ts } : {}), parts })

describe('work blocks (Ovis rules)', () => {
  it('splits commentary and tools into work and final prose into the answer', () => {
    const parts: ConversationPart[] = [{ kind: 'text', text: 'looking', phase: 'commentary' }, tool('Bash'), { kind: 'text', text: 'done', phase: 'final_answer' }]
    const { work, answer } = splitTurn(parts)
    expect(work).toHaveLength(2)
    expect(answer.map((a) => a.text)).toEqual(['done'])
  })

  it('summarises work by category, skipping todo tools, with t() as identity over the English templates', () => {
    expect(workSummary([tool('Edit'), tool('Write'), tool('Read'), tool('Bash'), tool('TodoWrite'), tool('WebFetch')]))
      .toBe('2 edits · 1 file read · 1 command · 1 other tool')
    expect(formatWorkDuration('2026-11-26T01:00:00.000Z', '2026-11-26T01:01:05.000Z')).toBe('1m 5s')
    expect(formatWorkDuration('2026-11-26T01:00:00.000Z', null)).toBeNull()
  })

  it('a turn is live only while it is the last assistant turn and the worker works or is blocked', () => {
    const turn = assistant([tool('Bash')])
    expect(isLiveWorkTurn(turn, true, 'working')).toBe(true)
    expect(isLiveWorkTurn(turn, true, 'blocked')).toBe(true)
    expect(isLiveWorkTurn(turn, true, 'idle')).toBe(false)
    expect(isLiveWorkTurn(turn, false, 'working')).toBe(false)
  })

  it('insertedTurns finds a turn written between shown ones (chatRows)', () => {
    expect(insertedTurns(['a', 'b', 'c'], ['a', 'x', 'b', 'c'])).toEqual([1])
    expect(insertedTurns(['a', 'b'], ['a', 'b', 'c'])).toEqual([])
  })
})

describe('buildRows', () => {
  it('gives a user turn plain text items (never Markdown)', () => {
    const row = buildRow({ role: 'user', ts: null, parts: [{ kind: 'text', text: '# not a heading\n<b>x</b>' }] }, 'k', false)
    expect(row.items).toEqual([{ kind: 'plain', text: '# not a heading\n<b>x</b>' }])
  })

  it('gives an assistant turn a work block with its summary, tools and failures, then the answer as Markdown', () => {
    const row = buildRow(assistant([
      { kind: 'thinking', text: 'hmm' },
      tool('Bash', { state: 'ok' }),
      tool('Edit', { error: true, state: 'error' }),
      { kind: 'text', text: '**done**', phase: 'final_answer' },
    ], '2026-11-26T01:00:00.000Z', '2026-11-26T01:00:30.000Z'), 'k', true, 'done')
    const [work, answer] = row.items as [Extract<RowItem, { kind: 'work' }>, RowItem]
    expect(work.kind).toBe('work')
    expect(work.summary).toBe('1 edit · 1 command')
    expect(work.failed).toBe(1)
    expect(work.duration).toBe('30s')
    expect(work.items.map((i) => i.kind)).toEqual(['thinking', 'tool', 'tool'])
    expect(answer).toEqual({ kind: 'markdown', text: '**done**', failed: false })
  })

  it('keeps the compaction marker and a notice on their own lines, outside the work block', () => {
    const row = buildRow(assistant([
      tool('Read'),
      { kind: 'compact', text: 'summary of before', tokens_before: 100, tokens_after: 10 },
      tool('Bash'),
    ]), 'k', false)
    expect(row.items.map((i) => i.kind)).toEqual(['work', 'compact', 'work'])
    expect(row.items[1]).toEqual({ kind: 'compact', text: 'summary of before', tokensBefore: 100, tokensAfter: 10 })
    const keys = row.items.filter((i) => i.kind === 'work').map((i) => (i as { key: string }).key)
    expect(new Set(keys).size).toBe(2)
  })

  it('opens the work block of a live turn and closes a finished one', () => {
    const turn = assistant([tool('Bash'), { kind: 'text', text: 'ok', phase: 'final_answer' }])
    const live = buildRow(assistant([tool('Bash', { state: 'pending' })]), 'k', true, 'working')
    expect(live.live).toBe(true)
    expect((live.items[0] as { open: boolean }).open).toBe(true)
    const done = buildRow(turn, 'k', true, 'done')
    expect((done.items[0] as { open: boolean }).open).toBe(false)
    const waiting = buildRow(assistant([tool('Bash', { state: 'pending' })]), 'k', true, 'blocked')
    expect((waiting.items[0] as { waiting: boolean }).waiting).toBe(true)
  })

  it('records a cut tool output with its full size, and names the tool in one line', () => {
    const row = buildRow(assistant([tool('Read', { output: 'abc', output_size: 9000 })]), 'k', false)
    const t = (row.items[0] as Extract<RowItem, { kind: 'work' }>).items[0] as Parameters<typeof toolLine>[0]
    expect(t.cut).toBe(9000)
    expect(toolLine(t)).toBe('Read: Read args')
    expect(toolLine({ ...t, state: 'pending' })).toBe('Read: Read args (running)')
  })

  it('keys rows by the reducer slots, stable when turns are appended', () => {
    const turns = demoTurns(2)
    const slots = createChatRowSlots({ machineId: 'local', paneId: 't1', historyId: 'h', incarnation: 0 }, turns.length)
    const rows = buildRows(turns, slots, 'idle')
    const more = buildRows([...turns, { role: 'user', ts: null, parts: [{ kind: 'text', text: 'next' }] }], appendChatRowSlots(slots, 1), 'idle')
    expect(more.slice(0, rows.length).map((r) => r.key)).toEqual(rows.map((r) => r.key))
    expect(JSON.parse(rows[0]!.key)).toEqual(['local', 't1', 'h', 0, 0])
  })

  it('renders the whole demo conversation without throwing, user and assistant alternating', () => {
    const rows = buildRows(demoTurns(), null, 'done')
    expect(rows.length).toBe(demoTurns().length)
    expect(rows.some((r) => r.items.some((i) => i.kind === 'notice'))).toBe(true)
    expect(rows.some((r) => r.items.some((i) => i.kind === 'compact'))).toBe(true)
  })

  it('prettyInput indents JSON and leaves other text alone; clip says what it left out', () => {
    expect(prettyInput('{"command":"ls"}')).toBe('{\n  "command": "ls"\n}')
    expect(prettyInput('not json')).toBe('not json')
    expect(clip('abcdef', 3)).toBe('abc\n… (3 more characters not shown)')
    expect(clip('abc', 3)).toBe('abc')
  })
})

describe('a stopped turn (L1: "▸ 1 step · 1s" and "stopped: Stopped")', () => {
  // The shape of L1's snapshot (receipts/L1/run1-haiku/snapshot-final.json): haiku (Claude Code 2.1.331) was stopped
  // from the page mid-answer; the reader left the partial text a commentary and wrote the stop mark as its own turn.
  const partial = '1. The elephant remembers distant water holes\n2. Octopuses have three hearts\n9. Dolphins sleep with one brain hemisphere at'
  const stopped: ConversationTurn[] = [
    { role: 'user', ts: '2026-11-26T03:27:03.972Z', parts: [{ kind: 'text', text: 'the brief' }] },
    assistant([{ kind: 'text', text: partial, phase: 'commentary' }], '2026-11-26T03:27:08.563Z', '2026-11-26T03:27:09.974Z'),
    { role: 'user', ts: '2026-11-26T03:27:09.974Z', parts: [{ kind: 'notice', text: 'Stopped', source: 'stopped' }] },
  ]

  it('shows the partial answer as its text, not folded into a work block', () => {
    const rows = buildRows(stopped, null, 'idle')
    expect(rows[1]!.items).toEqual([{ kind: 'markdown', text: partial, failed: false }])
    expect(rows[1]!.items.some((i) => i.kind === 'work')).toBe(false)
  })

  it('reads the stop notice once: "Stopped"', () => {
    const notice = buildRows(stopped, null, 'idle')[2]!.items[0] as Extract<RowItem, { kind: 'notice' }>
    expect(notice).toEqual({ kind: 'notice', text: 'Stopped', source: 'stopped' })
    expect(noticeLine(notice)).toBe('Stopped')
  })

  it('keeps the work before the stop in the fold and shows only the text it ended on', () => {
    const row = buildRow(assistant([
      { kind: 'text', text: 'looking', phase: 'commentary' },
      tool('Bash', { state: 'ok' }),
      { kind: 'text', text: 'Here is the list: 1. a', phase: 'commentary' },
    ], '2026-11-26T01:00:00.000Z', '2026-11-26T01:00:04.000Z'), 'k', false, 'idle')
    const [work, answer] = row.items as [Extract<RowItem, { kind: 'work' }>, RowItem]
    expect(row.items.map((i) => i.kind)).toEqual(['work', 'markdown'])
    expect(work.summary).toBe('1 command')
    expect(work.items.map((i) => i.kind)).toEqual(['commentary', 'tool'])
    expect(work.open).toBe(false)
    expect(answer).toEqual({ kind: 'markdown', text: 'Here is the list: 1. a', failed: false })
  })

  it('looks past a notice inline after the text; a turn that ended on a tool keeps everything in the fold', () => {
    const inline = buildRow(assistant([{ kind: 'text', text: 'partial', phase: 'commentary' }, { kind: 'notice', text: 'Stopped', source: 'stopped' }]), 'k', true, 'idle')
    expect(inline.items.map((i) => i.kind)).toEqual(['markdown', 'notice'])
    const onTool = buildRow(assistant([{ kind: 'text', text: 'running it', phase: 'commentary' }, tool('Bash')]), 'k', false, 'idle')
    expect(onTool.items.map((i) => i.kind)).toEqual(['work'])
  })

  it('a live turn keeps the commentary it is writing in the open work block', () => {
    const row = buildRow(assistant([{ kind: 'text', text: 'Let me look', phase: 'commentary' }]), 'k', true, 'working')
    expect(row.live).toBe(true)
    expect(row.items).toHaveLength(1)
    expect(row.items[0]).toMatchObject({ kind: 'work', summary: '1 step', open: true })
  })

  it('never changes the turn\'s own parts (the reducer keys redraws by object)', () => {
    const parts: ConversationPart[] = [{ kind: 'text', text: 'partial', phase: 'commentary' }]
    const settled = settledParts(parts, false)
    expect(settled[0]).toEqual({ kind: 'text', text: 'partial', phase: 'final_answer' })
    expect(parts[0]).toEqual({ kind: 'text', text: 'partial', phase: 'commentary' })
    expect(settledParts(parts, true)).toEqual(parts)
    const failed: ConversationPart[] = [{ kind: 'text', text: 'Error: x', failed: true }]
    expect(settledParts(failed, false)).toEqual(failed)
  })

  it('names a notice\'s source only when its text does not already say it', () => {
    const line = (text: string, source?: string): string => noticeLine({ kind: 'notice', text, ...(source !== undefined ? { source } : {}) })
    expect(line('Stopped', 'stopped')).toBe('Stopped')
    expect(line('queued while working', 'queued')).toBe('queued while working')
    expect(line('Approval asked: Bash', 'approval')).toBe('Approval asked: Bash')
    expect(line('Some kind', 'some-kind')).toBe('Some kind')
    expect(line('build #12 ok', 'hc')).toBe('hc: build #12 ok')
    expect(line('hi', 'peer:t2')).toBe('peer:t2: hi')
    expect(line('Aborted', 'turn-end')).toBe('turn-end: Aborted')
    expect(line('Stopwatch reset', 'stop')).toBe('stop: Stopwatch reset')
    expect(line('plain')).toBe('plain')
  })
})
