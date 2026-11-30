// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/rpc/test/server.spec.ts (socket 0600 in a 0700 directory; a stale socket removed only after a failed connect and a live one refused; a path that is not a socket never removed; the length refused; close removes the socket).
// Changed: the control client, hello, identity, token, cap, stream and timeout cases are dropped; a socket that is not owned with mode 0600 is refused (DSH's SharedHelperRuntime.swift:244-255); the inode guard on close is gone (see server.ts); two simultaneous starts give one core (the withFileLock the Swift code takes with flock); the connection is a plain net socket; new: a real bind one byte under sun_path of this system, and a path with spaces.
import { spawn } from 'node:child_process'
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Socket } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listenOnSocket, sunPathBytes } from '../src/index.ts'
import type { SocketServer } from '../src/index.ts'

const LISTEN_THEN_WAIT = "require('node:net').createServer().listen(process.argv[1], () => { require('node:fs').chmodSync(process.argv[1], 0o600); process.stdout.write('up') })"

let root: string
let path: string
const servers: SocketServer[] = []

beforeEach(async () => {
  root = await mkdtemp('/tmp/agency-rpc-')
  path = join(root, 'run', 'test.sock')
})

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  await rm(root, { recursive: true, force: true })
})

async function start(at = path): Promise<SocketServer> {
  const server = await listenOnSocket({ path: at, onConnection: (socket) => { socket.on('data', chunk => socket.write(chunk)) } })
  servers.push(server)
  return server
}

function connect(at = path): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(at)
    socket.once('connect', () => resolve(socket))
    socket.once('error', reject)
  })
}

async function echoes(socket: Socket): Promise<string> {
  return new Promise((resolve) => {
    socket.once('data', chunk => resolve(String(chunk)))
    socket.write('ping')
  })
}

/** A socket file left by a process that died: a SIGKILLed listener keeps its file and nothing answers on it. */
async function leaveStaleSocket(at: string): Promise<void> {
  const child = spawn(process.execPath, ['-e', LISTEN_THEN_WAIT, at], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()))
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill('SIGKILL')
  await exited
  expect((await stat(at)).isSocket()).toBe(true)
}

describe('listenOnSocket', () => {
  it('serves a connection on a socket that is 0600 inside a 0700 directory', async () => {
    await start()
    expect((await stat(join(root, 'run'))).mode & 0o777).toBe(0o700)
    const info = await stat(path)
    expect(info.isSocket()).toBe(true)
    expect(info.mode & 0o777).toBe(0o600)
    const socket = await connect()
    expect(await echoes(socket)).toBe('ping')
    socket.destroy()
  })

  it('refuses a directory that is wider than 0700 rather than tightening it', async () => {
    await chmod(root, 0o755)
    await expect(start(join(root, 'ping.sock'))).rejects.toMatchObject({ code: 'SOCKET_DIRECTORY' })
    expect((await stat(root)).mode & 0o777).toBe(0o755)
  })

  it('removes a stale socket only after a connect to it failed, and refuses a live one', async () => {
    await start()
    await expect(start()).rejects.toMatchObject({ code: 'CORE_RUNNING', message: expect.stringContaining('a core already listens on') })
    await servers.pop()!.close()
    await leaveStaleSocket(path)
    const again = await start()
    const socket = await connect()
    expect(await echoes(socket)).toBe('ping')
    socket.destroy()
    expect(again.path).toBe(path)
  })

  it('leaves a live core answering when a second start is refused', async () => {
    await start()
    await expect(start()).rejects.toMatchObject({ code: 'CORE_RUNNING' })
    const socket = await connect()
    expect(await echoes(socket)).toBe('ping')
    socket.destroy()
  })

  it('gives one core when several start at once, and the others are told a core runs', async () => {
    for (let round = 0; round < 5; round++) {
      const results = await Promise.allSettled(Array.from({ length: 6 }, () => start()))
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      for (const result of results) {
        if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'CORE_RUNNING' })
      }
      const socket = await connect()
      expect(await echoes(socket)).toBe('ping')
      socket.destroy()
      await servers.pop()!.close()
    }
  })

  it('never removes a path that is not a socket', async () => {
    await start()
    await servers.pop()!.close()
    await writeFile(path, 'precious')
    await expect(start()).rejects.toMatchObject({ code: 'SOCKET_NOT_OWNED' })
    await expect(stat(path)).resolves.toMatchObject({ size: 8 })
  })

  it('never removes a socket that is not mode 0600, which it does not take to be its own', async () => {
    await start()
    await servers.pop()!.close()
    await leaveStaleSocket(path)
    await chmod(path, 0o666)
    await expect(start()).rejects.toMatchObject({ code: 'SOCKET_NOT_OWNED' })
    expect((await stat(path)).isSocket()).toBe(true)
  })

  it('refuses a socket path that is not shorter than sun_path', async () => {
    await expect(start(join(root, 'd'.repeat(120), 'x.sock'))).rejects.toMatchObject({ code: 'SOCKET_PATH_LENGTH' })
  })

  it('binds a path one byte shorter than sun_path on this system, and refuses one byte more before binding', async () => {
    const limit = sunPathBytes()
    const dir = join(root, 'l')
    const name = (bytes: number) => join(dir, `${'n'.repeat(bytes - Buffer.byteLength(`${dir}/`) - '.sock'.length)}.sock`)
    const longest = name(limit - 1)
    expect(Buffer.byteLength(longest)).toBe(limit - 1)
    await start(longest)
    const socket = await connect(longest)
    expect(await echoes(socket)).toBe('ping')
    socket.destroy()
    const over = name(limit)
    await expect(start(over)).rejects.toMatchObject({ code: 'SOCKET_PATH_LENGTH' })
    await expect(stat(over)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('serves on a path with spaces in it', async () => {
    const spaced = join(root, 'a folder', 'core one.sock')
    await start(spaced)
    expect((await stat(join(root, 'a folder'))).mode & 0o777).toBe(0o700)
    expect((await stat(spaced)).mode & 0o777).toBe(0o600)
    const socket = await connect(spaced)
    expect(await echoes(socket)).toBe('ping')
    socket.destroy()
  })

  it('keeps no lock file after it starts', async () => {
    await start()
    await expect(stat(`${path}.lock`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('removes the socket on close and ends every open connection', async () => {
    const server = await start()
    const socket = await connect()
    expect(await echoes(socket)).toBe('ping')
    expect(server.connections).toBe(1)
    const ended = new Promise<void>((resolve) => socket.once('close', () => resolve()))
    servers.pop()
    await server.close()
    await ended
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await server.close()
  })
})
