// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/control/test/plugin.spec.ts
// Changed: Lifted into commands-socket: ControlClient cases over a real Unix socket inside a mkdtemp directory, covering commands.schema, a registered command, not_found, role refusal, identify and its disposer, the config.roles filter on hello, the rpc.discover alias, and socket removal on dispose.

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency/commands'
import * as plugin from '../src/index.ts'
import { ControlClient, ControlError } from '@agency/rpc'

interface Fixture {
  ctx: Context
  socket: plugin.CommandsSocket
  fiber: { dispose(): Promise<void> }
}

const directories: string[] = []
const fibers: Fixture[] = []
const clients: ControlClient[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  for (const fixture of fibers.splice(0)) await fixture.fiber.dispose()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function makeDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'css-'))
  directories.push(directory)
  return directory
}

async function plugIn(socketPath: string, config: Partial<plugin.Config> = {}): Promise<Fixture> {
  const directory = dirname(socketPath)
  if (!directories.includes(directory)) directories.push(directory)
  const ctx = new Context()
  new Commands(ctx)
  const fiber = ctx.plugin(plugin, { path: socketPath, ...config })
  await fiber
  const fixture: Fixture = { ctx, socket: ctx.commandsSocket, fiber }
  fibers.push(fixture)
  return fixture
}

async function refused(client: ControlClient, method: string, params?: unknown): Promise<unknown> {
  let error: unknown
  try {
    await client.call(method, params)
  } catch (received) {
    error = received
  }
  return error
}

it('answers commands.schema', async () => {
  const { socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  expect(await client.call('commands.schema')).toEqual({ version: 1, commands: expect.any(Array) })
})

it('calls a registered command', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  ctx.commands.register({
    name: 'cs.echo',
    summary: 'Echo its params back.',
    params: { text: { type: 'string', description: 'Text to echo.' } },
    handler: (params) => params,
  })
  expect(await client.call('cs.echo', { text: 'hello' })).toEqual({ text: 'hello' })
})

it('returns not_found for an unknown command', async () => {
  const { socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  const error = await refused(client, 'cs.does-not-exist')
  expect(error).toBeInstanceOf(ControlError)
  expect((error as ControlError).kind).toBe('not_found')
})

it('refuses a caller without the command role', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  ctx.commands.register({
    name: 'cs.boss',
    summary: 'worker only',
    roles: ['worker'],
    handler: () => ({ ok: true }),
  })
  const error = await refused(client, 'cs.boss')
  expect(error).toBeInstanceOf(ControlError)
  expect((error as ControlError).kind).toBe('forbidden')
})

it('identifies via a custom resolver, and removing it restores the default', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  ctx.commands.register({
    name: 'cs.boss',
    summary: 'worker only',
    roles: ['worker'],
    handler: () => ({ ok: true }),
  })
  const dispose = socket.identify(() => ({ role: 'worker' }))
  expect(await client.call('cs.boss')).toEqual({ ok: true })
  dispose()
  const other = await ControlClient.connect(socket.path)
  clients.push(other)
  const error = await refused(other, 'cs.boss')
  expect(error).toBeInstanceOf(ControlError)
  expect((error as ControlError).kind).toBe('forbidden')
})

it('refuses a disallowed caller on hello when config.roles is set', async () => {
  const { socket } = await plugIn(join(makeDirectory(), 'commands.sock'), { roles: ['worker'] })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  const error = await refused(client, 'hello')
  expect(error).toBeInstanceOf(ControlError)
  expect((error as ControlError).kind).toBe('forbidden')
})

it('lets any caller through when config.roles includes "*"', async () => {
  const { socket } = await plugIn(join(makeDirectory(), 'commands.sock'), { roles: ['*'] })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  expect(await client.call('hello')).toEqual({ role: 'person' })
})

it('aliases rpc.discover to commands.schema', async () => {
  const { socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  const schema = await client.call('commands.schema')
  expect(await client.call('rpc.discover')).toEqual(schema)
})

it('removes the socket file when the fiber is disposed', async () => {
  const directory = makeDirectory()
  const socketPath = join(directory, 'commands.sock')
  const { fiber } = await plugIn(socketPath)
  expect(existsSync(socketPath)).toBe(true)
  await fiber.dispose()
  expect(existsSync(socketPath)).toBe(false)
})
