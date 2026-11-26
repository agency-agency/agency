import { HcError, HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { facetCall } from '../../src/facets/call.ts'
import { HcNoCore, HcNotFound, HcPortError, HcUncertain, HcUnavailable } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

describe('facetCall', () => {
  it('forwards method and params to connection.call and returns the result', async () => {
    const { connection, script } = scripted(() => ({ version: '0.1.22', terminals: 0 }))
    const call = facetCall(connection, { caller: 'agency:test' })
    const result = await call('server.status', {})
    expect(result).toEqual({ version: '0.1.22', terminals: 0 })
    expect(script.calls).toEqual([{ method: 'server.status', params: {} }])
  })

  it('refuses the call unsent when the gate returns an error', async () => {
    const { connection, script } = scripted(() => ({ ok: true }))
    const gateError = new HcPortError('incompatible', 'hc 0.1.21 is older than 0.1.22')
    const call = facetCall(connection, { gate: () => gateError })
    await expect(call('terminal.get', { terminal: 't1' })).rejects.toBe(gateError)
    expect(script.calls).toEqual([])
  })

  it('maps hc-client errors to typed HcPortError subclasses with method and hint', async () => {
    const { connection } = scripted((method) => {
      if (method === 'terminal.get') return new HcReplyError('not_found', 'missing', { hint: 'check id' })
      if (method === 'terminal.list') return new HcError('no_core', 'nothing listens')
      if (method === 'terminal.read') return new HcError('closed', 'line ended')
      return new HcError('timeout', 'timed out', { uncertain: true })
    })
    const call = facetCall(connection)

    const notFound = await call('terminal.get', { terminal: 't9' }).catch((e: unknown) => e)
    expect(notFound).toBeInstanceOf(HcNotFound)
    expect(notFound).toMatchObject({ kind: 'not_found', method: 'terminal.get', hint: 'check id', uncertain: false })

    await expect(call('terminal.list', {})).rejects.toBeInstanceOf(HcNoCore)
    await expect(call('terminal.read', { terminal: 't1' })).rejects.toBeInstanceOf(HcUnavailable)
    await expect(call('terminal.send', { terminal: 't1', text: 'hi' })).rejects.toBeInstanceOf(HcUncertain)
  })

  it('rethrows non-HcError failures unchanged', async () => {
    const bug = new TypeError('unexpected failure')
    const { connection } = scripted(() => bug)
    const call = facetCall(connection)
    await expect(call('server.status', {})).rejects.toBe(bug)
  })
})
