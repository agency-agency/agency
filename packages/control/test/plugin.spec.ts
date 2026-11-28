// The `control` plugin through Cordis: named exports only (a default export would make the Loader drop `inject`), the socket
// up while it lives and gone after dispose, and `ctx.control.register` adding a method with its roles and a disposer.
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency/commands'
import CommandsSocket from '@agency/commands-socket'
import * as plugin from '../src/plugin.ts'
import { ControlClient, ControlError } from '@agency/rpc'
import { controlFloor, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
const directories: string[] = []
afterEach(async () => {
  await fx?.close(); fx = undefined
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

it('exports name, inject, Config and apply, and no default', () => {
  expect(plugin).not.toHaveProperty('default')
  expect(plugin.name).toBe('control')
  expect(plugin.inject).toEqual(['orchestrator', 'hc', 'commands', 'commandsSocket'])
  expect(plugin.Config({})).toEqual({ watchPollMs: 500, relayKeepEndedMinutes: 60 })
})

it('ends a stream it serves when it is disposed, and keeps the core\'s socket and its other connections', async () => {
  fx = await controlFloor()
  const { floor, hc } = fx
  const directory = mkdtempSync(join(tmpdir(), 'ctlp-')); directories.push(directory)
  const socket = join(directory, 'floor.sock')
  const ctx = new Context()
  new Commands(ctx)
  const socketFiber = ctx.plugin(CommandsSocket, { path: socket })
  await socketFiber.await()
  await ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('orchestrator', floor); child.provide('hc', hc) } }).await()
  const fiber = ctx.plugin(plugin, { watchPollMs: 50 })
  await fiber.await()
  const watcher = await ControlClient.connect(socket)
  const relay = await ControlClient.connect(socket)
  const other = await ControlClient.connect(socket)
  try {
    await watcher.subscribe('events.watch', {}, () => {})
    await relay.subscribe('events.watch', { frames: 'relay' }, () => {})
    await fiber.dispose()
    // Each stream's connection closes with the rows: nothing keeps reading a floor that is going.
    expect(await watcher.closed).toBe('the connection closed')
    expect(await relay.closed).toBe('the connection closed')
    // A connection with no stream stays, on the core's own table.
    expect(await other.call<{ rows: unknown[] }>('commands.ls')).toHaveProperty('rows')
  } finally { watcher.close(); relay.close(); other.close() }
  await socketFiber.dispose()
})

it('fails its own start by rejecting, never by ending the process, so the launcher\'s audit sees a failed row', async () => {
  fx = await controlFloor()
  const { floor, hc } = fx
  const directory = mkdtempSync(join(tmpdir(), 'ctlp-')); directories.push(directory)
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  const ctx = new Context()
  new Commands(ctx)
  try {
    const socketFiber = ctx.plugin(CommandsSocket, { path: join(directory, 'floor.sock') })
    await socketFiber.await()
    await ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('orchestrator', floor); child.provide('hc', hc) } }).await()
    // A row of the same name is already on the table: the floor's rows cannot all be added.
    ctx.commands.register({ name: 'status', summary: 'In the way.', handler: () => null })
    const fiber = ctx.plugin(plugin, { watchPollMs: 50 })
    await expect(fiber.await()).rejects.toThrow(/status/)
    expect(exit).not.toHaveBeenCalled()
    expect(ctx.get('control' as never)).toBeUndefined()
    await socketFiber.dispose()
  } finally { exit.mockRestore() }
})

it('listens while plugged in, takes methods from other plugins, and removes its socket on dispose', async () => {
  fx = await controlFloor()
  const { floor, hc } = fx
  const directory = mkdtempSync(join(tmpdir(), 'ctlp-')); directories.push(directory)
  const socket = join(directory, 'run', 'floor.sock')
  const ctx = new Context()
  new Commands(ctx)
  const socketFiber = ctx.plugin(CommandsSocket, { path: socket })
  await socketFiber.await()
  await ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('orchestrator', floor); child.provide('hc', hc) } }).await()
  const fiber = ctx.plugin(plugin, {})
  await fiber.await()
  expect(statSync(socket).mode & 0o777).toBe(0o600)
  expect(statSync(join(directory, 'run')).mode & 0o777).toBe(0o700)

  let removed = false
  const extension = ctx.plugin({ name: 'chat', inject: ['control'], apply: (child: Context) => {
    child.effect(() => {
      const dispose = child.control.register('chat.ping', (_params, call) => ({ pong: call.identity.role }), { roles: ['person'] })
      return () => { dispose(); removed = true }
    }, 'chat.ping')
  } })
  await extension.await()
  const client = await ControlClient.connect(socket)
  expect(await client.call('chat.ping')).toEqual({ pong: 'person' })
  expect(() => (ctx.get('control') as plugin.Control).register('chat.ping', () => null, { roles: ['person'] })).toThrow(/already registered/)
  await extension.dispose()
  expect(removed).toBe(true)
  const gone = await client.call('chat.ping').then(() => undefined, (error: unknown) => error)
  expect(gone).toBeInstanceOf(ControlError)
  expect((gone as ControlError).kind).toBe('not_found')
  client.close()

  // The rows are the floor's: its methods are on the core's table beside the core's own, and the worker-only socket is its own.
  const workerSocket = (ctx.get('control') as plugin.Control).workerPath
  expect(workerSocket).toBe(join(directory, 'run', 'floor.worker.sock'))
  expect(existsSync(workerSocket)).toBe(true)
  expect(ctx.commands.has('commands.ls') && ctx.commands.has('ticket.ls') && ctx.commands.has('events.watch')).toBe(true)
  expect(ctx.commands.has('worker.discover') || ctx.commands.has('worker.handover') || ctx.commands.has('hello')).toBe(false)

  await fiber.dispose()
  expect(ctx.commands.has('ticket.ls')).toBe(false)
  expect(ctx.commands.has('commands.ls')).toBe(true)
  expect(existsSync(workerSocket)).toBe(false)
  expect(existsSync(socket)).toBe(true)
  await socketFiber.dispose()
  expect(existsSync(socket)).toBe(false)
})
