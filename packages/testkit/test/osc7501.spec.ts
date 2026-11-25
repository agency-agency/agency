import { describe, expect, it } from 'vitest'
import {
  LIMITS,
  Osc7501Error,
  PROBE,
  encodeReport,
  parseSequences,
  reportBody,
  validateBody,
  type Osc7501Report,
} from '../src/osc7501.ts'

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
const ok = (report: Osc7501Report) => expect(() => reportBody(report)).not.toThrow()
const refused = (report: Osc7501Report) => expect(() => reportBody(report)).toThrow(Osc7501Error)

describe('encodeReport', () => {
  it('writes the escape sequence with either terminator', () => {
    expect(encodeReport({ state: 'working', app: 'fake-worker' })).toBe('\x1b]7501;state=working:app=fake-worker\x1b\\')
    expect(encodeReport({ state: 'idle' }, 'bel')).toBe('\x1b]7501;state=idle\x07')
    expect(PROBE).toBe('\x1b]7501;?\x1b\\')
  })

  it('orders the keys and base64-encodes title and msg', () => {
    const body = reportBody({
      state: 'blocked', kind: 'permission', progress: 42, id: 'tf/plan', app: 'terraform', title: 'Plan',
      msg: 'Apply 3 to add, 1 to change, 0 to destroy?',
    })
    expect(body).toBe('state=blocked:id=tf/plan:kind=permission:progress=42:app=terraform:title=UGxhbg=='
      + ':msg=QXBwbHkgMyB0byBhZGQsIDEgdG8gY2hhbmdlLCAwIHRvIGRlc3Ryb3k/')
  })

  it('accepts every limit at its edge and refuses one byte past it', () => {
    ok({ state: 'idle', app: 'a'.repeat(LIMITS.appBytes) })
    refused({ state: 'idle', app: 'a'.repeat(LIMITS.appBytes + 1) })
    ok({ state: 'idle', id: Array(LIMITS.idDepth).fill('s').join('/') })
    refused({ state: 'idle', id: Array(LIMITS.idDepth + 1).fill('s').join('/') })
    ok({ state: 'idle', id: 'a'.repeat(LIMITS.idSegmentBytes) })
    refused({ state: 'idle', id: 'a'.repeat(LIMITS.idSegmentBytes + 1) })
    const id128 = [...Array(3).fill('a'.repeat(31)), 'a'.repeat(32)].join('/')
    expect(id128).toHaveLength(LIMITS.idBytes)
    ok({ state: 'idle', id: id128 })
    refused({ state: 'idle', id: Array(4).fill('a'.repeat(32)).join('/') })
    ok({ state: 'idle', title: 'a'.repeat(LIMITS.titleBytes) })
    refused({ state: 'idle', title: 'a'.repeat(LIMITS.titleBytes + 1) })
    ok({ state: 'idle', msg: 'a'.repeat(LIMITS.msgBytes) })
    refused({ state: 'idle', msg: 'a'.repeat(LIMITS.msgBytes + 1) })
  })

  it('refuses text, progress, kind, id and app that a terminal would discard', () => {
    refused({ state: 'idle', msg: 'a\nb' })
    refused({ state: 'idle', title: 'a\u0085b' })
    ok({ state: 'working', progress: 0 })
    ok({ state: 'blocked', progress: 100 })
    for (const progress of [-1, 101, 1.5]) refused({ state: 'working', progress })
    refused({ state: 'done', progress: 10 })
    refused({ state: 'working', kind: 'question' })
    refused({ state: 'idle', id: 'a//b' })
    refused({ state: 'idle', app: 'bad name' })
    refused({ state: 'finished' as never })
  })

  it('writes only bodies the parser keeps, with the same state', () => {
    const reports: Osc7501Report[] = [
      { state: 'idle', app: 'fake-worker' },
      { state: 'working', progress: 40, id: 'run/1' },
      { state: 'blocked', kind: 'question', msg: 'proceed? (yes/no)' },
      { state: 'done', title: 'All done' },
      { state: 'error' },
      { state: 'clear', id: 'run' },
      { state: 'idle', msg: 'a'.repeat(LIMITS.msgBytes), title: 'b'.repeat(LIMITS.titleBytes) },
    ]
    for (const report of reports) expect(validateBody(reportBody(report))).toEqual({ ok: true, state: report.state })
  })
})

describe('validateBody', () => {
  it('discards what Ghostty discards', () => {
    const refusedBodies = [
      'app=x',
      'state=finished',
      `state=idle:${'a'.repeat(LIMITS.keyBytes + 1)}=1`,
      `state=idle:app=${'a'.repeat(LIMITS.appBytes + 1)}:app=ok`,
      'state=idle:id=a//b',
      'state=idle:title=QQ=Q',
      `state=idle:title=${b64('a\nb')}`,
      `state=idle:msg=${'a'.repeat(LIMITS.bodyBytes)}`,
    ]
    for (const body of refusedBodies) expect(validateBody(body).ok, body).toBe(false)
  })

  it('keeps what Ghostty keeps', () => {
    expect(validateBody(`state=idle:${'a'.repeat(LIMITS.keyBytes)}=1`)).toEqual({ ok: true, state: 'idle' })
    expect(validateBody('state=working:color=blue')).toEqual({ ok: true, state: 'working' })
    expect(validateBody('state=idle:app=bad app')).toEqual({ ok: true, state: 'idle' })
    expect(validateBody('state=idle:state=done')).toEqual({ ok: true, state: 'done' })
  })
})

describe('parseSequences', () => {
  it('finds every body with either terminator', () => {
    expect(parseSequences('x\x1b]7501;state=working\x1b\\y\x1b]7501;state=done\x07z')).toEqual(['state=working', 'state=done'])
    expect(parseSequences('no reports here')).toEqual([])
  })
})
