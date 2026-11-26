// FXB (defect B, waves/S6.md): a steer typed in the instant Claude draws a permission dialog went into the dialog, and
// its Enter answered the default (Yes). hc checks `blocked` against the OSC 7501 word, which lags the drawing. With
// `dialogOf`, the queue waits out a settle hold after `working` began, reads the screen once, and refuses the item
// `blocked` (nothing typed, as hc's own refusal) when a dialog shows. Fake screens; the real detector from reader-claude.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { claudeScreenDialog } from '@factory-floor/chat-reader-claude'
import { SCREEN_READ_TIMEOUT_MS, SETTLE_MS, type SendQueueOptions } from '../src/queue.ts'
import { flush, harness } from './helpers.ts'

const W = 'cc2'

const PLAIN = [
  '⏺ Reading the file now.',
  '',
  '✽ Flambéing… (esc to interrupt)',
  '─'.repeat(60),
  '❯ ',
  '─'.repeat(60),
  '  ⏵⏵ auto mode on · esc to interrupt',
].join('\n')

const DIALOG = [
  '⏺ Bash(timeout 25 tail -f /dev/null)',
  '',
  '─'.repeat(60),
  ' Bash command',
  '',
  '   timeout 25 tail -f /dev/null',
  '   Wait on nothing',
  '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. Yes, and don\'t ask again for timeout commands in /work',
  '   3. No, and tell Claude what to do differently (esc)',
].join('\n')

/** A harness whose Claude worker is guarded, whose hc answers terminal.read with `screen.text` and replies to sends. */
function guarded(opts: { readDelay?: number; read?: 'hang' | 'fail' } & Partial<SendQueueOptions> = {}) {
  const { readDelay, read, ...over } = opts
  const screen = { text: PLAIN }
  const h = harness({ dialogOf: (w) => (h.harnesses.get(w) ?? 'claude') === 'claude' ? claudeScreenDialog : undefined, ...over })
  h.hc.script = (call) => {
    if (call.method === 'terminal.read') {
      if (read === 'hang') return { outcome: { kind: 'hang' } }
      if (read === 'fail') return { outcome: { kind: 'fail', errKind: 'not_found' } }
      // the screen as it stands when the read is answered
      return { outcome: { kind: 'reply', result: { get text() { return screen.text } } }, ...(readDelay ? { delay: readDelay } : {}) }
    }
    return { outcome: { kind: 'reply' } }
  }
  return { ...h, screen }
}

const reads = (h: ReturnType<typeof guarded>) => h.hc.calls.filter((c) => c.method === 'terminal.read')

/** Node's unhandled rejections while a test runs (packages/boot/src/fail-loud.ts exits the floor on one). */
function watchRejections(): { seen: unknown[]; stop(): void } {
  const seen: unknown[] = []
  const on = (err: unknown) => { seen.push(err) }
  process.on('unhandledRejection', on)
  return { seen, stop: () => { process.off('unhandledRejection', on) } }
}

describe('FXB screen guard before a send', () => {
  it('a plain screen sends: one terminal.read (lines 0), then terminal.send', async () => {
    const h = guarded()
    h.setStatus(W, 'working')
    h.clock.advance(SETTLE_MS)
    const p = h.q.enqueue(W, { text: 'look at b.ts too', clientId: 'c1', mode: 'steer' })
    expect(p.state).toBe('sending')
    await flush()
    expect(reads(h)).toHaveLength(1)
    expect(reads(h)[0]!.params).toMatchObject({ terminal: W, lines: 0 })
    expect(h.hc.sends()).toHaveLength(1)
    expect(h.hc.calls.map((c) => c.method)).toEqual(['terminal.read', 'terminal.send'])
    expect(await h.q.settled('c1')).toEqual({ clientId: 'c1', state: 'accepted' })
  })

  it('a dialog on the screen refuses the steer `blocked`: nothing typed, never accepted, the queue behind it held', async () => {
    const h = guarded()
    h.screen.text = DIALOG
    h.setStatus(W, 'working')
    h.clock.advance(SETTLE_MS)
    h.q.enqueue(W, { text: 'stop and explain', clientId: 'c1', mode: 'steer' })
    h.q.enqueue(W, { text: 'then this', clientId: 'c2', mode: 'steer' })
    await flush()
    expect(h.hc.sends()).toHaveLength(0)
    expect(await h.q.settled('c1')).toEqual({ clientId: 'c1', state: 'refused', reason: 'blocked' })
    expect(h.stateOf(W, 'c2')).toBe('held')
    expect(h.q.list(W).find((p) => p.clientId === 'c2')?.reason).toBe('after-refused')
    expect(h.changes.flatMap((c) => c.pending).some((p) => p.clientId === 'c1' && p.state === 'accepted')).toBe(false)
  })

  it('a dialog drawn during the settle hold refuses: the screen is read after the hold, not at the press', async () => {
    const h = guarded()
    h.setStatus(W, 'working')
    h.clock.advance(200)
    h.q.enqueue(W, { text: 'also run the tests', clientId: 'c1', mode: 'steer' })
    await flush()
    // inside the hold: nothing read, nothing typed
    expect(reads(h)).toHaveLength(0)
    expect(h.hc.sends()).toHaveLength(0)
    expect(h.stateOf(W, 'c1')).toBe('sending')
    h.screen.text = DIALOG // Claude draws its dialog; hc's word still says working
    h.clock.advance(SETTLE_MS - 200 - 1)
    await flush()
    expect(reads(h)).toHaveLength(0)
    h.clock.advance(1)
    await flush()
    expect(reads(h)).toHaveLength(1)
    expect(h.hc.sends()).toHaveLength(0)
    expect(await h.q.settled('c1')).toEqual({ clientId: 'c1', state: 'refused', reason: 'blocked' })
  })

  it('a plain screen after the hold sends, no earlier than SETTLE_MS after `working` began', async () => {
    const h = guarded()
    h.setStatus(W, 'working')
    const start = h.clock.now()
    h.q.enqueue(W, { text: 'steer', clientId: 'c1', mode: 'steer' })
    await flush()
    expect(h.hc.sends()).toHaveLength(0)
    h.clock.advance(SETTLE_MS)
    await flush()
    expect(h.hc.sends()).toHaveLength(1)
    expect(h.hc.send().start - start).toBeGreaterThanOrEqual(SETTLE_MS)
  })

  it('a status that turns blocked during the hold refuses `blocked` without typing', async () => {
    const h = guarded()
    h.setStatus(W, 'working')
    h.q.enqueue(W, { text: 'steer', clientId: 'c1', mode: 'steer' })
    await flush()
    h.setStatus(W, 'blocked')
    h.clock.advance(SETTLE_MS)
    await flush()
    expect(h.hc.sends()).toHaveLength(0)
    expect(await h.q.settled('c1')).toEqual({ clientId: 'c1', state: 'refused', reason: 'blocked' })
  })

  it('an idle worker (no recent `working`) is read at once; mode auto keeps `if: idle`', async () => {
    const h = guarded()
    h.q.enqueue(W, { text: 'next task', clientId: 'c1' })
    await flush()
    expect(h.hc.calls.map((c) => c.method)).toEqual(['terminal.read', 'terminal.send'])
    expect(h.hc.send().params.if).toBe('idle')
  })

  it('a harness without a dialog reader is never read before a send', async () => {
    const h = guarded()
    h.harnesses.set(W, 'codex')
    h.q.enqueue(W, { text: 'go', clientId: 'c1' })
    await flush()
    expect(reads(h)).toHaveLength(0)
    expect(h.hc.sends()).toHaveLength(1)
  })

  it('a failed screen read lets the send go (hc still checks its own word); a hung read gives up after its timeout', async () => {
    const f = guarded({ read: 'fail' })
    f.q.enqueue(W, { text: 'go', clientId: 'c1' })
    await flush()
    expect(f.hc.sends()).toHaveLength(1)

    const g = guarded({ read: 'hang' })
    g.q.enqueue(W, { text: 'go', clientId: 'c1' })
    await flush()
    expect(g.hc.sends()).toHaveLength(0)
    g.clock.advance(SCREEN_READ_TIMEOUT_MS + 5_000)
    await flush()
    expect(g.hc.sends()).toHaveLength(1)
  })

  // review-FX-landed finding 2: the look runs in a promise nobody awaits, so a throw in it was an unhandled rejection,
  // which packages/boot/src/fail-loud.ts treats as fatal (the floor exits), and the item stayed `sending` for good
  it('a detector that throws is logged and the send goes without the look, as after a failed read; nothing is left unhandled', async () => {
    const rejections = watchRejections()
    try {
      const logs: string[] = []
      const h = guarded({ log: (m) => logs.push(m), dialogOf: () => () => { throw new RangeError('detector broke') } })
      h.q.enqueue(W, { text: 'go', clientId: 'c1' })
      await flush()
      expect(rejections.seen).toEqual([])
      expect(h.hc.calls.map((c) => c.method)).toEqual(['terminal.read', 'terminal.send'])
      expect(h.stateOf(W, 'c1')).toBe('accepted')
      expect(logs.some((m) => m.includes('screen guard threw'))).toBe(true)
      // the queue goes on: the next press is looked at and sent too
      h.q.enqueue(W, { text: 'and this', clientId: 'c2' })
      await flush()
      expect(h.hc.sends()).toHaveLength(2)
      expect(h.stateOf(W, 'c2')).toBe('accepted')
      expect(rejections.seen).toEqual([])
    } finally {
      rejections.stop()
    }
  })

  it('a throw while sending after the look refuses the item, nothing typed; what is queued behind it goes back to the person', async () => {
    const rejections = watchRejections()
    try {
      // mode auto asks wordOf only when it types (its `if: idle`); here that callback throws, after the screen was read
      const h = guarded({ wordOf: () => { throw new TypeError('no word') } })
      h.q.enqueue(W, { text: 'go', clientId: 'c1' })
      h.q.enqueue(W, { text: 'then this', clientId: 'c2' })
      await flush()
      expect(rejections.seen).toEqual([])
      expect(h.hc.calls.map((c) => c.method)).toEqual(['terminal.read'])
      expect(h.q.receipt('c1')).toEqual({ clientId: 'c1', state: 'refused', reason: 'queue_error' })
      expect(h.q.list(W).find((p) => p.clientId === 'c2')).toMatchObject({ state: 'held', reason: 'after-refused' })
    } finally {
      rejections.stop()
    }
  })

  it('a cancel cannot take back an item being looked at, and one clientId is still typed at most once', async () => {
    const h = guarded()
    h.setStatus(W, 'working')
    h.q.enqueue(W, { text: 'steer', clientId: 'c1', mode: 'steer' })
    expect(h.q.cancel(W, 'c1')).toBe(false)
    h.q.enqueue(W, { text: 'steer', clientId: 'c1', mode: 'steer' })
    h.clock.advance(SETTLE_MS)
    await flush()
    expect(h.hc.sends()).toHaveLength(1)
  })
})

describe('claudeScreenDialog', () => {
  // captured with terminal.read (lines 0, 120x40) from real Claude Code 2.1.331 (haiku, --permission-mode default) on a
  // private hc core, 26 Nov 06:37 (waves/FXB.md, receipts/FXB/real-dialog-053758.txt); masked; the dialog never answered
  const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
  it('sees the real Claude 2.1.331 Bash permission dialog, and not the real idle screen', () => {
    expect(claudeScreenDialog(fixture('real-dialog-2.1.331.txt'))).toBe(true)
    expect(claudeScreenDialog(fixture('real-idle-2.1.331.txt'))).toBe(false)
  })

  it('sees the permission dialog, framed or not, and fake-claude\'s (y/n) line', () => {
    expect(claudeScreenDialog(DIALOG)).toBe(true)
    const framed = ['╭' + '─'.repeat(40) + '╮', '│ Bash command                   │', '│ Do you want to proceed?        │',
      '│ ❯ 1. Yes                        │', '│   2. No (esc)                   │', '╰' + '─'.repeat(40) + '╯'].join('\n')
    expect(claudeScreenDialog(framed)).toBe(true)
    expect(claudeScreenDialog('\nBash command\n  tail -f x\n  wait\nDo you want to proceed? (y/n) ')).toBe(true)
    expect(claudeScreenDialog(' Do you want to make this edit to a.ts?\n ❯ 1. Yes\n   2. No')).toBe(true)
  })

  it('sees a question dialog by its cursor and key hint', () => {
    const q = [' Which file first?', ' ❯ 1. a.ts', '   2. b.ts', '', ' Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n')
    expect(claudeScreenDialog(q)).toBe(true)
  })

  it('a plain working screen, a question in an answer above the input box and a numbered draft are no dialog', () => {
    expect(claudeScreenDialog(PLAIN)).toBe(false)
    const asked = ['⏺ Two ways to do it:', '', 'Do you want to proceed?', '1. Yes', '2. No', '─'.repeat(60), '❯ 1. the first', '─'.repeat(60), '  ? for shortcuts'].join('\n')
    expect(claudeScreenDialog(asked)).toBe(false)
    expect(claudeScreenDialog('')).toBe(false)
    // an answered dialog left on the screen above the tool output and the next prompt (fake-claude, the e2e run)
    expect(claudeScreenDialog('\nBash command\n  echo hi\n  Run echo hi\nDo you want to proceed? (y/n) \n  ⎿  ran: echo hi\n\n● Ran echo hi.\n\n> ')).toBe(false)
    expect(claudeScreenDialog(' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n⏺ Bash(ls)\n  ⎿  a.ts')).toBe(false)
    expect(claudeScreenDialog('> ')).toBe(false)
  })

  // review-FX-landed finding 1: a `Do you want…?` question over a numbered list was read as a dialog whenever no `❯`
  // prompt row came after it; a real dialog always has its cursor on a choice (`❯ 1. Yes`, the real 2.1.331 fixture)
  it('an answer that asks over a numbered list is no dialog without a `❯` prompt under it', () => {
    const rule = '─'.repeat(60)
    const answer = ['⏺ Two ways to fix the build:', '', '  - pin the plugin', '  - drop it', '',
      '  Do you want me to go on with one of these?', '  1. Pin the plugin', '  2. Drop the plugin', '']
    // the input box in bash mode: `! ls` where `❯ ` would be
    expect(claudeScreenDialog([...answer, rule, '! ls', rule, '  ! for bash mode'].join('\n'))).toBe(false)
    // no input box drawn (the transcript view, ctrl+o)
    expect(claudeScreenDialog(answer.join('\n'))).toBe(false)
    // a draft in the input box that wraps to a question over a numbered line
    expect(claudeScreenDialog(['⏺ Done.', '', rule, '❯ I rewrote the parser.', '  Do you want to keep it?', '  1. yes', rule,
      '  ? for shortcuts'].join('\n'))).toBe(false)
    // read right before, still right: the normal box under the answer
    expect(claudeScreenDialog([...answer, rule, '❯ ', rule, '  ? for shortcuts'].join('\n'))).toBe(false)
  })
})
