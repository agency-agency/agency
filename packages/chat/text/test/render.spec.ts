import { describe, expect, it } from 'vitest'
import type { ConversationTurn } from '@factory-floor/chat-model'
import { formatTime, renderText } from '../src/index.ts'

describe('renderText', () => {
  it('renders an empty conversation as an empty string', () => {
    expect(renderText([])).toBe('')
  })

  it('renders a user header with the local time', () => {
    const ts = '2026-01-02T03:04:05Z'
    const out = renderText([{ role: 'user', ts, parts: [{ kind: 'text', text: 'hello' }] }])
    expect(out.split('\n')[0]).toBe(`[user] ${formatTime(ts)}`)
  })

  it('renders an assistant header with the local time', () => {
    const ts = '2026-01-02T03:04:05Z'
    const out = renderText([{ role: 'assistant', ts, parts: [{ kind: 'text', text: 'hi' }] }])
    expect(out.split('\n')[0]).toBe(`[assistant] ${formatTime(ts)}`)
  })

  it('renders -- for a null timestamp', () => {
    const out = renderText([{ role: 'user', ts: null, parts: [] }])
    expect(out).toBe('[user] --')
  })

  it('formats an invalid timestamp as --', () => {
    expect(formatTime('not a date')).toBe('--')
  })

  it('wraps text at width 20 without breaking words', () => {
    const text = 'the quick brown fox jumps over the lazy dog'
    const out = renderText(
      [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text }] }],
      { width: 20 },
    )
    const lines = out.split('\n').slice(1)
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(20)
    expect(lines.join(' ')).toBe(text)
  })

  it('hard-splits a word longer than the width', () => {
    const word = 'a'.repeat(25)
    const out = renderText(
      [{ role: 'user', ts: null, parts: [{ kind: 'text', text: word }] }],
      { width: 10 },
    )
    const lines = out.split('\n').slice(1)
    expect(lines.length).toBe(3)
    expect(lines.every((line) => line.length <= 10)).toBe(true)
    expect(lines.join('')).toBe(word)
  })

  it('keeps existing newlines', () => {
    const out = renderText([
      { role: 'user', ts: null, parts: [{ kind: 'text', text: 'first\nsecond' }] },
    ])
    const lines = out.split('\n')
    expect(lines[1]).toBe('first')
    expect(lines[2]).toBe('second')
  })

  it('renders a thinking part with its character count', () => {
    const out = renderText([
      { role: 'assistant', ts: null, parts: [{ kind: 'thinking', text: 'abcd' }] },
    ])
    expect(out).toContain('thinking (4 chars)')
  })

  it('renders a successful tool call', () => {
    const out = renderText([
      {
        role: 'assistant',
        ts: null,
        parts: [{ kind: 'tool', name: 'read', summary: 'file.ts', input: '', output: '', state: 'ok' }],
      },
    ])
    expect(out).toContain('* read: file.ts [ok]')
  })

  it('renders a pending tool call', () => {
    const out = renderText([
      {
        role: 'assistant',
        ts: null,
        parts: [{ kind: 'tool', name: 'read', summary: 'x', input: '', output: '', state: 'pending' }],
      },
    ])
    expect(out).toContain('* read: x [pending]')
  })

  it('renders at most six output lines for an errored tool', () => {
    const output = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].join('\n')
    const out = renderText([
      {
        role: 'assistant',
        ts: null,
        parts: [{ kind: 'tool', name: 'run', summary: 'cmd', input: '', output, error: true }],
      },
    ])
    expect(out).toContain('* run: cmd [error]')
    const indented = out.split('\n').filter((line) => line.startsWith('  '))
    expect(indented.length).toBe(6)
    expect(out).not.toContain('seven')
  })

  it('renders a notice', () => {
    const out = renderText([
      { role: 'user', ts: null, parts: [{ kind: 'notice', text: 'hello' }] },
    ])
    expect(out).toContain('-- hello --')
  })

  it('renders a compact part', () => {
    const out = renderText([
      { role: 'assistant', ts: null, parts: [{ kind: 'compact', text: 'summary' }] },
    ])
    expect(out).toContain('== compacted ==')
  })

  it('renders a shell command with stdout and stderr', () => {
    const out = renderText([
      {
        role: 'user',
        ts: null,
        parts: [{ kind: 'shell', command: 'ls', stdout: 'a.txt', stderr: 'warn' }],
      },
    ])
    expect(out).toContain('$ ls')
    expect(out).toContain('  a.txt')
    expect(out).toContain('  warn')
  })

  it('renders an image part', () => {
    const out = renderText([
      { role: 'user', ts: null, parts: [{ kind: 'image', media_type: 'image/png', ref: 'r' }] },
    ])
    expect(out).toContain('[image]')
  })

  it('renders a skill part', () => {
    const out = renderText([
      {
        role: 'assistant',
        ts: null,
        parts: [{ kind: 'skill', skill: { name: 'deploy', evidence: 'invocation', status: 'loaded' } }],
      },
    ])
    expect(out).toContain('+ skill deploy (loaded)')
  })

  it('strips ANSI escapes and control characters', () => {
    const out = renderText([
      { role: 'user', ts: null, parts: [{ kind: 'text', text: 'a\u001b[31mb\u0007c' }] },
    ])
    expect(out).toContain('abc')
    expect(out).not.toContain('\u001b')
    expect(out).not.toContain('\u0007')
  })

  it('emits no escapes when color is false', () => {
    const out = renderText(
      [
        {
          role: 'assistant',
          ts: null,
          parts: [
            { kind: 'thinking', text: 'x' },
            { kind: 'tool', name: 'n', summary: 's', input: '', output: '', error: true },
          ],
        },
      ],
      { color: false },
    )
    expect(out.includes('\u001b')).toBe(false)
  })

  it('uses only SGR escapes when color is true', () => {
    const out = renderText(
      [{ role: 'user', ts: null, parts: [{ kind: 'text', text: 'hi' }] }],
      { color: true },
    )
    expect(out).toContain('\u001b[1m')
    const stripped = out.replace(/\u001b\[\d+m/g, '')
    expect(stripped.includes('\u001b')).toBe(false)
  })

  it('keeps only the last N turns with tail', () => {
    const turns: ConversationTurn[] = [
      { role: 'user', ts: null, parts: [{ kind: 'text', text: 'first' }] },
      { role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'second' }] },
      { role: 'user', ts: null, parts: [{ kind: 'text', text: 'third' }] },
    ]
    const out = renderText(turns, { tail: 2 })
    expect(out).not.toContain('first')
    expect(out).toContain('second')
    expect(out).toContain('third')
  })

  it('prefixes failed text with a bang', () => {
    const out = renderText([
      { role: 'assistant', ts: null, parts: [{ kind: 'text', text: 'Error: boom', failed: true }] },
    ])
    expect(out.split('\n')[1]).toBe('! Error: boom')
  })
})
