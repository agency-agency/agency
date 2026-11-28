// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/control/test/plugin.spec.ts
// Changed: Lifted into commands-socket: ControlClient cases over a real Unix socket inside a mkdtemp directory, covering commands.schema, a registered command, not_found, role refusal, identify and its disposer, the config.roles filter on hello, the rpc.discover alias, and socket removal on dispose.

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgencyError } from '@agency/error'
import { Context } from '@deepseek-ai/cordis'
import Commands, { CommandError } from '@agency/commands'
import CommandsSocket, { type Config } from '../src/index.ts'
import { ControlClient, ControlError } from '@agency/rpc'

interface Fixture {
  ctx: Context
  socket: CommandsSocket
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

async function plugIn(socketPath: string, config: Partial<Config> = {}): Promise<Fixture> {
  const directory = dirname(socketPath)
  if (!directories.includes(directory)) directories.push(directory)
  const ctx = new Context()
  new Commands(ctx)
  const fiber = ctx.plugin(CommandsSocket, { path: socketPath, ...config })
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

it('serves the default socket of the profile the launcher runs, else of floor, and an explicit profile or path over both', async () => {
  const runtime = makeDirectory()
  vi.stubEnv('AGENCY_FLOOR_SOCKET', '')
  vi.stubEnv('XDG_RUNTIME_DIR', runtime)
  try {
    const bare = new Context()
    new Commands(bare)
    const unlaunched = bare.plugin(CommandsSocket)
    await unlaunched
    expect(bare.commandsSocket.path).toBe(join(runtime, 'agency-floor', 'floor.sock'))
    await unlaunched.dispose()

    const launched = new Context()
    launched.provide('profileContext', { name: 'night', dir: '', home: '', rootPath: '', patchPath: '', overlayPaths: [], bundles: [], required: [] } as never)
    new Commands(launched)
    const fiber = launched.plugin(CommandsSocket)
    await fiber
    expect(launched.commandsSocket.path).toBe(join(runtime, 'agency-floor', 'night.sock'))
    await fiber.dispose()

    const named = new Context()
    named.provide('profileContext', { name: 'night' } as never)
    new Commands(named)
    const explicit = named.plugin(CommandsSocket, { profile: 'day' })
    await explicit
    expect(named.commandsSocket.path).toBe(join(runtime, 'agency-floor', 'day.sock'))
    await explicit.dispose()
  } finally { vi.unstubAllEnvs() }
})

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

it('returns not_found for an unknown command, as JSON-RPC\'s method not found; a handler\'s own not_found keeps the domain code', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  ctx.commands.register({ name: 'cs.lookup', summary: 'Finds nothing.', handler: () => { throw new CommandError('not_found', 'no such cat') } })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  const error = await refused(client, 'cs.does-not-exist')
  expect(error).toBeInstanceOf(ControlError)
  expect(error).toMatchObject({ kind: 'not_found', rpcCode: -32601, message: 'unknown command "cs.does-not-exist"' })
  expect(await refused(client, 'cs.lookup')).toMatchObject({ kind: 'not_found', rpcCode: -32000, message: 'no such cat' })
})

it('carries the JSON-RPC code a CommandError names over the wire, and says it is an AgencyError', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  ctx.commands.register({ name: 'cs.odd', summary: 'Fails with its own code.', handler: () => { throw new CommandError('conflict', 'taken', { rpcCode: -32010 }) } })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  const error = await refused(client, 'cs.odd')
  expect(error).toBeInstanceOf(AgencyError)
  expect(error).toMatchObject({ kind: 'conflict', code: 'conflict', rpcCode: -32010 })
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

it('drops a plugin\'s resolver and closes its listener when that plugin is disposed, and keeps serving the table', async () => {
  const directory = makeDirectory()
  const { ctx, socket } = await plugIn(join(directory, 'commands.sock'))
  ctx.commands.register({ name: 'cs.boss', summary: 'Workers only.', roles: ['worker'], handler: () => ({ ok: true }) })
  const workerPath = join(directory, 'commands.worker.sock')
  const tenant = ctx.plugin({
    name: 'tenant',
    inject: ['commandsSocket'],
    async apply(inner: Context) {
      inner.commandsSocket.identify(() => ({ role: 'worker' }))
      await inner.commandsSocket.listen({ path: workerPath, identify: [() => ({ role: 'worker' })] })
    },
  })
  await tenant
  const before = await ControlClient.connect(socket.path)
  clients.push(before)
  expect(await before.call('cs.boss')).toEqual({ ok: true })
  expect(existsSync(workerPath)).toBe(true)

  await tenant.dispose()
  // A hello the disposed plugin would have claimed is the person again, and its socket is gone.
  const after = await ControlClient.connect(socket.path)
  clients.push(after)
  expect(await refused(after, 'cs.boss')).toMatchObject({ kind: 'forbidden' })
  expect(existsSync(workerPath)).toBe(false)
  expect(existsSync(socket.path)).toBe(true)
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

// --- what a hello answers, what an error carries, a stream, a second socket on the same table ---------------------------

it('answers a hello with what the resolver\'s caller carries, and hands every command the whole caller', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  socket.identify(hello => hello.terminal === 't1'
    ? { role: 'worker', worker: 'w1', ticket: 'tk1', assignment: 'as1', hello: { role: 'worker', worker: 'w1', ticket: 'tk1', assignment: 'as1', recipe: 'fake' } }
    : undefined)
  ctx.commands.register({ name: 'cs.me', summary: 'The caller.', roles: ['worker'], handler: (_params, call) => call.caller })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  expect(await client.call('hello', { terminal: 't1' })).toEqual({ role: 'worker', worker: 'w1', ticket: 'tk1', assignment: 'as1', recipe: 'fake' })
  expect(await client.call('cs.me')).toMatchObject({ role: 'worker', worker: 'w1', ticket: 'tk1', assignment: 'as1' })
  // A hello nobody claims is still the local person, answering the role alone.
  const other = await ControlClient.connect(socket.path)
  clients.push(other)
  expect(await other.call('hello', { terminal: 'nobody' })).toEqual({ role: 'person' })
})

it('carries an error\'s data and its uncertain flag to the caller', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  ctx.commands.register({
    name: 'cs.fail',
    summary: 'Fails with a code.',
    handler: () => { throw new CommandError('conflict', 'taken', { hint: 'pick another', data: { code: 'nameTaken', values: { name: 'a' } } }) },
  })
  ctx.commands.register({
    name: 'cs.maybe',
    summary: 'Fails with no answer.',
    handler: () => { throw new CommandError('unavailable', 'no answer from hc', { uncertain: true }) },
  })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  expect(await refused(client, 'cs.fail')).toMatchObject({ kind: 'conflict', message: 'taken', hint: 'pick another', uncertain: false,
    data: { code: 'nameTaken', values: { name: 'a' } } })
  expect(await refused(client, 'cs.maybe')).toMatchObject({ kind: 'unavailable', uncertain: true })
})

it('answers a handler\'s own failure internal, and logs it with its stack for the operator', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  const logged: string[] = []
  ctx.logger.exporter({ export: message => { if (message.type === 'error') logged.push(message.args.map(String).join(' ')) } })
  ctx.commands.register({ name: 'cs.crash', summary: 'Throws a plain error.', handler: () => { throw new TypeError('the store is gone') } })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  expect(await refused(client, 'cs.crash')).toMatchObject({ kind: 'internal', message: 'internal error in cs.crash: the store is gone' })
  await vi.waitFor(() => expect(logged.join('\n')).toMatch(/cs\.crash.*TypeError: the store is gone/s))
})

it('refuses params that are an array or a scalar, even for a command that takes none (a null is no params, as JSON-RPC reads it)', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  ctx.commands.register({ name: 'cs.none', summary: 'Takes nothing.', handler: () => ({ ok: true }) })
  const client = await ControlClient.connect(socket.path)
  clients.push(client)
  for (const params of [[], [1], 'text', 7]) {
    expect(await refused(client, 'cs.none', params), JSON.stringify(params)).toMatchObject({ kind: 'invalid_params' })
  }
  expect(await client.call('cs.none')).toEqual({ ok: true })
})

it('feeds a streaming command\'s notifications to a subscriber, and tells the handler when the connection ends', async () => {
  const { ctx, socket } = await plugIn(join(makeDirectory(), 'commands.sock'))
  let ended: () => void = () => {}
  const stopped = new Promise<void>(resolve => { ended = resolve })
  ctx.commands.register({
    name: 'cs.watch',
    summary: 'Streams two items.',
    stream: true,
    handler: (_params, call) => {
      setTimeout(() => { call.notify({ n: 1 }); call.notify({ n: 2 }) }, 10)
      call.signal.addEventListener('abort', ended, { once: true })
      return { watching: true }
    },
  })
  const client = await ControlClient.connect(socket.path)
  const items: unknown[] = []
  const stream = await client.subscribe('cs.watch', {}, item => items.push(item))
  expect(stream.result).toEqual({ watching: true })
  await vi.waitFor(() => expect(items).toEqual([{ n: 1 }, { n: 2 }]))
  client.close()
  await stopped
})

it('serves the same table on a second path for its own resolvers, where nothing is the person by default', async () => {
  const directory = makeDirectory()
  const { ctx, socket } = await plugIn(join(directory, 'commands.sock'))
  ctx.commands.register({ name: 'cs.open', summary: 'Anyone.', roles: ['*'], handler: (_params, call) => ({ role: call.caller.role }) })
  ctx.commands.register({ name: 'cs.boss', summary: 'The person.', handler: () => ({ ok: true }) })
  const workerPath = join(directory, 'commands.worker.sock')
  const listener = await socket.listen({ path: workerPath, roles: ['worker'],
    identify: [hello => hello.terminal === 't1' ? { role: 'worker', worker: 'w1', hello: { role: 'worker', worker: 'w1' } } : undefined] })
  expect(existsSync(workerPath)).toBe(true)

  const worker = await ControlClient.connect(workerPath)
  clients.push(worker)
  expect(await worker.call('hello', { terminal: 't1' })).toEqual({ role: 'worker', worker: 'w1' })
  expect(await worker.call('cs.open')).toEqual({ role: 'worker' })
  expect(await refused(worker, 'cs.boss')).toMatchObject({ kind: 'forbidden' })
  // The ordinary socket's resolvers do not reach this one, and an unclaimed hello (the implicit one included) is refused.
  socket.identify(() => ({ role: 'worker' }))
  for (const hello of [undefined, { terminal: 'nobody' }]) {
    const stranger = await ControlClient.connect(workerPath)
    clients.push(stranger)
    expect(await refused(stranger, hello === undefined ? 'cs.open' : 'hello', hello)).toMatchObject({ kind: 'forbidden' })
  }
  // The listener closes by itself, and with the plugin.
  await listener.close()
  expect(existsSync(workerPath)).toBe(false)
  const again = await socket.listen({ path: workerPath, identify: [] })
  expect(existsSync(workerPath)).toBe(true)
  void again
  await fibers[0]!.fiber.dispose()
  expect(existsSync(workerPath)).toBe(false)
})
