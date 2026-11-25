// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/hc-connect.ts
// Changed: child_process.spawn instead of the Bun spawn; the floor's own variables (AGENCY_*, FLOOR_*) replace OVIS_*; the live-core refusal reads this package's test marker.
/**
 * `herdr-core connect` as a child process: the fallback transport (a remote core over ssh, or a
 * place with no socket path). `connect` STARTS A CORE when none answers, so use it only where
 * starting one is intended; the floor's default is transport-socket.ts. It refuses a test process
 * that would reach the user's own core, and keeps this service's own variables out of the
 * environment of a core it may start.
 */

import { spawn } from 'node:child_process'
import type { HcTransport } from './connection.ts'
import { userCore } from './endpoint.ts'
import { HcError } from './errors.ts'
import { liveCoreRefused } from './refusal.ts'

/**
 * This service's own variables (its port and address, the floor's settings and tokens) and the herdr
 * pane it may have been started from: a core that `connect` starts keeps its environment for every
 * terminal, where a dev server would take the floor's PORT and an agent would take a v1 pane's
 * reports. The rest is the user's (LANG, SHELL, …) and stays.
 */
export const SERVER_ENV = /^(?:PORT|HOST|AGENCY_.*|FLOOR_.*|HERDR_WEB_.*|HERDR_PLUGIN_.*|HERDR_(?:ENV|PANE_ID|TAB_ID|WORKSPACE_ID|SOCKET_PATH|AGENT|BIN_PATH))$/i

/** `env` (else this process's) without SERVER_ENV and without unset entries. */
export function connectEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !SERVER_ENV.test(entry[0])))
}

/** `<bin> connect` as a child process (in `env`, else this process's, either without SERVER_ENV). */
export function spawnTransport(bin: string, env?: Record<string, string | undefined>, args: string[] = ['connect']): HcTransport {
  if (liveCoreRefused(process.env) && userCore(env ?? process.env)) {
    throw new HcError('live_core_refused', 'a test asked for an isolated herdr-core, but herdr-core connect would reach the user\'s own core: give it HC_SOCKET or an HC_SESSION of its own, or set FLOOR_ALLOW_LIVE_HC=1')
  }
  let failure: HcError | undefined
  const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'], env: connectEnv(env ?? process.env) })
  let reading!: ReadableStreamDefaultController<Uint8Array>
  const readable = new ReadableStream<Uint8Array>({
    start: (controller) => {
      reading = controller
    },
    cancel: () => {
      child.kill()
    },
  })
  child.stdout.on('data', (chunk: Buffer) => reading.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)))
  child.stdout.on('end', () => {
    try {
      reading.close()
    } catch {
      // cancelled
    }
  })
  child.stdin.on('error', () => {
    // a child that exited takes no more: its end is reported through `exited`
  })
  const exited = new Promise<void>((resolve) => {
    child.on('error', (error: NodeJS.ErrnoException) => {
      failure = new HcError('closed', `hc could not be started (${bin}): ${error.code ?? error.message}`)
      try {
        reading.close()
      } catch {
        // closed already
      }
      resolve()
    })
    child.on('exit', () => resolve())
  })
  return {
    readable,
    write: (bytes) => {
      if (child.stdin.writable) child.stdin.write(bytes)
    },
    exited,
    kill: () => {
      child.kill()
    },
    failure: () => failure,
  }
}
