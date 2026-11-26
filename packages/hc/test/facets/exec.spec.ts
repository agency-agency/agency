import { HcReplyError } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { MAX_EXEC_INPUT_BYTES, MAX_EXEC_TIMEOUT_S, createHcExec } from '../../src/facets/exec.ts'
import { HcPortError } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

describe('createHcExec', () => {
  it('returns the exec function directly and encodes argv mode requests and decodes base64 output', async () => {
    const { connection, script } = scripted(() => ({
      code: 0,
      stdout: Buffer.from('hello\n').toString('base64'),
      stderr: Buffer.from('warn\n').toString('base64'),
      ms: 42,
      timed_out: false,
      truncated: false,
    }))
    const exec = createHcExec(connection)
    expect(typeof exec).toBe('function')

    const argv = ['echo', 'hello']
    const full = new Uint8Array([99, 104, 105, 112, 99])
    const input = full.subarray(1, 4)

    const res = await exec({
      argv,
      cwd: '/tmp/work',
      env: { FOO: 'bar' },
      input,
      on: 'nas',
      timeoutS: 30,
    })

    expect(script.calls).toEqual([
      {
        method: 'machine.exec',
        params: {
          argv: ['echo', 'hello'],
          cwd: '/tmp/work',
          env: { FOO: 'bar' },
          input: Buffer.from('hip').toString('base64'),
          on: 'nas',
          timeout: 30,
        },
      },
    ])
    expect(script.calls[0]?.params?.['argv']).not.toBe(argv)
    expect(res.code).toBe(0)
    expect(res.signal).toBeNull()
    expect(res.stdout).toBeInstanceOf(Uint8Array)
    expect(Buffer.isBuffer(res.stdout)).toBe(false)
    expect(new TextDecoder().decode(res.stdout)).toBe('hello\n')
    expect(res.stderr).toBeInstanceOf(Uint8Array)
    expect(Buffer.isBuffer(res.stderr)).toBe(false)
    expect(new TextDecoder().decode(res.stderr)).toBe('warn\n')
    expect(res.ms).toBe(42)
    expect(res.timedOut).toBe(false)
    expect(res.truncated).toBe(false)
  })

  it('supports line mode and maps timed_out, signal, and truncated', async () => {
    const { connection, script } = scripted(() => ({
      signal: 15,
      stdout: '',
      stderr: Buffer.from([0xff, 0x00]).toString('base64'),
      ms: 600_000,
      timed_out: true,
      truncated: true,
    }))
    const exec = createHcExec(connection)

    const res = await exec({ line: 'sleep 1000', timeoutS: MAX_EXEC_TIMEOUT_S })

    expect(script.calls).toEqual([
      {
        method: 'machine.exec',
        params: { line: 'sleep 1000', timeout: MAX_EXEC_TIMEOUT_S },
      },
    ])
    expect(res).toEqual({
      code: null,
      signal: 15,
      stdout: new Uint8Array([]),
      stderr: new Uint8Array([0xff, 0x00]),
      ms: 600_000,
      timedOut: true,
      truncated: true,
    })
  })

  it('refuses invalid params locally without calling connection.call', async () => {
    const { connection, script } = scripted(() => {
      throw new Error('should not be called')
    })
    const exec = createHcExec(connection)

    const cases = [
      { argv: ['ls'], line: 'ls' },
      {},
      { argv: [] },
      { line: 'true', timeoutS: MAX_EXEC_TIMEOUT_S + 1 },
      { line: 'true', timeoutS: -1 },
      { line: 'true', timeoutS: Number.NaN },
      { line: 'true', timeoutS: Number.POSITIVE_INFINITY },
      { line: 'cat', input: new Uint8Array(MAX_EXEC_INPUT_BYTES + 1) },
    ]

    for (const req of cases) {
      const err = await exec(req).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(HcPortError)
      expect(err).toMatchObject({ kind: 'invalid_params', method: 'machine.exec' })
    }
    expect(script.calls).toEqual([])
  })

  it('maps spawn_failed, needs_update, and machine_unknown to typed HcPortError', async () => {
    for (const kind of ['spawn_failed', 'needs_update', 'machine_unknown'] as const) {
      const { connection } = scripted(() => new HcReplyError(kind, `${kind} message`, { hint: 'detail' }))
      const exec = createHcExec(connection)

      const err = await exec({ argv: ['false'] }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(HcPortError)
      expect(err).toMatchObject({ kind, method: 'machine.exec', hint: 'detail', uncertain: false })
    }
  })
})
