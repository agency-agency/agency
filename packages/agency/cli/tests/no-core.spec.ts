// Donors: run.spec.ts in this package (the case "a stale file at the path is also 'not running'"); deepseek-ai/deepseek-harness@841f76d3
// packages/experimental/cua-macos/src/shared-native.ts:262 (the connect errors that mean no server) and
// packages/ssh/ssh/tests/startup-behavior.spec.ts:13 (`vi.mock('node:net')` keeping the module and replacing `createConnection`).
// Why a mock: a file that is not a socket at the path answers ENOTSOCK on macOS and ECONNREFUSED on Linux, so on Linux only a
// connect that fails with that code can show what a Mac person sees.
import { describe, expect, it, vi } from 'vitest'
import { NOT_RUNNING, runCli, type CliIo } from '../src/run.ts'

const FAILING = '/tmp/agency-cli-enotsock/core.sock'

vi.mock('node:net', async (importOriginal) => {
  const net = await importOriginal<typeof import('node:net')>()
  return {
    ...net,
    createConnection: ((...args: Parameters<typeof net.createConnection>) => {
      if (args[0] !== FAILING) return net.createConnection(...args)
      const socket = new net.Socket()
      process.nextTick(() => { socket.emit('error', Object.assign(new Error(`connect ENOTSOCK ${FAILING}`), { code: 'ENOTSOCK' })) })
      return socket
    }) as typeof net.createConnection,
  }
})

describe('runCli, no core on macOS', () => {
  it('a connect that fails with ENOTSOCK (macOS, a file that is not a socket) is "not running", exit 1', async () => {
    const err: string[] = []
    const io: CliIo = { env: {}, out: () => {}, err: (text) => { err.push(text) } }
    expect(await runCli(['--socket', FAILING, 'tree'], io)).toBe(1)
    expect(err).toEqual([`${NOT_RUNNING}\n`])
  })
})
