// N3: the live preview. LiveTail alone over a scripted host, then ChatService over FakeHc: a followed, working Claude
// worker's screen is read with terminal.read (lines 0), its answer goes to the page as `live` events, and the preview
// is cleared when the transcript lands the same text; nothing is read while idle or unfollowed.
import { describe, expect, it } from 'vitest'

import type { ChatEvent, LivePreview } from '@factory-floor/chat-model/api'
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'

import { LiveTail, screenTextLanded, type LiveTailHost } from '../src/live.ts'
import { ChatService } from '../src/service.ts'
import { FakeHc, assistantLine, claudeHome, cleanup, sleep, term, turnEndLine, userLine, waitFor } from './helpers.ts'

function host(over: Partial<LiveTailHost> = {}) {
  const emitted: (LivePreview | null)[] = []
  let screen = ''
  let landed: string | null = null
  const h: LiveTailHost = {
    read: async () => screen,
    answer: (s) => (s === '' ? null : s),
    landed: () => landed,
    emit: (live) => emitted.push(live),
    now: () => 1_000,
    log: () => {},
    ...over,
  }
  return {
    h, emitted,
    show: (s: string) => { screen = s },
    land: (s: string | null) => { landed = s },
  }
}

describe('screenTextLanded', () => {
  it('compares letters and digits only, so Markdown marks and the screen\'s wrapping do not matter', () => {
    expect(screenTextLanded('1. Dolphins sleep\n  with one eye', '1. **Dolphins** sleep with one eye open.')).toBe(true)
    expect(screenTextLanded('3. Cats', '1. Dolphins')).toBe(false)
    expect(screenTextLanded('anything', null)).toBe(false)
    expect(screenTextLanded('  \n', null)).toBe(true)
  })
})

describe('LiveTail', () => {
  it('reads every pollMs while working, hands out only changes, and stops reading when settled', async () => {
    let reads = 0
    const t = host({ read: async () => { reads += 1; return reads < 3 ? 'one' : 'one two' } })
    const tail = new LiveTail(t.h, { pollMs: 10, holdMs: 1_000 })
    tail.working()
    await waitFor(() => reads >= 5, 2_000, 'five reads')
    expect(t.emitted.map((l) => l?.text)).toEqual(['one', 'one two'])
    tail.settled()
    const after = reads
    await sleep(50)
    expect(reads).toBeLessThanOrEqual(after + 1)
    expect(tail.shown?.text).toBe('one two')
    tail.stop()
  })

  it('clears at once when the transcript lands the text, and shows nothing the transcript already holds', async () => {
    const t = host()
    t.show('the answer so far')
    const tail = new LiveTail(t.h, { pollMs: 10 })
    tail.working()
    await waitFor(() => t.emitted.length === 1, 2_000, 'the preview')
    t.land('The answer so far, and the rest.')
    tail.transcriptChanged()
    expect(t.emitted.at(-1)).toBeNull()
    await sleep(40)
    expect(t.emitted).toHaveLength(2)
    tail.stop()
  })

  it('a preview the transcript never took goes holdMs after the worker settled', async () => {
    const t = host()
    t.show('cut short')
    const tail = new LiveTail(t.h, { pollMs: 10, holdMs: 30 })
    tail.working()
    await waitFor(() => t.emitted.length === 1, 2_000, 'the preview')
    tail.settled()
    expect(tail.shown?.text).toBe('cut short')
    await waitFor(() => t.emitted.length === 2, 2_000, 'the clear')
    expect(t.emitted.at(-1)).toBeNull()
    tail.stop()
  })

  it('a failed read is counted and polling goes on; pollMs 0 never reads', async () => {
    let n = 0
    const t = host({ read: async () => { n += 1; if (n === 1) throw new Error('timeout'); return 'ok' } })
    const tail = new LiveTail(t.h, { pollMs: 10 })
    tail.working()
    await waitFor(() => t.emitted.length === 1, 2_000, 'a preview after the failure')
    expect(tail.counts.failures).toBe(1)
    tail.stop()
    const off = host()
    const none = new LiveTail(off.h, { pollMs: 0 })
    none.working()
    expect(none.polling).toBe(false)
  })
})

describe('ChatService live preview over hc', () => {
  const FAST = { pollMs: 15, watch: false, lingerMs: 60, relocateMs: 40 }
  const RULE = '─'.repeat(80)
  const screen = (answer: string[]) => ['❯ write the list', '', `⏺ ${answer[0]}`, ...answer.slice(1).map((l) => `  ${l}`),
    '✽ Flambéing… (esc to interrupt)', RULE, '❯ ', RULE, '  ⏵⏵ auto mode on'].join('\n')

  function setup() {
    const hc = new FakeHc()
    const home = claudeHome()
    const reader = createClaudeReader({ home: home.root, procRoot: home.procRoot, env: {} })
    const service = new ChatService({ hc, readers: [reader as HarnessReader], follow: FAST, live: { pollMs: 20, holdMs: 200 }, log: () => {} })
    cleanup(() => service.close())
    let shown = ''
    hc.answer = (method) => (method === 'terminal.read' ? { complete: true, how: 'screen', text: shown } : {})
    return { hc, home, service, draw: (s: string) => { shown = s } }
  }

  it('reads the screen only while a page follows a working worker, previews the answer, and clears it when the turn lands', async () => {
    const { hc, home, service, draw } = setup()
    home.write(userLine('write the list'))
    hc.snapshot([term({ labels: home.labels() })])
    const events: ChatEvent[] = []
    const off = service.follow('w1', (e) => events.push(e))
    cleanup(off)
    await service.snapshot('w1')
    await sleep(60)
    expect(hc.of('terminal.read')).toHaveLength(0)

    draw(screen(['1. one']))
    hc.status('t1', 'working')
    await waitFor(() => events.some((e) => e.type === 'live' && e.live?.text === '1. one'), 2_000, 'the first preview')
    draw(screen(['1. one', '2. two']))
    await waitFor(() => events.some((e) => e.type === 'live' && e.live?.text === '1. one\n2. two'), 2_000, 'the grown preview')
    const read = hc.of('terminal.read')[0]!
    expect(read.params).toMatchObject({ terminal: 't1', lines: 0, caller: 'floor:chat' })
    expect((await service.snapshot('w1')).live?.text).toBe('1. one\n2. two')

    // the text block ends: Claude writes it to the transcript; the preview goes with that conversation event
    home.append(assistantLine('1. one\n2. two') + turnEndLine())
    await waitFor(() => events.at(-1)?.type === 'live' && (events.at(-1) as { live: unknown }).live === null, 2_000, 'the clear')
    const landedAt = events.findIndex((e) => e.type === 'conversation' && e.change.verb !== 'replace')
    const clearedAt = events.findLastIndex((e) => e.type === 'live' && e.live === null)
    expect(landedAt).toBeGreaterThanOrEqual(0)
    expect(clearedAt).toBeGreaterThan(landedAt)

    // the same text stays on the screen while 7501 still says working: it is never shown again
    await sleep(80)
    expect(events.filter((e) => e.type === 'live' && e.live !== null)).toHaveLength(2)

    hc.status('t1', 'done')
    hc.emit('turn', 't1', { turn: 1, state: 'done' })
    await sleep(40)
    const reads = hc.of('terminal.read').length
    await sleep(80)
    expect(hc.of('terminal.read').length).toBe(reads)
    expect((await service.snapshot('w1')).live).toBeNull()
  })

  it('stops reading when the last page leaves', async () => {
    const { hc, home, service, draw } = setup()
    home.write(userLine('write the list'))
    hc.snapshot([term({ labels: home.labels() })])
    const off = service.follow('w1', () => {})
    draw(screen(['streaming']))
    hc.status('t1', 'working')
    await waitFor(() => hc.of('terminal.read').length >= 2, 2_000, 'two reads')
    off()
    const reads = hc.of('terminal.read').length
    await sleep(80)
    expect(hc.of('terminal.read').length).toBeLessThanOrEqual(reads + 1)
  })
})
