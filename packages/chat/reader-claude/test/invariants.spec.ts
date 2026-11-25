// Determinism over every fixture: any byte split gives the same journal as one piece, and a JSON checkpoint taken at
// any line (or mid-line) resumes to the same journal with no transient rows left over.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonical, chunked, decode, fixture, FIXTURES, lineCuts, resumed } from './helpers.ts'

const names = [
  'claude-api-error-2.1.321.jsonl', 'claude-model-2.1.311.jsonl',
  ...readdirSync(join(FIXTURES, 'synthetic')).filter(f => f.endsWith('.jsonl')).sort().map(f => `synthetic/${f}`),
]

describe.each(names)('%s', (name) => {
  const bytes = fixture(name)
  const whole = decode(bytes)

  it('decodes with no malformed and no unknown record', () => {
    const st = whole.decoder.stats()
    expect(st.malformed).toBe(0)
    expect(Object.entries(st.byKind).filter(([, v]) => v.unknown > 0).map(([k]) => k)).toEqual([])
    expect(whole.window.transientCount()).toBe(0)
  })

  it('gives the same journal for chunked feeds as for one piece', () => {
    for (const [seed, max] of [[1, 1], [2, 7], [3, 64], [4, 4096]] as const) {
      const c = chunked(bytes, seed, max)
      expect(canonical(c.events)).toBe(canonical(whole.events))
      expect(c.transient).toBe(0)
    }
  })

  it('resumes from a checkpoint at every line and mid-line to the same journal', () => {
    const cuts = [...lineCuts(bytes), ...lineCuts(bytes).map(c => c - 5).filter(c => c > 0)]
    for (const cut of cuts) {
      const r = resumed(bytes, cut)
      expect(canonical(r.events), `cut at ${cut}`).toBe(canonical(whole.events))
      expect(r.transient).toBe(0)
      expect(r.state.consumedTo).toBeLessThanOrEqual(cut)
    }
  })
})

it('keeps a checkpoint as plain JSON of bounded size', () => {
  const r = resumed(fixture('synthetic/peers-tasks.jsonl'), lineCuts(fixture('synthetic/peers-tasks.jsonl'))[3] as number)
  expect(r.state.v).toBe(1)
  expect(JSON.stringify(r.state).length).toBeLessThan(8000)
})
