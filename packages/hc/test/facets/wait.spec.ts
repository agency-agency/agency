import { HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcWaits, waitFullOf } from '../../src/facets/wait.ts'
import { HcPortError } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

const BASE_WAIT = {
  terminal: 't1',
  ended: true,
  reason: 'status',
  status: 'done',
  exit_code: null,
  signal: null,
  turn: 3,
  children: [],
  from: null,
}

describe('waitFullOf', () => {
  it('maps all fields including children and from', () => {
    const child = { terminal: 't2', ended: true, reason: 'exit', exit_code: 0, signal: null, status: null, turn: 1, children: [], from: null }
    const result = waitFullOf({ terminal: 't1', ended: true, reason: 'status', status: 'done', exit_code: null, signal: null, turn: 3, children: [child], from: 'sender' })
    expect(result).toEqual({
      terminal: 't1', ended: true, reason: 'status', status: 'done', exit_code: null, signal: null, turn: 3,
      children: [{ terminal: 't2', ended: true, reason: 'exit', exit_code: 0, signal: null, status: null, turn: 1, children: [], from: null }],
      from: 'sender',
    })
  })

  it('defaults optional fields to null and empty array', () => {
    const result = waitFullOf({ terminal: 't1', ended: false, reason: 'timeout', turn: 0, children: [] })
    expect(result.status).toBeNull()
    expect(result.exit_code).toBeNull()
    expect(result.signal).toBeNull()
    expect(result.children).toEqual([])
    expect(result.from).toBeNull()
  })

  it('recursively maps nested children', () => {
    const grandchild = { terminal: 't3', ended: true, reason: 'exit', turn: 1, children: [], from: 'g' }
    const child = { terminal: 't2', ended: true, reason: 'children', turn: 2, children: [grandchild] }
    const result = waitFullOf({ terminal: 't1', ended: true, reason: 'children', turn: 5, children: [child] })
    expect(result.children[0]?.children[0]?.from).toBe('g')
    expect(result.children[0]?.children[0]?.terminal).toBe('t3')
  })
})

describe('createHcWaits', () => {
  describe('wait', () => {
    it('calls terminal.wait with terminal and returns waitFullOf result', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      const result = await waits.wait('t1')
      expect(script.calls).toEqual([{ method: 'terminal.wait', params: { terminal: 't1' } }])
      expect(result).toEqual(BASE_WAIT)
    })

    it('includes timeoutS as timeout when provided', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      await waits.wait('t1', { timeoutS: 30 })
      expect(script.calls[0]?.params).toMatchObject({ terminal: 't1', timeout: 30 })
    })

    it('includes output when provided', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      await waits.wait('t1', { output: 'done' })
      expect(script.calls[0]?.params).toMatchObject({ terminal: 't1', output: 'done' })
    })

    it('includes both timeoutS and output when both provided', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection, { caller: 'agency:test' })
      await waits.wait('t1', { timeoutS: 60, output: 'ready' })
      expect(script.calls[0]?.params).toEqual({ terminal: 't1', caller: 'agency:test', timeout: 60, output: 'ready' })
    })

    it('returns ended:false with from:null and children:[] on timeout check-in', async () => {
      const { connection } = scripted(() => ({
        terminal: 't1', ended: false, reason: 'timeout', turn: 2, children: [],
      }))
      const waits = createHcWaits(connection)
      const result = await waits.wait('t1', { timeoutS: 5 })
      expect(result.ended).toBe(false)
      expect(result.reason).toBe('timeout')
      expect(result.from).toBeNull()
      expect(result.children).toEqual([])
    })

    it('includes caller from options', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection, { caller: 'floor:m1' })
      await waits.wait('t1')
      expect(script.calls[0]?.params).toMatchObject({ caller: 'floor:m1' })
    })

    it('omits timeout and output when not provided', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      await waits.wait('t1')
      expect(script.calls[0]?.params).not.toHaveProperty('timeout')
      expect(script.calls[0]?.params).not.toHaveProperty('output')
    })
  })

  describe('children', () => {
    it('calls terminal.wait with children:any and parent terminal', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      await waits.children('t1', 'any')
      expect(script.calls[0]?.params).toEqual({ children: 'any', terminal: 't1' })
    })

    it('calls terminal.wait with children:all and no terminal when parent is undefined', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      await waits.children(undefined, 'all')
      expect(script.calls[0]?.params).toEqual({ children: 'all' })
      expect(script.calls[0]?.params).not.toHaveProperty('terminal')
    })

    it('includes timeoutS as timeout when provided', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      await waits.children('t1', 'all', 45)
      expect(script.calls[0]?.params).toMatchObject({ children: 'all', terminal: 't1', timeout: 45 })
    })

    it('includes caller from options', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection, { caller: 'agency:a' })
      await waits.children('t1', 'any')
      expect(script.calls[0]?.params).toMatchObject({ caller: 'agency:a' })
    })

    it('recursively maps children and from in the result', async () => {
      const childWait = { terminal: 't2', ended: true, reason: 'exit', turn: 1, children: [], from: 'sender' }
      const parentWait = { terminal: 't1', ended: true, reason: 'children', turn: 2, children: [childWait] }
      const { connection } = scripted(() => parentWait)
      const waits = createHcWaits(connection)
      const result = await waits.children('t1', 'any')
      expect(result.children).toHaveLength(1)
      expect(result.children[0]?.terminal).toBe('t2')
      expect(result.children[0]?.from).toBe('sender')
    })

    it('omits timeout when not provided', async () => {
      const { connection, script } = scripted(() => BASE_WAIT)
      const waits = createHcWaits(connection)
      await waits.children('t1', 'any')
      expect(script.calls[0]?.params).not.toHaveProperty('timeout')
    })
  })

  describe('screen', () => {
    it('calls terminal.read with terminal and returns full result', async () => {
      const { connection, script } = scripted(() => ({ text: 'hello', complete: true, how: 'screen' }))
      const waits = createHcWaits(connection)
      const result = await waits.screen('t1')
      expect(script.calls[0]?.params).toEqual({ terminal: 't1' })
      expect(result).toEqual({ text: 'hello', complete: true, how: 'screen' })
    })

    it('includes lines when provided', async () => {
      const { connection, script } = scripted(() => ({ text: 'line1\nhello', complete: false, how: 'partial' }))
      const waits = createHcWaits(connection)
      await waits.screen('t1', 10)
      expect(script.calls[0]?.params).toMatchObject({ terminal: 't1', lines: 10 })
    })

    it('includes why when present in result', async () => {
      const { connection } = scripted(() => ({ text: 'output', complete: false, how: 'partial', why: 'still running' }))
      const waits = createHcWaits(connection)
      const result = await waits.screen('t1')
      expect(result.why).toBe('still running')
    })

    it('omits why when null', async () => {
      const { connection } = scripted(() => ({ text: 'output', complete: true, how: 'screen', why: null }))
      const waits = createHcWaits(connection)
      const result = await waits.screen('t1')
      expect(result).not.toHaveProperty('why')
    })

    it('omits why when undefined', async () => {
      const { connection } = scripted(() => ({ text: 'output', complete: true, how: 'screen' }))
      const waits = createHcWaits(connection)
      const result = await waits.screen('t1')
      expect(result).not.toHaveProperty('why')
    })

    it('includes caller from options', async () => {
      const { connection, script } = scripted(() => ({ text: '', complete: true, how: 'screen' }))
      const waits = createHcWaits(connection, { caller: 'floor:m1' })
      await waits.screen('t1')
      expect(script.calls[0]?.params).toMatchObject({ caller: 'floor:m1' })
    })

    it('omits lines when not provided', async () => {
      const { connection, script } = scripted(() => ({ text: '', complete: true, how: 'screen' }))
      const waits = createHcWaits(connection)
      await waits.screen('t1')
      expect(script.calls[0]?.params).not.toHaveProperty('lines')
    })
  })

  describe('errors', () => {
    it('surfaces needs_target error from terminal.wait as HcPortError with kind needs_target', async () => {
      const { connection } = scripted(() => new HcReplyError('needs_target', 'no target set', {}))
      const waits = createHcWaits(connection)
      const error = await waits.wait('t1').catch((e: unknown) => e)
      expect(error).toBeInstanceOf(HcPortError)
      expect((error as HcPortError).kind).toBe('needs_target')
    })
  })
})
