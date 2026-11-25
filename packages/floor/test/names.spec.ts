// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/dshd-names.spec.ts
// Changed: cases for the 32-character hc rule, the cut and the fallback.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isValidName, isIdShaped, workerName } from '../src/executor/names.ts'

const TICKET = 'abcdef0123456789abcdef0123456789'

describe('isIdShaped', () => {
  it('accepts ids and refuses everything else', () => {
    for (const name of ['t1', 't9', 't10', 't1b', 't9z', 't100', 't65jk', 't9zzzzzzzzzz']) {
      expect(isIdShaped(name)).toBe(true)
    }
    for (const name of ['t', 't0', 't01', 'tb', 't1l', 't1a', 'T1', 't1B', 'x1', 'tmp', 't3po', 'fl-t1-a1']) {
      expect(isIdShaped(name)).toBe(false)
    }
  })
})

describe('isValidName', () => {
  it('applies hc check_name', () => {
    for (const name of ['a', '0', 'fl-x-a1', 'a.b_c-d', 'a'.repeat(32)]) {
      expect(isValidName(name)).toBe(true)
    }
    for (const name of ['', '-a', '.a', 'A', 'a b', 'a/b', 'a'.repeat(33), 't7', 't1b']) {
      expect(isValidName(name)).toBe(false)
    }
  })
})

describe('workerName', () => {
  it('prefers fl-<execution name>-a<k>', () => {
    expect(workerName('nightly-digest', TICKET, 1)).toBe('fl-nightly-digest-a1')
    expect(workerName('nightly-digest', TICKET, 2)).toBe('fl-nightly-digest-a2')
    expect(workerName('nightly-digest', TICKET, 1)).toBe(workerName('nightly-digest', TICKET, 1))
  })

  it('cuts a long execution name but keeps the ticket and assignment', () => {
    const name = workerName('nightly-sweep-of-logs-0123456789ab', TICKET, 1)
    expect(name.length).toBeLessThanOrEqual(32)
    expect(name.startsWith('fl-nightly')).toBe(true)
    expect(name.endsWith('-abcdef01-a1')).toBe(true)
    expect(name.includes('--')).toBe(false)
    const big = workerName('nightly-sweep-of-logs-0123456789ab', TICKET, 999)
    expect(big.length).toBeLessThanOrEqual(32)
    expect(big.endsWith('-abcdef01-a999')).toBe(true)
  })

  it('falls back to fl-<ticket12>-a<k> when the execution name is absent or unusable', () => {
    const fallback = 'fl-abcdef012345-a3'
    for (const executionName of [undefined, '', 'Nightly-Digest', 'nightly digest', '-lead', 'a/b']) {
      expect(workerName(executionName, TICKET, 3)).toBe(fallback)
    }
  })

  it('sanitises ticket ids for the fallback', () => {
    const name = workerName(undefined, 'ABC_def-123:xyz...', 3)
    expect(name.slice(3)).toMatch(/^[a-z0-9-]+$/)
  })

  it('refuses a bad assignment number or an unusable ticket id', () => {
    for (const k of [0, -1, 1.5, NaN]) {
      expect(() => workerName('fix', TICKET, k)).toThrow(RangeError)
    }
    expect(() => workerName(undefined, '___', 1)).toThrow(RangeError)
  })

  it('gives every Assignment a distinct valid name within 32 characters', () => {
    const executionNames = [
      'fix',
      'nightly-digest',
      'fix-regression',
      'nightly-sweep-of-logs',
      'a',
      'abcdefghijklmnopq-rstuvwxy-zabcd',
      undefined,
    ]
    const names = new Set<string>()
    let count = 0
    for (let n = 0; n < 300; n++) {
      const ticketId = createHash('sha256').update(String(n)).digest('hex').slice(0, 32)
      // As the executor makes them: the words plus the first 12 characters of the ticket id.
      const words = executionNames[n % 7]
      const executionName = words === undefined ? undefined : `${words}-${ticketId.slice(0, 12)}`
      for (let k = 1; k <= 12; k++) {
        const name = workerName(executionName, ticketId, k)
        expect(isValidName(name)).toBe(true)
        expect(name.length).toBeLessThanOrEqual(32)
        expect(isIdShaped(name)).toBe(false)
        expect(name.endsWith(`-a${k}`)).toBe(true)
        names.add(name)
        count++
      }
    }
    expect(names.size).toBe(count)
  })
})
