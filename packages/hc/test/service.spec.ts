// The `hc` Cordis service without a core: it stays active and not connected, tells why, never makes a socket (it
// never starts a core), and refuses a configuration that would. The service against a real core is service.rt.spec.ts.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import HcService from '../src/service.ts'
import type { HcConnectionState } from '../src/feed.ts'
import { HcNoCore } from '../src/port.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'floor-hc-service-')) })
afterEach(() => { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }) })

async function until(label: string, check: () => boolean, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms}ms`)
    await new Promise((wake) => setTimeout(wake, 5))
  }
}

it('with no core, stays active and not connected, says why once, makes no socket, and lets go on dispose', async () => {
  const socket = join(directory, 'hc.sock')
  const ctx = new Context()
  const states: HcConnectionState[] = []
  ctx.on('hc/connection', (state) => { states.push(state) })
  const fiber = ctx.plugin(HcService, { socket, backoffMinMs: 5, backoffMaxMs: 10 })
  await fiber
  const hc = ctx.get('hc')!
  expect(hc).toBeInstanceOf(HcService)
  expect(fiber.state).toBe(2)
  await until('the no-core state', () => states.length > 0)
  await new Promise((wake) => setTimeout(wake, 60))
  expect(states).toEqual([expect.objectContaining({ connected: false, why: 'no_core', endpoint: socket, core: null })])
  expect(hc.connected).toBe(false)
  expect(hc.terminals()).toEqual([])
  await expect(hc.port.list({})).rejects.toBeInstanceOf(HcNoCore)
  await expect(hc.call('server.status')).rejects.toMatchObject({ kind: 'no_core', uncertain: false })
  expect(existsSync(socket)).toBe(false)
  await fiber.dispose()
  expect(ctx.get('hc')).toBeUndefined()
})

it('closes the connection even when the feed fails to stop, and logs the failure when it is disposed', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(HcService, { socket: join(directory, 'hc.sock') })
  await fiber
  const hc = ctx.get('hc')! as unknown as { feed: { stop(): void }; connection: { close(): void } }
  const closed = vi.spyOn(hc.connection, 'close')
  vi.spyOn(hc.feed, 'stop').mockImplementation(() => { throw new Error('stuck') })
  const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  await fiber.dispose()
  expect(closed).toHaveBeenCalledOnce()
  expect(logged).toHaveBeenCalledWith(expect.objectContaining({ errors: [expect.objectContaining({ message: 'stuck' })] }))
})

it('gives one port per caller, and the configured caller to `port`', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(HcService, { socket: join(directory, 'hc.sock'), callerName: 'floor:m1' })
  await fiber
  const hc = ctx.get('hc')!
  expect(hc.portAs('floor:m1')).toBe(hc.port)
  expect(hc.portAs('floor:m2')).not.toBe(hc.port)
  await fiber.dispose()
})

it('ends a subscription with the plugin that made it', async () => {
  const ctx = new Context()
  const fiber = ctx.plugin(HcService, { socket: join(directory, 'hc.sock') })
  await fiber
  const consumers = (ctx.get('hc') as unknown as { feed: { consumers: Set<unknown> } }).feed.consumers
  let unsubscribe: (() => void) | undefined
  const consumer = ctx.plugin({ inject: ['hc'], apply: (child: Context) => { unsubscribe = child.hc.subscribe({ snapshot: () => {}, event: () => {} }) } })
  await consumer
  expect(typeof unsubscribe).toBe('function')
  expect(consumers.size).toBe(1)
  await consumer.dispose()
  expect(consumers.size).toBe(0)
  unsubscribe!()
  await fiber.dispose()
})

it('refuses, start_failed and a rejected start (no process exit), a spawn of this host\'s herdr-core (its connect starts a core) and a socket path over 107 bytes', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  const errors: unknown[][] = []
  const rejected: string[] = []
  try {
    for (const config of [
      { transport: 'spawn' as const, bin: '/nonexistent/bin/herdr-core' },
      { transport: 'spawn' as const },
      { socket: `/tmp/${'x'.repeat(120)}.sock` },
    ]) {
      const ctx = new Context()
      ctx.logger.exporter({ export: (message) => { if (message.type === 'error') errors.push(message.args) } })
      // the start rejects, so the launcher's audit (hc is a required row) reports it and exits; the service never does
      await Promise.resolve(ctx.plugin(HcService, config)).catch((error: unknown) => { rejected.push(String(error)) })
      expect(ctx.get('hc')).toBeUndefined()
    }
    expect(exit).not.toHaveBeenCalled()
  } finally {
    exit.mockRestore()
  }
  expect(rejected).toEqual([expect.stringContaining('whose `connect` starts a core'), expect.stringContaining('needs `bin`'), expect.stringContaining('107')])
  expect(errors.filter((args) => args[0] === 'start_failed: %s').map((args) => String(args[1]))).toEqual([
    expect.stringContaining('whose `connect` starts a core'),
    expect.stringContaining('needs `bin`'),
    expect.stringContaining('107'),
  ])
})
