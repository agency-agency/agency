// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/socket-transport.ts
// Changed: node:net instead of the Bun socket connect, and synchronous (the HcConnection spawn shape): a failed connect ends the line with `no_core` through `failure()`; the live-core refusal reads this package's test marker.
/**
 * A line to herdr-core straight over its socket, for a client that must never start a core: every
 * hc command but `--version`, `herdr-core connect` included (transport-spawn.ts), starts one when
 * none runs. Here a socket file that is missing, or that nobody listens on (a core that died leaves
 * its file), is an HcError `no_core`, and nothing is started. This is the floor's default transport.
 */

import { createConnection } from 'node:net'
import { coreSocket, userCore } from './endpoint.ts'
import type { HcTransport } from './connection.ts'
import { HcError } from './errors.ts'
import { liveCoreRefused } from './refusal.ts'

/** what a connect fails with when no core listens: no socket file, or a file nobody accepts on */
const NO_CORE = new Set(['ENOENT', 'ECONNREFUSED'])

/**
 * An HcTransport over the socket at `path`, by default the one this environment's core listens on
 * (coreSocket). Each call is one connect attempt, never retried here: when to reconnect is the
 * caller's policy (HcConnection connects again on its next call).
 */
export function socketTransport(path: string = coreSocket().path): HcTransport {
  // a process that asked for an isolated core never reaches the user's default one
  if (liveCoreRefused(process.env) && userCore({ HC_SOCKET: path })) {
    throw new HcError('live_core_refused', `a test asked for an isolated herdr-core, but ${path} is the user's own core: connect to a core of the test's own, or set FLOOR_ALLOW_LIVE_HC=1`)
  }
  let failure: HcError | undefined
  let ended = false
  let connected = false
  const { promise: exited, resolve: settle } = Promise.withResolvers<void>()
  let reading!: ReadableStreamDefaultController<Uint8Array>
  const socket = createConnection({ path })
  const readable = new ReadableStream<Uint8Array>({
    start: (controller) => {
      reading = controller
    },
    cancel: () => {
      socket.destroy()
    },
  })
  socket.on('connect', () => {
    connected = true
  })
  // a plain Uint8Array view: its slice() copies, where a Buffer's would alias node's pool
  socket.on('data', (chunk: Buffer) => reading.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)))
  socket.on('error', (error: NodeJS.ErrnoException) => {
    const code = error.code ?? ''
    if (failure) return
    failure = NO_CORE.has(code) && !connected
      ? new HcError('no_core', `no herdr-core listens at ${path} (${code})`)
      : new HcError('closed', `herdr-core's socket ${path} failed: ${code || error.message}`)
  })
  socket.on('close', () => {
    if (ended) return
    ended = true
    settle()
    // a reader that cancelled the stream closed it already
    try {
      reading.close()
    } catch {
      // cancelled
    }
  })
  return {
    readable,
    write: (bytes) => {
      // a closed socket takes no more: its end is reported through `exited`; net queues writes made before the connect
      if (!ended && !socket.destroyed) socket.write(bytes)
    },
    exited,
    kill: () => socket.destroy(),
    failure: () => failure,
  }
}
