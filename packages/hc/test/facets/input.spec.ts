import { HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcInput } from '../../src/facets/input.ts'
import { HcFinished, HcNotFound, HcPortError, HcUnavailable } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

describe('createHcInput', () => {
  describe('keys', () => {
    it('sends terminal.keys without caller when omitted and maps result', async () => {
      const { connection, script } = scripted(() => ({ turn: 3, status: 'working' }))
      const input = createHcInput(connection)

      const result = await input.keys('t7', ['ctrl+c', 'enter'])

      expect(script.calls).toEqual([
        { method: 'terminal.keys', params: { terminal: 't7', keys: ['ctrl+c', 'enter'] } },
      ])
      expect(result).toEqual({ turn: 3, status: 'working' })
    })

    it('includes caller when provided in options and omits null status from result', async () => {
      const { connection, script } = scripted(() => ({ turn: 5, status: null }))
      const input = createHcInput(connection, { caller: 'floor:m1' })

      const result = await input.keys('nas/t2', ['up', 'tab'])

      expect(script.calls).toEqual([
        { method: 'terminal.keys', params: { terminal: 'nas/t2', keys: ['up', 'tab'], caller: 'floor:m1' } },
      ])
      expect(result).toEqual({ turn: 5 })
      expect('status' in result).toBe(false)
    })

    it('omits undefined status from result', async () => {
      const { connection } = scripted(() => ({ turn: 1 }))
      const input = createHcInput(connection)

      const result = await input.keys('t1', ['esc'])

      expect(result).toEqual({ turn: 1 })
      expect('status' in result).toBe(false)
    })

    it('refuses an empty keys array locally without calling connection.call', async () => {
      const { connection, script } = scripted(() => ({ turn: 1 }))
      const input = createHcInput(connection, { caller: 'floor:m1' })

      const error = await input.keys('t7', []).catch((e: unknown) => e)

      expect(script.calls).toEqual([])
      expect(error).toBeInstanceOf(HcPortError)
      expect(error).toMatchObject({ kind: 'invalid_params', method: 'terminal.keys' })
    })
  })

  describe('interrupt', () => {
    it('sends terminal.interrupt without timeout or caller even when options.caller is set', async () => {
      const { connection, script } = scripted(() => ({ key: 'esc', outcome: 'stopped' }))
      const input = createHcInput(connection, { caller: 'floor:m1' })

      const result = await input.interrupt('t7')

      expect(script.calls).toEqual([
        { method: 'terminal.interrupt', params: { terminal: 't7' } },
      ])
      expect(script.calls[0]?.params).not.toHaveProperty('caller')
      expect(result).toEqual({ key: 'esc', outcome: 'stopped' })
    })

    it('sends timeout when timeoutS is provided and maps outcome', async () => {
      const { connection, script } = scripted(() => ({ key: 'ctrl+c', outcome: 'still_working' }))
      const input = createHcInput(connection, { caller: 'floor:m1' })

      const result = await input.interrupt('nas/t3', 2.5)

      expect(script.calls).toEqual([
        { method: 'terminal.interrupt', params: { terminal: 'nas/t3', timeout: 2.5 } },
      ])
      expect(script.calls[0]?.params).not.toHaveProperty('caller')
      expect(result).toEqual({ key: 'ctrl+c', outcome: 'still_working' })
    })
  })

  describe('error mapping', () => {
    it('maps finished and not_found to HcFinished and HcNotFound', async () => {
      const { connection } = scripted((method) => {
        if (method === 'terminal.keys') return new HcReplyError('finished', 'terminal has ended')
        return new HcReplyError('not_found', 'no such terminal')
      })
      const input = createHcInput(connection)

      const keysErr = await input.keys('t1', ['enter']).catch((e: unknown) => e)
      expect(keysErr).toBeInstanceOf(HcFinished)
      expect(keysErr).toMatchObject({ kind: 'finished', method: 'terminal.keys' })

      const intErr = await input.interrupt('t1').catch((e: unknown) => e)
      expect(intErr).toBeInstanceOf(HcNotFound)
      expect(intErr).toMatchObject({ kind: 'not_found', method: 'terminal.interrupt' })
    })

    it('maps unavailable, machine_unknown, and invalid_params to typed port errors', async () => {
      const { connection } = scripted((_method, params) => {
        if (params?.['terminal'] === 'unavail') return new HcReplyError('unavailable', 'recovering')
        if (params?.['terminal'] === 'badhost/t1') return new HcReplyError('machine_unknown', 'unknown machine')
        return new HcReplyError('invalid_params', 'bad key')
      })
      const input = createHcInput(connection)

      await expect(input.interrupt('unavail')).rejects.toBeInstanceOf(HcUnavailable)
      await expect(input.keys('badhost/t1', ['enter'])).rejects.toMatchObject({
        kind: 'machine_unknown',
        method: 'terminal.keys',
      })
      const invalidErr = await input.keys('t1', ['hyper+q']).catch((e: unknown) => e)
      expect(invalidErr).toBeInstanceOf(HcPortError)
      expect(invalidErr).toMatchObject({ kind: 'invalid_params', method: 'terminal.keys' })
    })

    it('respects the compatibility gate on both methods', async () => {
      const gateError = new HcPortError('incompatible', 'too old')
      const { connection, script } = scripted(() => ({ turn: 1 }))
      const input = createHcInput(connection, { gate: () => gateError })

      await expect(input.keys('t1', ['enter'])).rejects.toBe(gateError)
      await expect(input.interrupt('t1')).rejects.toBe(gateError)
      expect(script.calls).toEqual([])
    })
  })
})
