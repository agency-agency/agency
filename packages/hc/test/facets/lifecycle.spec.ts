import { HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcLifecycle, MAX_PUT_BYTES } from '../../src/facets/lifecycle.ts'
import { HcFinished, HcNotFound, HcPortError } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

/** Minimal Terminal record as hc may return it: optional fields omitted. */
const RAW_TERMINAL = {
  address: 't1',
  argv: ['sh'],
  cwd: '/tmp',
  state: 'live',
  cols: 80,
  rows: 24,
  created_ms: 1,
  screen: 'exact',
}

describe('createHcLifecycle', () => {
  it('calls terminal.keep with boolean flag and normalizes optional Terminal fields', async () => {
    const { connection, script } = scripted((_method, params) => ({
      ...RAW_TERMINAL,
      keep: params?.['keep'],
    }))
    const lifecycle = createHcLifecycle(connection, { caller: 'floor:m1' })

    const kept = await lifecycle.keep('t1', true)
    expect(kept).toEqual({
      address: 't1',
      argv: ['sh'],
      cwd: '/tmp',
      state: 'live',
      cols: 80,
      rows: 24,
      created_ms: 1,
      screen: 'exact',
      keep: true,
      exit_code: null,
      signal: null,
      labels: {},
      status: null,
      status_ms: null,
      turn: 0,
      reported: false,
    })

    const unkept = await lifecycle.keep('t1', false)
    expect(unkept.keep).toBe(false)

    expect(script.calls).toEqual([
      { method: 'terminal.keep', params: { terminal: 't1', keep: true } },
      { method: 'terminal.keep', params: { terminal: 't1', keep: false } },
    ])
  })

  it('normalizes finished Terminal fields returned by terminal.keep', async () => {
    const { connection } = scripted(() => ({
      ...RAW_TERMINAL,
      state: 'finished',
      exit_code: 0,
      signal: 15,
      turn: 4,
      reported: true,
      status: { state: 'done' },
      status_ms: 123,
      labels: { a: '1' },
      records: { r1: { state: 'idle' } },
      first_message: { sent: true },
    }))
    const lifecycle = createHcLifecycle(connection)

    const t = await lifecycle.keep('t1', true)
    expect(t).toMatchObject({
      state: 'finished',
      exit_code: 0,
      signal: 15,
      turn: 4,
      reported: true,
      status: { state: 'done' },
      status_ms: 123,
      labels: { a: '1' },
      records: { r1: { state: 'idle' } },
      first_message: { sent: true, started: null, turn: null, reason: null },
    })
  })

  it('base64-encodes Uint8Array and sliced subarrays with non-zero byteOffset in terminal.put', async () => {
    const { connection, script } = scripted(() => ({
      bytes: 5,
      path: '/tmp/put/shot.png',
    }))
    const lifecycle = createHcLifecycle(connection, { caller: 'floor:m1' })

    const backing = new Uint8Array([0x00, 0x01, 0x68, 0x65, 0x6c, 0x6c, 0x6f, 0xff])
    const slice = backing.subarray(2, 7)
    expect(slice.byteOffset).toBe(2)

    const result = await lifecycle.put('t1', 'shot.png', slice)
    expect(result).toEqual({ bytes: 5, path: '/tmp/put/shot.png' })
    expect(script.calls).toEqual([
      {
        method: 'terminal.put',
        params: {
          terminal: 't1',
          name: 'shot.png',
          data: Buffer.from('hello').toString('base64'),
        },
      },
    ])
  })

  it('allows payloads up to MAX_PUT_BYTES and refuses larger ones locally without calling connection.call', async () => {
    const { connection, script } = scripted((_method, params) => ({
      bytes: Buffer.from(String(params?.['data']), 'base64').byteLength,
      path: '/tmp/put/exact.bin',
    }))
    const lifecycle = createHcLifecycle(connection)

    const exact = new Uint8Array(MAX_PUT_BYTES)
    const ok = await lifecycle.put('t1', 'exact.bin', exact)
    expect(ok).toEqual({ bytes: MAX_PUT_BYTES, path: '/tmp/put/exact.bin' })
    expect(script.calls).toHaveLength(1)

    const tooBig = new Uint8Array(MAX_PUT_BYTES + 1)
    const err = await lifecycle.put('t1', 'big.bin', tooBig).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HcPortError)
    expect(err).toMatchObject({ kind: 'invalid_params', method: 'terminal.put' })
    expect(script.calls).toHaveLength(1)
  })

  it('maps hc errors not_found to HcNotFound and finished to HcFinished', async () => {
    const { connection } = scripted((method) => {
      if (method === 'terminal.keep') return new HcReplyError('not_found', 'no terminal t9')
      return new HcReplyError('finished', 'terminal t1 already finished')
    })
    const lifecycle = createHcLifecycle(connection)

    const notFound = await lifecycle.keep('t9', true).catch((e: unknown) => e)
    expect(notFound).toBeInstanceOf(HcNotFound)
    expect(notFound).toMatchObject({ kind: 'not_found', method: 'terminal.keep' })

    const finished = await lifecycle.put('t1', 'a.png', new Uint8Array([1, 2])).catch((e: unknown) => e)
    expect(finished).toBeInstanceOf(HcFinished)
    expect(finished).toMatchObject({ kind: 'finished', method: 'terminal.put' })
  })
})
