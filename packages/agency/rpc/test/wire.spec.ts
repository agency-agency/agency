import { describe, expect, it } from 'vitest'

import { AgencyError } from '@agency/error'
import { ControlError, ERROR_KINDS, LineReader, encodeLine, exitCode, parseLine } from '../src/index.ts'

describe('wire', () => {
  it('parses requests, notifications and responses', () => {
    expect(parseLine('{"jsonrpc":"2.0","id":1,"method":"status"}')).toEqual({
      type: 'request',
      message: { jsonrpc: '2.0', id: 1, method: 'status' },
    })
    expect(parseLine('{"jsonrpc":"2.0","method":"events.watch","params":{"seq":3}}')).toEqual({
      type: 'notification',
      message: { jsonrpc: '2.0', method: 'events.watch', params: { seq: 3 } },
    })
    expect(parseLine('{"jsonrpc":"2.0","id":"a","result":null}')).toMatchObject({ type: 'response' })
    expect(parseLine('{"jsonrpc":"2.0","id":2,"method":"x","params":null}')).toEqual({
      type: 'request',
      message: { jsonrpc: '2.0', id: 2, method: 'x' },
    })
  })

  it('answers malformed input with a kind', () => {
    expect(parseLine('nope')).toMatchObject({ type: 'invalid', id: null, error: { kind: 'invalid_params', rpcCode: -32700 } })
    expect(parseLine('{"id":4,"method":"x"}')).toMatchObject({ type: 'invalid', id: 4, error: { rpcCode: -32600 } })
    expect(parseLine('{"jsonrpc":"2.0","id":4,"method":"x","params":3}')).toMatchObject({ type: 'invalid', id: 4 })
    expect(parseLine('{"jsonrpc":"2.0","id":{},"method":"x"}')).toMatchObject({ type: 'invalid', id: null })
  })

  it('ControlError round-trips through the wire with kind, hint and data', () => {
    const error = new ControlError('conflict', 'taken', { hint: 'pick another', data: { by: 'w1' } })
    expect(error.toJSON()).toEqual({ code: -32000, message: 'taken', data: { kind: 'conflict', hint: 'pick another', by: 'w1' } })
    const back = ControlError.fromWire(JSON.parse(JSON.stringify(error.toJSON())))
    expect(back).toMatchObject({ kind: 'conflict', hint: 'pick another', data: { by: 'w1' }, rpcCode: -32000, uncertain: false })
    expect(ControlError.fromWire({ code: -32601, message: 'no' })).toMatchObject({ kind: 'not_found' })
    expect(ControlError.fromWire('junk')).toMatchObject({ kind: 'internal' })
    expect(new ControlError('invalid_params', 'x').rpcCode).toBe(-32602)
  })

  it('an uncertain error stays uncertain on the wire: the caller reads it back and does not repeat the call', () => {
    const error = new ControlError('unavailable', 'no answer', { uncertain: true, data: { hc: 'uncertain' } })
    expect(error.toJSON().data).toEqual({ kind: 'unavailable', hc: 'uncertain', uncertain: true })
    const back = ControlError.fromWire(JSON.parse(JSON.stringify(error.toJSON())))
    expect(back).toMatchObject({ kind: 'unavailable', uncertain: true, data: { hc: 'uncertain' } })
    expect(Object.hasOwn(back.data, 'uncertain')).toBe(false)
    expect(new ControlError('conflict', 'x').toJSON().data).toEqual({ kind: 'conflict' })
  })

  it('exit codes follow hc', () => {
    expect(Object.fromEntries(ERROR_KINDS.map((kind) => [kind, exitCode(kind)]))).toEqual({
      not_found: 3,
      invalid_params: 6,
      forbidden: 13,
      unavailable: 5,
      blocked: 9,
      conflict: 10,
      later: 1,
      internal: 1,
    })
    expect(exitCode('usage')).toBe(2)
    expect(exitCode(undefined)).toBe(1)
    expect(exitCode('toString')).toBe(1)
  })

  it('LineReader splits lines across chunks and counts bytes, not characters', () => {
    const lines: string[] = []
    let overflow = 0
    const reader = new LineReader({ maxBytes: 8, onLine: (l) => lines.push(l), onOverflow: (n) => (overflow = n) })
    reader.push(Buffer.from('ab'))
    reader.push(Buffer.from('c\r\n\n'))
    reader.push(Buffer.from('é€\nnext'))
    reader.push(Buffer.from('\n'))
    expect(lines).toEqual(['abc', 'é€', 'next'])
    reader.push(Buffer.from('€€€'))
    expect(overflow).toBe(9)
    reader.push(Buffer.from('\nmore\n'))
    expect(lines).toEqual(['abc', 'é€', 'next'])
  })

  it('encodeLine is one line', () => {
    const line = encodeLine({ jsonrpc: '2.0', id: 1, result: 'a\nb' })
    expect(line.endsWith('\n')).toBe(true)
    expect(line.slice(0, -1)).not.toContain('\n')
  })

  it('makes a ControlError an AgencyError: its code is its kind, the JSON-RPC number is rpcCode', () => {
    const error = new ControlError('blocked', 'wait', { rpcCode: -32000 })
    expect(error).toBeInstanceOf(AgencyError)
    expect(error).toMatchObject({ name: 'ControlError', code: 'blocked', rpcCode: -32000 })
  })
})
