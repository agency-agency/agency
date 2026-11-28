import { spawn } from 'node:child_process'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ControlClient, ControlError, MAX_LINE_BYTES, createControlServer, issueToken, verifyToken } from '../src/index.ts'
import type { ControlServer, ControlServerOptions } from '../src/index.ts'

const LISTEN_THEN_WAIT = "require('node:net').createServer().listen(process.argv[1], () => process.stdout.write('up'))"

type Identity = { role: 'person' | 'worker'; worker?: string }

let root: string
let path: string
const servers: ControlServer[] = []
const clients: ControlClient[] = []

beforeEach(async () => {
  // Short base: the socket path must stay within 107 bytes whatever TMPDIR is.
  const base = tmpdir().length < 60 ? tmpdir() : '/tmp'
  root = await mkdtemp(join(base, 'ffc-'))
  path = join(root, 'agency-floor', 'test.sock')
})

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  for (const server of servers.splice(0)) await server.close()
  await rm(root, { recursive: true, force: true })
})

async function start(overrides: Partial<ControlServerOptions<Identity>> = {}): Promise<ControlServer> {
  const server = await createControlServer<Identity>({
    path,
    onHello: (params) => {
      if (typeof params.terminal === 'string') return { identity: { role: 'worker', worker: params.terminal }, result: { role: 'worker' } }
      return { identity: { role: 'person' }, result: { role: 'person' } }
    },
    dispatch: (method, params, call) => {
      if (method === 'echo') return { params, identity: call.identity, connection: call.connection.id }
      if (method === 'whoami') return call.connection.hello
      if (method === 'slow') return new Promise((resolve) => setTimeout(() => resolve('slow'), 200))
      if (method === 'fast') return 'fast'
      if (method === 'never') return new Promise(() => {})
      if (method === 'fail') throw new ControlError('blocked', 'it is blocked', { hint: 'answer it first', data: { worker: 'w1' } })
      if (method === 'crash') throw new Error('boom')
      if (method === 'nothing') return undefined
      if (method === 'big') return 'x'.repeat(MAX_LINE_BYTES)
      if (method === 'events.watch') {
        const timer = setInterval(() => call.connection.notify('events.watch', { n: 1 }), 5)
        call.connection.signal.addEventListener('abort', () => clearInterval(timer))
        queueMicrotask(() => call.connection.notify('events.watch', { n: 0 }))
        return { watching: true }
      }
      throw new ControlError('not_found', `no method ${method}`, { rpcCode: -32601 })
    },
    ...overrides,
  })
  servers.push(server)
  return server
}

async function connect(): Promise<ControlClient> {
  const client = await ControlClient.connect(path, { timeoutMs: 2000 })
  clients.push(client)
  return client
}

function rawConnect(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path)
    socket.once('connect', () => resolve(socket))
    socket.once('error', reject)
  })
}

describe('control server and client', () => {
  it('round trip in a temp dir; the identity is the implicit person without hello', async () => {
    await start()
    const client = await connect()
    await expect(client.call('echo', { a: 1 })).resolves.toMatchObject({ params: { a: 1 }, identity: { role: 'person' } })
    await expect(client.call('whoami')).resolves.toEqual({ role: 'person' })
    await expect(client.call('nothing')).resolves.toBeNull()
  })

  it('the socket is 0600 inside a 0700 dir', async () => {
    await start()
    expect((await stat(join(root, 'agency-floor'))).mode & 0o777).toBe(0o700)
    const info = await stat(path)
    expect(info.isSocket()).toBe(true)
    expect(info.mode & 0o777).toBe(0o600)
  })

  it('identity is per connection: hello on one does not change another', async () => {
    await start()
    const worker = await connect()
    const person = await connect()
    await expect(worker.call('hello', { terminal: 't7' })).resolves.toEqual({ role: 'worker' })
    await expect(worker.call('echo')).resolves.toMatchObject({ identity: { role: 'worker', worker: 't7' } })
    await expect(person.call('echo')).resolves.toMatchObject({ identity: { role: 'person' } })
    await expect(worker.call('hello', {})).rejects.toMatchObject({ kind: 'conflict' })
  })

  it('a wrong token is refused, and the refused connection stays refused', async () => {
    const stored = await issueToken(join(root, 'tokens'), 'as-1')
    await start({
      onHello: (params) => {
        if (params.terminal === undefined) return { identity: { role: 'person' }, result: { role: 'person' } }
        if (!verifyToken(params.token, stored.sha256)) throw new ControlError('forbidden', 'the token does not match this terminal')
        return { identity: { role: 'worker', worker: String(params.terminal) }, result: { role: 'worker' } }
      },
    })
    const bad = await connect()
    const error = await bad.call('hello', { terminal: 't1', token: 'not-the-token' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ControlError)
    expect(error).toMatchObject({ kind: 'forbidden', uncertain: false })
    await expect(bad.call('echo')).rejects.toMatchObject({ kind: 'forbidden' })
    const good = await connect()
    await expect(good.call('hello', { terminal: 't1', token: stored.token })).resolves.toEqual({ role: 'worker' })
  })

  it('a pipelined call after hello waits for the hello', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    await start({
      onHello: async (params) => {
        await gate
        return { identity: { role: params.terminal ? 'worker' : 'person' }, result: {} }
      },
    })
    const client = await connect()
    const hello = client.call('hello', { terminal: 't3' })
    const echo = client.call('echo')
    release()
    await hello
    await expect(echo).resolves.toMatchObject({ identity: { role: 'worker' } })
  })

  it('errors carry data.kind, hint and extra data; a crash is internal; an unknown method is not_found', async () => {
    await start()
    const client = await connect()
    const error = (await client.call('fail').catch((e: unknown) => e)) as ControlError
    expect(error).toMatchObject({ kind: 'blocked', hint: 'answer it first', rpcCode: -32000, data: { worker: 'w1' } })
    await expect(client.call('crash')).rejects.toMatchObject({ kind: 'internal', rpcCode: -32603 })
    await expect(client.call('nope')).rejects.toMatchObject({ kind: 'not_found', rpcCode: -32601 })
  })

  it('calls on one connection run side by side and are matched by id', async () => {
    await start()
    const client = await connect()
    const order: string[] = []
    await Promise.all([client.call<string>('slow').then((r) => order.push(r)), client.call<string>('fast').then((r) => order.push(r))])
    expect(order).toEqual(['fast', 'slow'])
  })

  it('an oversize line closes the connection, with the reason', async () => {
    await start({ maxLineBytes: 1024 })
    const client = await connect()
    const pending = client.call('echo', { blob: 'x'.repeat(2048) })
    const error = (await pending.catch((e: unknown) => e)) as ControlError
    expect(error).toMatchObject({ kind: 'unavailable', uncertain: true })
    expect(await client.closed).toMatch(/line over 1024 bytes/)
    const fresh = await connect()
    await expect(fresh.call('fast')).resolves.toBe('fast')
  })

  it('an oversize line of exactly the default cap plus one closes a raw connection', async () => {
    await start()
    const socket = await rawConnect()
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => received.push(chunk))
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()))
    socket.write('x'.repeat(MAX_LINE_BYTES + 1))
    await closed
    const reply = JSON.parse(Buffer.concat(received).toString('utf8'))
    expect(reply).toMatchObject({ id: null, error: { data: { kind: 'invalid_params' } } })
  })

  it('an answer over the cap becomes an internal error, and the connection lives on', async () => {
    await start()
    const client = await connect()
    await expect(client.call('big')).rejects.toMatchObject({ kind: 'internal' })
    await expect(client.call('fast')).resolves.toBe('fast')
  })

  it('a parse error is answered and the connection stays usable', async () => {
    await start()
    const socket = await rawConnect()
    const lines: string[] = []
    let buffer = ''
    const got = new Promise<void>((resolve) => {
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        const parts = buffer.split('\n')
        buffer = parts.pop() ?? ''
        lines.push(...parts)
        if (lines.length >= 2) resolve()
      })
    })
    socket.write('{not json\n{"jsonrpc":"2.0","id":7,"method":"fast"}\n')
    await got
    socket.destroy()
    expect(JSON.parse(lines[0]!)).toMatchObject({ id: null, error: { code: -32700, data: { kind: 'invalid_params' } } })
    expect(JSON.parse(lines[1]!)).toEqual({ jsonrpc: '2.0', id: 7, result: 'fast' })
  })

  it('streams are notifications on the caller’s connection, and stop when it closes', async () => {
    await start()
    const client = await connect()
    const items: unknown[] = []
    const stream = await client.subscribe('events.watch', {}, (params) => items.push(params))
    expect(stream.result).toEqual({ watching: true })
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(items[0]).toEqual({ n: 0 })
    expect(items.length).toBeGreaterThan(2)
    stream.close()
    const count = items.length
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(items.length).toBe(count)
  })

  it('a call with no answer in time fails uncertain; a close before the answer fails uncertain', async () => {
    await start()
    const client = await connect()
    const error = (await client.call('never', undefined, { timeoutMs: 50 }).catch((e: unknown) => e)) as ControlError
    expect(error).toMatchObject({ kind: 'unavailable', uncertain: true })
    expect(error.message).toMatch(/no answer to never in 50 ms/)
    const pending = client.call('never')
    client.close()
    await expect(pending).rejects.toMatchObject({ uncertain: true })
    await expect(client.call('fast')).rejects.toMatchObject({ kind: 'unavailable', uncertain: false })
  })

  it('connecting with nothing listening is unavailable', async () => {
    const error = await ControlClient.connect(path).catch((e: unknown) => e)
    expect(error).toMatchObject({ kind: 'unavailable' })
  })

  it('a stale socket is removed only after a connect to it failed; a live one is refused', async () => {
    await start()
    await expect(start()).rejects.toMatchObject({ kind: 'conflict' })
    await servers.pop()!.close()
    // A floor that died: a SIGKILLed process leaves its socket file behind, and nothing answers on it.
    const child = spawn(process.execPath, ['-e', LISTEN_THEN_WAIT, path], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()))
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    child.kill('SIGKILL')
    await exited
    expect((await stat(path)).isSocket()).toBe(true)
    await start()
    const client = await connect()
    await expect(client.call('fast')).resolves.toBe('fast')
  })

  it('a path that is not a socket is never removed', async () => {
    await start()
    await servers.pop()!.close()
    await writeFile(path, 'precious')
    await expect(start()).rejects.toMatchObject({ kind: 'conflict' })
    await expect(stat(path)).resolves.toMatchObject({ size: 8 })
  })

  it('refuses a socket path over 107 bytes', async () => {
    const long = join(root, 'd'.repeat(120), 'x.sock')
    await expect(createControlServer({ path: long, onHello: () => ({ identity: {}, result: {} }), dispatch: () => null })).rejects.toThrow(
      /107-byte limit/,
    )
  })

  it('close removes the socket and ends every connection', async () => {
    const server = await start()
    const client = await connect()
    await client.call('fast')
    servers.pop()
    await server.close()
    expect(await client.closed).toMatch(/closed/)
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
