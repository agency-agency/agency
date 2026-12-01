// Donor: scripts/test-proxy-environment.ts, for the shape (a Vitest setup file that fixes the proxy environment every
// suite starts in); agency's own otherwise; the rule it holds is Tom's: tests never depend on GitHub or the public npm registry.
//
// The library of the network guard (its wiring is network-guard.setup.ts). Every child process a suite starts (a core, a pnpm it runs, a Git it runs, a
// stand-in server) copies this process's environment, so the proxy names below reach all of them. They name a trap that
// this process opens on a loopback port the system picks. The loopback hosts are on `NO_PROXY`, so the suite's own
// stand-ins are reached directly and never touch the trap; any other host is sent to the trap by agency's own resolver
// (packages/util/http-proxy), by pnpm and by Git. The trap answers 502 at once, so the caller fails fast and does not
// wait on a network, and it records what was asked for. A test then fails with the list. A suite that really needs a
// non-loopback host has no place in this configuration.
//
// What it does not see: a client that ignores the proxy names (ssh, a raw socket). Those are not used by any suite here
// (the ssh stand-in of line 10 pinned is a loopback command, not a connection).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'

/** Hosts a suite may reach: its own stand-ins. */
export const LOOPBACK = 'localhost,127.0.0.1,::1,[::1]'

/** One request the trap saw: what a client asked a proxy to reach. */
export interface Attempt { method: string; target: string }

/** A trap on a loopback port, and what it has seen. */
export interface Trap { url: string; seen: Attempt[]; close(): Promise<void> }

/**
 * Open the trap: an HTTP proxy that refuses everything and records it.
 * @returns the trap, listening on 127.0.0.1 at a port the system chose.
 */
export async function openTrap(): Promise<Trap> {
  const seen: Attempt[] = []
  const sockets = new Set<Socket>()
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    seen.push({ method: request.method ?? '', target: request.url ?? '' })
    response.writeHead(502, { 'content-type': 'text/plain', connection: 'close' })
    response.end('refused: this test run reaches no host but loopback\n')
  })
  // HTTPS goes through CONNECT, which Node does not hand to the request handler.
  server.on('connect', (request: IncomingMessage, socket: Socket) => {
    seen.push({ method: 'CONNECT', target: request.url ?? '' })
    socket.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
  })
  server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => { sockets.delete(socket) }) })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  return {
    url, seen,
    close: () => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => { resolve() }) }),
  }
}

/**
 * The environment a child must have so that every non-loopback request goes to the trap.
 * @param url - the trap's address.
 * @returns names and values, for `Object.assign(process.env, …)`.
 */
export function guardEnvironment(url: string): Record<string, string> {
  const names: Record<string, string> = {}
  for (const name of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'npm_config_proxy', 'npm_config_https_proxy', 'npm_config_http_proxy']) names[name] = url
  for (const name of ['no_proxy', 'NO_PROXY', 'npm_config_noproxy']) names[name] = LOOPBACK
  // Node's own fetch reads the names only when it is told to, at the child's start.
  names.NODE_USE_ENV_PROXY = '1'
  // pnpm asks the npm registry whether it is out of date after an install. That is pnpm's own errand, not what a suite
  // proves, and it would be the one request every install-from-folder suite makes.
  names.npm_config_update_notifier = 'false'
  names.pnpm_config_update_notifier = 'false'
  return names
}

/**
 * An environment without the proxy names the guard gave, for the one core whose stop time is what a test measures: a core
 * with a proxy policy waits for a request in flight when it stops (packages/util/http-proxy install.ts closes its
 * dispatcher rather than destroying it), up to the process's own 5 s limit, where a core without one stops at once.
 * @param env - the environment a child would have.
 * @returns a copy with the proxy names removed; the rest, the update notice setting included, stays.
 */
export function unguarded(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env }
  for (const name of Object.keys(guardEnvironment(''))) {
    if (!name.endsWith('update_notifier')) Reflect.deleteProperty(copy, name)
  }
  return copy
}

/** The message a failing test carries. */
export function describeAttempts(attempts: readonly Attempt[]): string {
  return `reached a host that is not loopback (tests never depend on a network):\n${attempts.map(a => `  ${a.method} ${a.target}`).join('\n')}`
}
