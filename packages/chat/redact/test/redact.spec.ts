import { describe, expect, it } from 'vitest'
import {
  FORBIDDEN_DIRS,
  KEPT_KEYS,
  outPathRefusal,
  redactJsonl,
  redactString,
  redactValue,
} from '../src/index.ts'

function assertShape(original: unknown, redacted: unknown): void {
  if (Array.isArray(original)) {
    expect(Array.isArray(redacted)).toBe(true)
    const list = redacted as unknown[]
    expect(list.length).toBe(original.length)
    original.forEach((item, index) => assertShape(item, list[index]))
    return
  }
  if (original !== null && typeof original === 'object') {
    expect(redacted !== null && typeof redacted === 'object' && !Array.isArray(redacted)).toBe(true)
    const originalEntries = Object.entries(original as Record<string, unknown>)
    const redactedEntries = Object.entries(redacted as Record<string, unknown>)
    expect(redactedEntries.map(([key]) => key)).toEqual(originalEntries.map(([key]) => key))
    originalEntries.forEach(([, value], index) => assertShape(value, redactedEntries[index]?.[1]))
    return
  }
  if (typeof original === 'string') {
    expect(typeof redacted).toBe('string')
    expect((redacted as string).length).toBe(original.length)
    return
  }
  expect(redacted).toBe(original)
}

describe('redactJsonl', () => {
  it('keeps the same line count including a trailing newline', () => {
    const text = '{"type":"message","text":"list the files"}\n{"type":"message","text":"done"}\n'
    const out = redactJsonl(text, { seed: 'seed-lines' })
    expect(out.split('\n').length).toBe(text.split('\n').length)
    expect(out.endsWith('\n')).toBe(true)
    expect(out.trimEnd().split('\n').length).toBe(2)
  })

  it('keeps nested keys, key order, array lengths, numbers, booleans and nulls', () => {
    const input = {
      type: 'message',
      count: 3,
      ok: true,
      missing: null,
      items: [{ name: 'list the files' }, 'done', 7, false],
      nested: { role: 'user', text: 'hello there', deep: { kind: 'tool', list: [1, 2, 3] } },
    }
    const redacted = redactValue(input, 'seed-shape', new Set<string>(KEPT_KEYS))
    assertShape(input, redacted)
  })

  it('gives every redacted string the same length as its original', () => {
    const input = { text: 'list the files', other: 'a', more: 'the quick brown fox' }
    const redacted = redactValue(input, 'seed-length', new Set<string>()) as Record<string, string>
    for (const [key, value] of Object.entries(input)) {
      expect(redacted[key]?.length).toBe(value.length)
    }
  })

  it('turns whitespace into spaces and every other character into a-z', () => {
    const input = 'list the files\nnow\tdone'
    const out = redactString(input, 'seed-space')
    expect(out.length).toBe(input.length)
    for (let index = 0; index < input.length; index += 1) {
      if (/\s/.test(input.charAt(index))) expect(out.charAt(index)).toBe(' ')
      else expect(out.charAt(index)).toMatch(/^[a-z]$/)
    }
  })

  it('is deterministic for the same seed', () => {
    const text = '{"type":"message","text":"list the files"}\n'
    expect(redactJsonl(text, { seed: 'seed-same' })).toBe(redactJsonl(text, { seed: 'seed-same' }))
  })

  it('differs for a different seed', () => {
    const text = '{"type":"message","text":"list the files"}\n'
    expect(redactJsonl(text, { seed: 'seed-one' })).not.toBe(redactJsonl(text, { seed: 'seed-two' }))
  })

  it('gives equal input strings in different places equal placeholders', () => {
    const redacted = redactValue({ first: 'list the files', second: 'list the files' }, 'seed-equal', new Set<string>()) as Record<string, string>
    expect(redacted['first']).toBe(redacted['second'])
    expect(redacted['first']).not.toBe('list the files')
  })

  it('keeps the string value of every KEPT_KEYS key', () => {
    const input: Record<string, string> = {}
    for (const key of KEPT_KEYS) input[key] = `value for ${key}`
    const redacted = redactValue(input, 'seed-kept', new Set<string>(KEPT_KEYS)) as Record<string, string>
    for (const key of KEPT_KEYS) expect(redacted[key]).toBe(input[key])
  })

  it('keeps a string under a keepKeys entry', () => {
    const text = '{"custom":"keep me","other":"hide me"}\n'
    const out = redactJsonl(text, { seed: 'seed-custom', keepKeys: ['custom'] })
    const parsed = JSON.parse(out.trimEnd()) as Record<string, string>
    expect(parsed['custom']).toBe('keep me')
    expect(parsed['other']).not.toBe('hide me')
    expect(parsed['other']?.length).toBe('hide me'.length)
  })

  it('keeps the strings of an array under a kept key', () => {
    const input = { name: ['list the files', 'done'], other: ['hide me'] }
    const redacted = redactValue(input, 'seed-array', new Set(['name'])) as Record<string, string[]>
    expect(redacted['name']).toEqual(['list the files', 'done'])
    expect(redacted['other']?.[0]).not.toBe('hide me')
  })

  it('keeps the UUID shape and changes the digits', () => {
    const uuid = '123e4567-e89b-12d3-a456-426614174000'
    const out = redactString(uuid, 'seed-uuid')
    expect(out).not.toBe(uuid)
    expect(out).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(out.length).toBe(uuid.length)
    for (const position of [8, 13, 18, 23]) expect(out.charAt(position)).toBe('-')
  })

  it('turns an invalid JSON line into "unparsed"', () => {
    expect(redactJsonl('not json at all\n', { seed: 'seed-bad' })).toBe('"unparsed"\n')
  })

  it('leaves an empty line empty', () => {
    const out = redactJsonl('{"type":"message"}\n\n', { seed: 'seed-empty' })
    const lines = out.split('\n')
    expect(lines[1]).toBe('')
    expect(lines.length).toBe(3)
  })

  it('keeps the carriage return on CRLF lines', () => {
    const out = redactJsonl('{"type":"message","text":"done"}\r\n', { seed: 'seed-crlf' })
    expect(out.endsWith('\r\n')).toBe(true)
    expect(out.split('\n')[0]?.endsWith('\r')).toBe(true)
  })

  it('throws for an empty seed', () => {
    expect(() => redactJsonl('{"type":"message"}\n', { seed: '' })).toThrow()
  })
})

describe('outPathRefusal', () => {
  it('refuses an output path that is the same as the input', () => {
    expect(outPathRefusal('/tmp/data/in.jsonl', '/tmp/data/in.jsonl')).toContain('same as the input')
    expect(outPathRefusal('/tmp/data/in.jsonl', '/tmp/data/./in.jsonl')).toContain('same as the input')
    expect(outPathRefusal('data/in.jsonl', './data/in.jsonl')).toContain('same as the input')
  })

  it('refuses an output path under each forbidden harness directory', () => {
    for (const dir of FORBIDDEN_DIRS) {
      expect(outPathRefusal('/tmp/data/in.jsonl', `/tmp/data/${dir}/out.jsonl`)).toContain('harness store')
    }
  })

  it('accepts an ordinary output path', () => {
    expect(outPathRefusal('/tmp/data/in.jsonl', '/tmp/data/out.jsonl')).toBeNull()
  })
})

describe('hostile keys', () => {
  it('keeps a __proto__ key as an ordinary key and never touches a prototype', () => {
    const out = redactJsonl('{"__proto__":{"polluted":"yes"},"a":"b"}', { seed: 'seed-proto' })
    const parsed = JSON.parse(out) as Record<string, unknown>
    expect(Object.keys(parsed)).toEqual(['__proto__', 'a'])
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(out).toContain('"__proto__":{"polluted":"yes"}'.slice(0, 13))
  })
})
