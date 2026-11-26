import { HcError, HcReplyError, type Channel, type ChannelHandlers } from '@factory-floor/hc-client'
import { describe, expect, it, vi } from 'vitest'
import type { HcCaller } from '../../src/adapter.ts'
import { createHcAttach, type HcAttachHandlers, type HcAttachOptions } from '../../src/facets/attach.ts'
import { HcPortError, HcUnavailable } from '../../src/port.ts'

/** A full Channel stub that records calls and captures handlers. */
function mockCaller() {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const channelCalls: { method: string; args: unknown[] }[] = []
  let capturedHandlers: ChannelHandlers | null = null

  const channel: Channel = {
    id: 42,
    automaticInput: true,
    write: vi.fn((payload: Uint8Array | string) => { channelCalls.push({ method: 'write', args: [payload] }) }),
    writeAutomatic: vi.fn((payload: Uint8Array | string) => { channelCalls.push({ method: 'writeAutomatic', args: [payload] }) }),
    resize: vi.fn((cols: number, rows: number) => { channelCalls.push({ method: 'resize', args: [cols, rows] }) }),
    credit: vi.fn((bytes: number) => { channelCalls.push({ method: 'credit', args: [bytes] }) }),
    focus: vi.fn((focused: boolean) => { channelCalls.push({ method: 'focus', args: [focused] }) }),
    facts: vi.fn((display: Record<string, unknown>) => { channelCalls.push({ method: 'facts', args: [display] }) }),
    close: vi.fn(async () => { channelCalls.push({ method: 'close', args: [] }) }),
  }

  let openResult: unknown = { channel: channel.id, automatic_input: true, terminal: { address: 't1' } }

  const connection: HcCaller = {
    call: vi.fn(),
    hello: vi.fn(),
    open: vi.fn(async (_method: string, params: Record<string, unknown>, handlers: ChannelHandlers) => {
      calls.push({ method: _method, params })
      capturedHandlers = handlers
      const result = openResult
      if (result instanceof Error) throw result
      return { result, channel }
    }),
  } as unknown as HcCaller

  return {
    connection,
    calls,
    channelCalls,
    channel,
    handlers: () => capturedHandlers!,
    setOpenResult(result: unknown) { openResult = result },
    setOpenReject(error: Error) { openResult = error },
  }
}

describe('createHcAttach', () => {
  const defaultOpts: HcAttachOptions = { cols: 80, rows: 24 }
  const defaultHandlers: HcAttachHandlers = { onData: vi.fn(), onClose: vi.fn() }

  it('passes required params to connection.open', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    await attach('t7', { cols: 120, rows: 40 }, defaultHandlers)

    expect(mock.calls).toHaveLength(1)
    expect(mock.calls[0]!.method).toBe('terminal.attach')
    expect(mock.calls[0]!.params).toMatchObject({ terminal: 't7', cols: 120, rows: 40 })
  })

  it('passes optional params when defined', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection, { caller: 'agency:test' })
    const display = { fg: '#ffffff', bg: '#000000' }
    await attach('dev', { cols: 80, rows: 24, history: 2000, observe: true, resumed: true, display }, defaultHandlers)

    expect(mock.calls[0]!.params).toMatchObject({
      terminal: 'dev',
      cols: 80,
      rows: 24,
      history: 2000,
      observe: true,
      resumed: true,
      display,
      caller: 'agency:test',
    })
  })

  it('omits optional params when undefined', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    await attach('t1', { cols: 80, rows: 24 }, defaultHandlers)

    const params = mock.calls[0]!.params
    expect(params).not.toHaveProperty('caller')
    expect(params).not.toHaveProperty('history')
    expect(params).not.toHaveProperty('observe')
    expect(params).not.toHaveProperty('resumed')
    expect(params).not.toHaveProperty('display')
  })

  it('delivers onData bytes from the channel', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const onData = vi.fn()
    await attach('t1', defaultOpts, { onData, onClose: vi.fn() })

    const payload = new Uint8Array([1, 2, 3])
    mock.handlers().onData(payload)
    expect(onData).toHaveBeenCalledWith(payload)
  })

  it('delivers onClose with numeric exit_code', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const onClose = vi.fn()
    await attach('t1', defaultOpts, { onData: vi.fn(), onClose })

    mock.handlers().onClose({ exit_code: 42 })
    expect(onClose).toHaveBeenCalledWith(42)
  })

  it('delivers onClose with null when exit_code is missing', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const onClose = vi.fn()
    await attach('t1', defaultOpts, { onData: vi.fn(), onClose })

    mock.handlers().onClose(null)
    expect(onClose).toHaveBeenCalledWith(null)
  })

  it('delivers onClose with null when exit_code is not a number', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const onClose = vi.fn()
    await attach('t1', defaultOpts, { onData: vi.fn(), onClose })

    mock.handlers().onClose({ exit_code: 'signal' })
    expect(onClose).toHaveBeenCalledWith(null)
  })

  it('calls onClose at most once', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const onClose = vi.fn()
    await attach('t1', defaultOpts, { onData: vi.fn(), onClose })

    mock.handlers().onClose({ exit_code: 0 })
    mock.handlers().onClose({ exit_code: 1 })
    mock.handlers().onClose(null)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledWith(0)
  })

  it('exposes automaticInput from channel', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const attachment = await attach('t1', defaultOpts, defaultHandlers)
    expect(attachment.automaticInput).toBe(true)
  })

  it('write delegates to channel.write', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const attachment = await attach('t1', defaultOpts, defaultHandlers)

    const data = new Uint8Array([65, 66])
    attachment.write(data)
    expect(mock.channel.write).toHaveBeenCalledWith(data)
  })

  it('writeAutomatic delegates to channel.writeAutomatic', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const attachment = await attach('t1', defaultOpts, defaultHandlers)

    attachment.writeAutomatic('hello')
    expect(mock.channel.writeAutomatic).toHaveBeenCalledWith('hello')
  })

  it('resize delegates to channel.resize', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const attachment = await attach('t1', defaultOpts, defaultHandlers)

    attachment.resize(132, 50)
    expect(mock.channel.resize).toHaveBeenCalledWith(132, 50)
  })

  it('focus delegates to channel.focus', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const attachment = await attach('t1', defaultOpts, defaultHandlers)

    attachment.focus(true)
    expect(mock.channel.focus).toHaveBeenCalledWith(true)
    attachment.focus(false)
    expect(mock.channel.focus).toHaveBeenCalledWith(false)
  })

  it('close delegates to channel.close', async () => {
    const mock = mockCaller()
    const attach = createHcAttach(mock.connection)
    const attachment = await attach('t1', defaultOpts, defaultHandlers)

    await attachment.close()
    expect(mock.channel.close).toHaveBeenCalled()
  })

  describe('observe: true', () => {
    it('refuses write locally as HcPortError with invalid_params', async () => {
      const mock = mockCaller()
      const attach = createHcAttach(mock.connection)
      const attachment = await attach('t1', { ...defaultOpts, observe: true }, defaultHandlers)

      expect(() => attachment.write(new Uint8Array([1]))).toThrow(HcPortError)
      try {
        attachment.write(new Uint8Array([1]))
      } catch (e) {
        expect(e).toBeInstanceOf(HcPortError)
        expect((e as HcPortError).kind).toBe('invalid_params')
        expect((e as HcPortError).method).toBe('terminal.attach')
      }
      expect(mock.channel.write).not.toHaveBeenCalled()
    })

    it('refuses writeAutomatic locally as HcPortError with invalid_params', async () => {
      const mock = mockCaller()
      const attach = createHcAttach(mock.connection)
      const attachment = await attach('t1', { ...defaultOpts, observe: true }, defaultHandlers)

      expect(() => attachment.writeAutomatic('x')).toThrow(HcPortError)
      try {
        attachment.writeAutomatic('x')
      } catch (e) {
        expect(e).toBeInstanceOf(HcPortError)
        expect((e as HcPortError).kind).toBe('invalid_params')
      }
      expect(mock.channel.writeAutomatic).not.toHaveBeenCalled()
    })

    it('refuses resize locally as HcPortError with invalid_params', async () => {
      const mock = mockCaller()
      const attach = createHcAttach(mock.connection)
      const attachment = await attach('t1', { ...defaultOpts, observe: true }, defaultHandlers)

      expect(() => attachment.resize(80, 24)).toThrow(HcPortError)
      try {
        attachment.resize(80, 24)
      } catch (e) {
        expect(e).toBeInstanceOf(HcPortError)
        expect((e as HcPortError).kind).toBe('invalid_params')
      }
      expect(mock.channel.resize).not.toHaveBeenCalled()
    })

    it('still allows focus when observing', async () => {
      const mock = mockCaller()
      const attach = createHcAttach(mock.connection)
      const attachment = await attach('t1', { ...defaultOpts, observe: true }, defaultHandlers)

      attachment.focus(true)
      expect(mock.channel.focus).toHaveBeenCalledWith(true)
    })

    it('still allows close when observing', async () => {
      const mock = mockCaller()
      const attach = createHcAttach(mock.connection)
      const attachment = await attach('t1', { ...defaultOpts, observe: true }, defaultHandlers)

      await attachment.close()
      expect(mock.channel.close).toHaveBeenCalled()
    })
  })

  describe('gate refusal', () => {
    it('throws the gate error without calling connection.open', async () => {
      const mock = mockCaller()
      const gateError = new HcPortError('incompatible', 'hc too old')
      const attach = createHcAttach(mock.connection, { gate: () => gateError })

      await expect(attach('t1', defaultOpts, defaultHandlers)).rejects.toBe(gateError)
      expect(mock.connection.open).not.toHaveBeenCalled()
    })
  })

  describe('error mapping', () => {
    it('maps finished error from connection.open via portError', async () => {
      const mock = mockCaller()
      ;(mock.connection.open as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new HcReplyError('finished', 'terminal has ended', {}),
      )
      const attach = createHcAttach(mock.connection)

      const error = await attach('t1', defaultOpts, defaultHandlers).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(HcPortError)
      expect((error as HcPortError).kind).toBe('finished')
      expect((error as HcPortError).method).toBe('terminal.attach')
    })

    it('maps not_found error from connection.open via portError', async () => {
      const mock = mockCaller()
      ;(mock.connection.open as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new HcReplyError('not_found', 'no such terminal', {}),
      )
      const attach = createHcAttach(mock.connection)

      const error = await attach('t1', defaultOpts, defaultHandlers).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(HcPortError)
      expect((error as HcPortError).kind).toBe('not_found')
      expect((error as HcPortError).method).toBe('terminal.attach')
    })

    it('maps closed/timeout errors to HcUnavailable via portError', async () => {
      const mock = mockCaller()
      ;(mock.connection.open as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new HcError('closed', 'line ended'),
      )
      const attach = createHcAttach(mock.connection)

      const error = await attach('t1', defaultOpts, defaultHandlers).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(HcUnavailable)
    })
  })
})
