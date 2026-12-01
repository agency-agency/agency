// Donors: agency-agency/agency@0c1631b (nov-spike) packages/agency/rpc/src/server.ts (createControlServer's socket-file half: privateDir, clearStaleSocket, listen, chmod 0600; `answers`) and deepseek-ai/deepseek-harness@841f76d3 packages/experimental/cua-macos/native/Sources/CuaNative/SharedHelperRuntime.swift:244-268 (replace only an owned 0600 socket, refuse anything else; chmod 0600 after bind) with packages/util/atomic-write/src/index.ts withFileLock for the lock that Swift takes with flock.
// Changed: the unlink on close that checked the inode is gone, because libuv unlinks the path itself when a server closes (measured: a file put at the path after listen is removed too); the connection class, hello, identity, reply and pending caps, the line reader and the 1,000 ms probe timer are gone (each accepted socket goes to the caller, which gives it a JsonRpcLineTransport); the test of an owned socket is DSH's (socket, our uid, mode 0600) and comes before the probe; the start is serialized by withFileLock on the socket path, whose waiting default is DSH's; the refusal names the core where the prototype named its earlier product.
import { createConnection, createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { chmod, lstat, unlink } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { dirname } from 'node:path'
import { withFileLock } from '@agency-agency/atomic-write'
import { HarnessError } from '@agency-agency/error'
import { checkSocketPath, privateDir } from './env.ts'

export interface SocketServerOptions {
  path: string
  /** Each accepted connection. The caller owns the socket from here; `close` destroys the ones still open. */
  onConnection(socket: Socket): void
}

export interface SocketServer {
  readonly path: string
  readonly connections: number
  /** Stop listening and end every open connection; the socket file goes with the server (libuv unlinks the path on close). */
  close(): Promise<void>
}

/**
 * Listen on a Unix socket at `options.path`: the directory 0700 and ours, the socket 0600. A second listener on the
 * same path is refused while a first one answers; a socket nothing answers on is replaced if it is ours with mode 0600;
 * anything else at the path is never removed.
 * @throws {HarnessError} `SOCKET_PATH_LENGTH`, `SOCKET_DIRECTORY`, `SOCKET_NOT_OWNED` (not an owned 0600 socket) or `CORE_RUNNING` (something answers).
 */
export async function listenOnSocket(options: SocketServerOptions): Promise<SocketServer> {
  const path = checkSocketPath(options.path)
  await privateDir(dirname(path))
  const live = new Set<Socket>()
  const server = createServer((socket) => {
    live.add(socket)
    socket.once('close', () => live.delete(socket))
    options.onConnection(socket)
  })
  await withFileLock(path, async () => {
    await clearStaleSocket(path)
    await listen(server, path)
    await chmod(path, 0o600)
  })

  let closing: Promise<void> | undefined
  return {
    path,
    get connections() {
      return live.size
    },
    close() {
      closing ??= (async () => {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()))
        for (const socket of live) socket.destroy()
        // libuv unlinks the socket path when the server closes.
        await closed
      })()
      return closing
    },
  }
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

/** DSH's test of a socket that may be replaced: a socket, ours, mode 0600 (SharedHelperRuntime.swift:244-246). */
function isOwnedSocket(info: { isSocket(): boolean; uid: number; mode: number }): boolean {
  return info.isSocket() && info.uid === userInfo().uid && (info.mode & 0o777) === 0o600
}

/** Remove a socket left by a core that died, but only if it is an owned 0600 socket and a connect to it failed. */
async function clearStaleSocket(path: string): Promise<void> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (!isOwnedSocket(info)) throw new HarnessError(`${path} exists and is not an owned 0600 socket; refusing to replace it`, 'SOCKET_NOT_OWNED')
  if (await answers(path)) throw new HarnessError(`a core already listens on ${path}`, 'CORE_RUNNING')
  try {
    await unlink(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function answers(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createConnection(path)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve(false)
      else reject(error)
    })
  })
}
