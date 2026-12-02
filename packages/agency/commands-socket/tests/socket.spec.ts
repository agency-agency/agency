// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/commands-socket/test/socket.spec.ts (schema, a registered command, the unknown command, socket removed on dispose, a handler's failure logged, params shapes, notify and "the handler is told when the connection ends") and deepseek-ai/deepseek-harness@841f76d3 packages/sdk/server/tests/plugin-shape.spec.ts (the namespace-plugin export shape).
// Changed: the client is DSH's JsonRpcLineTransport over a net socket, not the prototype's ControlClient; an error arrives as -32603 with its message only; hello, roles, resolvers, the second socket, rpc.discover, data and uncertain cases are dropped; new: a stream of notifications that the reply ends, the path from profileContext, a second core on the same profile refused, a caller that vanished, the plugin applied again after its disposal (as a reload does) answering on the same path, a disposed plugin's command unknown to a caller; the logged failure is read through Cordis's Logger.format. The test of the default path binds under a scratch `XDG_RUNTIME_DIR`, and only names the fallback `/tmp/agency-core-<uid>/` (a killed run no longer leaves a socket in the folder every program of the user shares).
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Logger, type Exporter } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Commands, { CommandError } from '@agency-agency/commands'
import { JsonRpcLineTransport, JsonRpcResponseError } from '@agency-agency/sdk-protocol'
import { controlSocketPath } from '@agency-agency/rpc'
import * as CommandsSocket from '../src/index.ts'

interface Client {
  transport: JsonRpcLineTransport
  notifications: Array<{ method: string; params: Record<string, unknown> }>
  close(): void
  closed: Promise<void>
}

const directories: string[] = []
const contexts: Context[] = []
const clients: Client[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  for (const ctx of contexts.splice(0)) await ctx[Context.root].fiber.dispose()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function makeDirectory(): string {
  const directory = mkdtempSync('/tmp/agency-cs-')
  directories.push(directory)
  return directory
}

async function core(config: CommandsSocket.CommandsSocketConfig, profile?: string): Promise<Context> {
  const ctx = new Context()
  if (profile !== undefined) ctx.provide('profileContext', { name: profile } as never)
  await ctx.plugin(Commands)
  await ctx.plugin(CommandsSocket, config)
  contexts.push(ctx)
  return ctx
}

function connect(path: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path)
    socket.once('error', reject)
    socket.once('connect', () => {
      const transport = new JsonRpcLineTransport(socket, socket)
      const notifications: Client['notifications'] = []
      transport.onNotification((method, params) => { notifications.push({ method, params }) })
      transport.start()
      const client: Client = {
        transport, notifications, close: () => socket.destroy(),
        closed: new Promise<void>(done => socket.once('close', () => done())),
      }
      clients.push(client)
      resolve(client)
    })
  })
}

async function refused(client: Client, method: string, params: object = {}): Promise<unknown> {
  return client.transport.request(method, params).then(() => undefined, (error: unknown) => error)
}

describe('the plugin export', () => {
  it('has the namespace-plugin shape (no default) so the Loader keeps name, inject, Config and apply', () => {
    expect('default' in CommandsSocket).toBe(false)
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(CommandsSocket) as Record<string, unknown>
    expect(unwrapped).toBe(CommandsSocket)
    expect(unwrapped.name).toBe('commands-socket')
    expect(unwrapped.inject).toEqual(['commands'])
    expect(typeof unwrapped.apply).toBe('function')
    expect(CommandsSocket.Config({})).toEqual({})
    expect(CommandsSocket.Config({ path: '/tmp/x.sock' })).toEqual({ path: '/tmp/x.sock' })
    expect(() => CommandsSocket.Config({ path: 3 as never })).toThrow()
  })
})

describe('serving the table', () => {
  it('answers commands.schema and commands.ls', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    await core({ path })
    const client = await connect(path)
    expect(await client.transport.request('commands.schema', {})).toEqual({ version: 1, commands: expect.any(Array) })
    expect(await client.transport.request('commands.ls', {})).toMatchObject({ columns: ['name', 'summary'] })
  })

  it('calls a registered command with its params and returns the answer', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    ctx.commands.register({
      name: 'cs.echo',
      summary: 'Echo its params back.',
      params: { text: { type: 'string', description: 'Text to echo.' } },
      handler: (params) => params,
    })
    const client = await connect(path)
    expect(await client.transport.request('cs.echo', { text: 'hello' })).toEqual({ text: 'hello' })
  })

  it('answers an unknown command with an error that says which', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    await core({ path })
    const client = await connect(path)
    const error = await refused(client, 'cs.does-not-exist')
    expect(error).toBeInstanceOf(JsonRpcResponseError)
    expect(error).toMatchObject({ code: -32603, message: 'unknown command "cs.does-not-exist"' })
    // The connection stays usable.
    expect(await client.transport.request('commands.schema', {})).toMatchObject({ version: 1 })
  })

  it('sends a handler\'s own refusal and a parameter refusal as their messages', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    ctx.commands.register({ name: 'cs.lookup', summary: 'Finds nothing.', handler: () => { throw new CommandError('not_found', 'no such cat') } })
    ctx.commands.register({ name: 'cs.typed', summary: 'Takes a number.', params: { n: { type: 'number', description: 'A number.' } }, handler: () => 'ok' })
    const client = await connect(path)
    expect(await refused(client, 'cs.lookup')).toMatchObject({ message: 'no such cat' })
    expect(await refused(client, 'cs.typed', { n: 'x' })).toMatchObject({ message: 'command "cs.typed": parameter "n" must be of type number' })
    expect(await refused(client, 'cs.typed', { m: 1 })).toMatchObject({ message: 'command "cs.typed": unknown parameter "m"' })
  })

  it('answers a handler\'s own failure with its message, and logs it with its stack for the operator, a refusal not', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    const logged: string[] = []
    const exporter: Exporter = { export: message => { if (message.type === 'error') logged.push(Logger.format(exporter, message)) } }
    ctx.logger.exporter(exporter)
    ctx.commands.register({ name: 'cs.crash', summary: 'Throws a plain error.', handler: () => { throw new TypeError('the store is gone') } })
    ctx.commands.register({ name: 'cs.refuse', summary: 'Refuses.', handler: () => { throw new CommandError('conflict', 'taken') } })
    const client = await connect(path)
    expect(await refused(client, 'cs.crash')).toMatchObject({ message: 'the store is gone' })
    await vi.waitFor(() => expect(logged.join('\n')).toMatch(/cs\.crash failed on .*TypeError: the store is gone/s))
    expect(await refused(client, 'cs.refuse')).toMatchObject({ message: 'taken' })
    expect(logged.filter(line => line.includes('cs.refuse'))).toEqual([])
  })

  it('takes params that are not an object as none, as the transport reads them', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    ctx.commands.register({ name: 'cs.none', summary: 'Takes nothing.', handler: () => ({ ok: true }) })
    const client = await connect(path)
    expect(await client.transport.request('cs.none', [1] as never)).toEqual({ ok: true })
  })

  it('serves two connections at once, each answered on its own', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    ctx.commands.register({ name: 'cs.id', summary: 'Echo.', params: { id: { type: 'string', description: 'An id.' } }, handler: async (params) => params.id })
    const [one, two] = await Promise.all([connect(path), connect(path)])
    expect(await Promise.all([one.transport.request('cs.id', { id: 'a' }), two.transport.request('cs.id', { id: 'b' })])).toEqual(['a', 'b'])
  })
})

describe('a stream that ends', () => {
  it('delivers each notification a handler sends before the reply, and the reply ends it', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    ctx.commands.register({
      name: 'cs.watch',
      summary: 'Streams two items, then answers.',
      handler: async (_params, call) => {
        expect(call.notify({ n: 1 })).toBe(true)
        await new Promise(resolve => setTimeout(resolve, 5))
        expect(call.notify({ n: 2 })).toBe(true)
        return { done: true }
      },
    })
    const client = await connect(path)
    const seen: unknown[] = []
    client.transport.onNotification((method, params) => { seen.push({ method, params }) })
    const reply = await client.transport.request('cs.watch', {})
    expect(reply).toEqual({ done: true })
    expect(seen).toEqual([{ method: 'cs.watch', params: { n: 1 } }, { method: 'cs.watch', params: { n: 2 } }])
    // Nothing follows the reply.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(seen).toHaveLength(2)
  })

  it('tells the handler when the connection ends, and notify then reports false', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    let release: () => void = () => {}
    const waiting = new Promise<void>(resolve => { release = resolve })
    const outcome = Promise.withResolvers<{ aborted: boolean; notified: boolean }>()
    ctx.commands.register({
      name: 'cs.hang',
      summary: 'Waits until its caller goes.',
      handler: async (_params, call) => {
        call.signal.addEventListener('abort', release, { once: true })
        await waiting
        outcome.resolve({ aborted: call.signal.aborted, notified: call.notify({ late: true }) })
        return 'gone'
      },
    })
    const client = await connect(path)
    const other = await connect(path)
    void refused(client, 'cs.hang')
    await new Promise(resolve => setTimeout(resolve, 20))
    // The other connection ending does not end this call.
    other.close()
    await other.closed
    await new Promise(resolve => setTimeout(resolve, 20))
    client.close()
    expect(await outcome.promise).toEqual({ aborted: true, notified: false })
  })
})

describe('the socket', () => {
  it('opens when the plugin starts and is removed when it is disposed; applied again, as a reload does, it answers on the same path', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Commands)
    const fiber = ctx.plugin(CommandsSocket, { path })
    await fiber
    expect(existsSync(path)).toBe(true)
    const client = await connect(path)
    await fiber.dispose()
    expect(existsSync(path)).toBe(false)
    await client.closed
    await expect(connect(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await ctx.plugin(CommandsSocket, { path })
    const again = await connect(path)
    expect(await again.transport.request('commands.schema', {})).toMatchObject({ version: 1 })
  })

  it('leaves no command of a plugin that was disposed: a caller is told it is unknown', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = await core({ path })
    const verbs = ctx.plugin({
      name: 'cs-verbs',
      inject: ['commands'],
      apply(inner: Context) { inner.commands.register({ name: 'cs.hi', summary: 'Says hi.', handler: () => 'hi' }) },
    })
    await verbs
    const client = await connect(path)
    expect(await client.transport.request('cs.hi', {})).toBe('hi')
    await verbs.dispose()
    expect(await refused(client, 'cs.hi')).toMatchObject({ message: 'unknown command "cs.hi"' })
    const schema = await client.transport.request('commands.schema', {}) as { commands: Array<{ name: string }> }
    expect(schema.commands.map(command => command.name)).not.toContain('cs.hi')
  })

  it('closes with the command table it serves: with the table off, the socket is gone', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    const ctx = new Context()
    const table = ctx.plugin(Commands)
    await table
    await ctx.plugin(CommandsSocket, { path })
    contexts.push(ctx)
    expect(existsSync(path)).toBe(true)
    await table.dispose()
    expect(existsSync(path)).toBe(false)
  })

  it('is at $AGENCY_CORE_SOCKET over the profile, and at $XDG_RUNTIME_DIR/agency-core/<profile>.sock without it; without both it is /tmp/agency-core-<uid>/<profile>.sock, which this test names and does not bind', async () => {
    const path = join(makeDirectory(), 'env.sock')
    vi.stubEnv('AGENCY_CORE_SOCKET', path)
    const withEnv = await core({}, 'someprofile')
    expect(existsSync(path)).toBe(true)
    await withEnv[Context.root].fiber.dispose()
    contexts.pop()
    vi.stubEnv('AGENCY_CORE_SOCKET', '')
    const profile = `cs-test-${process.pid}-${Date.now()}`
    // The shared folder of the fallback is the user's own for every program: a run that is killed would leave its socket there, so the
    // test binds under a scratch runtime folder and only names the fallback.
    const shared = `/tmp/agency-core-${userInfo().uid}/${profile}.sock`
    vi.stubEnv('XDG_RUNTIME_DIR', '')
    expect(controlSocketPath({ profile, env: process.env })).toBe(shared)
    const runtime = makeDirectory()
    vi.stubEnv('XDG_RUNTIME_DIR', runtime)
    const byProfile = join(runtime, 'agency-core', `${profile}.sock`)
    const ctx = await core({}, profile)
    expect(existsSync(byProfile)).toBe(true)
    expect(existsSync(shared)).toBe(false)
    const client = await connect(byProfile)
    expect(await client.transport.request('commands.schema', {})).toMatchObject({ version: 1 })
    client.close()
    await ctx[Context.root].fiber.dispose()
    contexts.pop()
    expect(existsSync(byProfile)).toBe(false)
  })

  it('fails the plugin when there is no profile and no override, rather than guessing a name', async () => {
    vi.stubEnv('AGENCY_CORE_SOCKET', '')
    const ctx = new Context()
    await ctx.plugin(Commands)
    contexts.push(ctx)
    await expect((async () => { await ctx.plugin(CommandsSocket, {}) })()).rejects.toThrow(/no profile name and AGENCY_CORE_SOCKET is not set/)
  })

  it('refuses a second core on the same path and leaves the first answering', async () => {
    const path = join(makeDirectory(), 'commands.sock')
    await core({ path })
    const second = new Context()
    await second.plugin(Commands)
    contexts.push(second)
    const fiber = second.plugin(CommandsSocket, { path })
    await expect((async () => { await fiber })()).rejects.toThrow(/a core already listens on/)
    const client = await connect(path)
    expect(await client.transport.request('commands.schema', {})).toMatchObject({ version: 1 })
  })
})
