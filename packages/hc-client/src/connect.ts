// The floor's way to reach hc: one HcConnection straight to the core's socket, resolved as hc resolves it
// (endpoint.ts). It never starts a core: with none listening, every call fails with HcError `no_core` until
// one is up (the declared hc-core.service), and the next call connects again.

import { HcConnection, type HcConnectionOptions } from './connection.ts'
import { coreSocket } from './endpoint.ts'
import { socketTransport } from './transport-socket.ts'

export interface ConnectHcOptions extends HcConnectionOptions {
  /** the socket to use; default: HC_SOCKET, config.toml `socket`, else `$XDG_RUNTIME_DIR/herdr-core/<HC_SESSION|default>.sock` */
  socket?: string
  /** the environment the socket is resolved in (default this process's) */
  env?: Record<string, string | undefined>
}

export function connectHc(options: ConnectHcOptions = {}): HcConnection {
  const { socket, env, ...connection } = options
  const path = socket ?? coreSocket(env ? { env } : {}).path
  return new HcConnection(() => socketTransport(path), connection)
}
