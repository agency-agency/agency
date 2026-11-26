// N3: the live preview. LiveTail alone over a scripted host, then ChatService over FakeHc: a followed, working Claude
// worker's screen is read with terminal.read (lines 0), its answer goes to the page as `live` events, and the preview
// is cleared when the transcript lands the same text; nothing is read while idle or unfollowed.
// N3b: only a worker labelled floor.chat.live=1 is read at all, and the text the page gets is redacted and capped.
import { describe, expect, it } from 'vitest'

import type { ChatEvent, LivePreview } from '@factory-floor/chat-model/api'
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'

import { LiveTail, screenTextLanded, type LiveTailHost } from '../src/live.ts'
import { REDACTED } from '../src/live-redact.ts'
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

describe('LiveTail redaction (N3b)', () => {
  const token = ['sk', 'ant', 'api03', 'Zq9'.repeat(20)].join('-')

  it('hands out only the redacted text, and still clears when the transcript lands the raw one', async () => {
    const t = host()
    t.show(`1. the key is ${token} today\n2. next`)
    const tail = new LiveTail(t.h, { pollMs: 10 })
    tail.working()
    await waitFor(() => t.emitted.length === 1, 2_000, 'the preview')
    expect(t.emitted[0]?.text).toBe(`1. the key is ${REDACTED} today\n2. next`)
    expect(tail.shown?.text).not.toContain('Zq9Zq9')
    expect(tail.counts.redactions).toBe(1)
    t.land(`1. the key is ${token} today\n2. next`)
    tail.transcriptChanged()
    expect(t.emitted.at(-1)).toBeNull()
    tail.stop()
  })

  it('caps the handed-out text at maxChars, keeping the end', async () => {
    const t = host()
    t.show(Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n'))
    const tail = new LiveTail(t.h, { pollMs: 10, maxChars: 40 })
    tail.working()
    await waitFor(() => t.emitted.length === 1, 2_000, 'the preview')
    const text = t.emitted[0]!.text
    expect(text.length).toBeLessThanOrEqual(42)
    expect(text.endsWith('line 50')).toBe(true)
    expect(text.startsWith('…\n')).toBe(true)
    tail.stop()
  })
})

describe('ChatService live preview over hc', () => {
  const FAST = { pollMs: 15, watch: false, lingerMs: 60, relocateMs: 40 }
  const RULE = '─'.repeat(80)
  const LIVE = { 'floor.chat.live': '1' }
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
    hc.snapshot([term({ labels: { ...home.labels(), ...LIVE } })])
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
    hc.snapshot([term({ labels: { ...home.labels(), ...LIVE } })])
    const off = service.follow('w1', () => {})
    draw(screen(['streaming']))
    hc.status('t1', 'working')
    await waitFor(() => hc.of('terminal.read').length >= 2, 2_000, 'two reads')
    off()
    const reads = hc.of('terminal.read').length
    await sleep(80)
    expect(hc.of('terminal.read').length).toBeLessThanOrEqual(reads + 1)
  })
  it('N3b: without the floor.chat.live opt-in a followed working worker is never read (zero terminal.read calls)', async () => {
    const { hc, home, service, draw } = setup()
    home.write(userLine('write the list'))
    hc.snapshot([term({ labels: home.labels() })])
    const events: ChatEvent[] = []
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    draw(screen(['1. one', '2. two']))
    hc.status('t1', 'working')
    await sleep(150)
    expect(hc.of('terminal.read')).toHaveLength(0)
    expect(events.filter((e) => e.type === 'live')).toHaveLength(0)
    expect((await service.snapshot('w1')).live).toBeNull()
    // a label other than the opt-in, and an opt-in value that is not a yes, change nothing
    hc.emit('labels', 't1', { labels: { ...home.labels(), 'floor.chat.live': '0', other: 'x' } })
    await sleep(100)
    expect(hc.of('terminal.read')).toHaveLength(0)
  })

  it('N3b: the opt-in is read live: labelling a working worker starts the reads, removing the label clears the preview and stops them', async () => {
    const { hc, home, service, draw } = setup()
    home.write(userLine('write the list'))
    hc.snapshot([term({ labels: home.labels() })])
    const events: ChatEvent[] = []
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    draw(screen(['1. one']))
    hc.status('t1', 'working')
    await sleep(60)
    expect(hc.of('terminal.read')).toHaveLength(0)

    hc.emit('labels', 't1', { labels: { ...home.labels(), ...LIVE } })
    await waitFor(() => events.some((e) => e.type === 'live' && e.live?.text === '1. one'), 2_000, 'the preview after the opt-in')

    hc.emit('labels', 't1', { labels: home.labels() })
    await waitFor(() => events.at(-1)?.type === 'live' && (events.at(-1) as { live: unknown }).live === null, 2_000, 'the clear')
    const reads = hc.of('terminal.read').length
    await sleep(100)
    expect(hc.of('terminal.read').length).toBeLessThanOrEqual(reads + 1)
    expect((await service.snapshot('w1')).live).toBeNull()
  })

  it('N3b: a token drawn on the screen reaches the page and the snapshot masked', async () => {
    const { hc, home, service, draw } = setup()
    const token = 'gh' + 'p_' + 'Ab3De5Gh7Jk9'.repeat(3)
    home.write(userLine('write the list'))
    hc.snapshot([term({ labels: { ...home.labels(), ...LIVE } })])
    const events: ChatEvent[] = []
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    draw(screen(['1. one', `2. export GITHUB_TOKEN=${token}`]))
    hc.status('t1', 'working')
    await waitFor(() => events.some((e) => e.type === 'live' && e.live !== null), 2_000, 'the preview')
    const shown = events.flatMap((e) => (e.type === 'live' && e.live ? [e.live.text] : []))
    expect(shown.join('\n')).not.toContain('Ab3De5')
    expect(shown.at(-1)).toBe(`1. one\n2. export GITHUB_TOKEN=${REDACTED}`)
    expect((await service.snapshot('w1')).live?.text).toBe(`1. one\n2. export GITHUB_TOKEN=${REDACTED}`)
  })

  it('FXR: another terminal taking the name is never read without its own opt-in (the label is checked per read, by address)', async () => {
    const { hc, home, service, draw } = setup()
    home.write(userLine('write the list'))
    hc.snapshot([term({ labels: { ...home.labels(), ...LIVE } })])
    const events: ChatEvent[] = []
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    draw(screen(['1. one']))
    hc.status('t1', 'working')
    await waitFor(() => events.some((e) => e.type === 'live' && e.live?.text === '1. one'), 2_000, 'the preview of t1')
    // t1 goes; t2, unlabelled, working, now answers to the same name (by a new snapshot, and by a removal with t2 left)
    hc.snapshot([term({ address: 't2', pid: 5151, labels: home.labels(), status: { state: 'working', app: 'claude-code' } })])
    hc.status('t2', 'working')
    await sleep(150)
    hc.snapshot([
      term({ labels: { ...home.labels(), ...LIVE }, status: { state: 'working', app: 'claude-code' } }),
      term({ address: 't2', pid: 5151, labels: home.labels(), status: { state: 'working', app: 'claude-code' } }),
    ])
    await sleep(60)
    hc.emit('removed', 't1')
    await sleep(150)
    expect(hc.of('terminal.read').filter((c) => c.params.terminal !== 't1')).toHaveLength(0)
    expect(hc.of('terminal.read').every((c) => c.params.terminal === 't1')).toBe(true)
  })

  it('FXR: the screen reader is asked with the preview showing, so a diff at the top of the screen is not taken for its rest', async () => {
    const { hc, home, service, draw } = setup()
    home.write(userLine('write the list'))
    hc.snapshot([term({ labels: { ...home.labels(), ...LIVE } })])
    const events: ChatEvent[] = []
    cleanup(service.follow('w1', (e) => events.push(e)))
    await service.snapshot('w1')
    draw(screen(['I will add the settings now.']))
    hc.status('t1', 'working')
    await waitFor(() => events.some((e) => e.type === 'live' && e.live?.text === 'I will add the settings now.'), 2_000, 'the preview')
    // the text block ended and a diff taller than the screen was drawn before the next poll: its head scrolled off
    draw(['       12 + DB_PASS=hunter2', '       13 + PORT=8080', '✽ Flambéing… (esc to interrupt)', RULE, '❯ ', RULE].join('\n'))
    await waitFor(() => events.at(-1)?.type === 'live' && (events.at(-1) as { live: unknown }).live === null, 2_000, 'the clear')
    const shown = events.flatMap((e) => (e.type === 'live' && e.live ? [e.live.text] : []))
    expect(shown.join('\n')).not.toContain('hunter2')
  })
})
