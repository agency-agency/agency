// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/control/src/env.ts
// Changed: the one environment scheme for the joined program: the floor's names (AGENCY_FLOOR_SOCKET, the agency-floor socket directory, the worker-only sibling socket and the worker's launch variables); the core's AGENCY_CORE_SOCKET, its agency-core directory and its state-home fallback are gone.
import { chmod, lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

export const ENV = {
  /**
   * The control socket path; overrides the default below. In a worker's terminal the floor sets it to the worker-only
   * socket beside it (`workerSocketPath`), so the worker's `agency` and `agency mcp` reach only that one.
   */
  socket: 'AGENCY_FLOOR_SOCKET',
  /** A worker's launch token file (see token.ts). */
  tokenFile: 'AGENCY_FLOOR_TOKEN_FILE',
  /**
   * The same file under a name no credential scrub matches. Harnesses drop names like /KEY|PASSWORD|SECRET|TOKEN/i from
   * what their tools run (dsh 0.2.2's dsh-subprocess, measured in H1: its bash never sees AGENCY_FLOOR_TOKEN_FILE), and
   * the value is a path, not a secret. Readers take `tokenFile` first, then this one (`tokenFileOf`).
   */
  launchFile: 'AGENCY_FLOOR_LAUNCH_FILE',
  ticket: 'AGENCY_TICKET',
  assignment: 'AGENCY_ASSIGNMENT',
  worker: 'AGENCY_WORKER',
  recipe: 'AGENCY_RECIPE',
  /** The profile home (`profiles/<name>/...`), default `~/.local/state/agency-floor`. */
  home: 'AGENCY_FLOOR_HOME',
  /** Set by hc inside every terminal: the caller's own terminal id, sent in `hello`. */
  terminal: 'HC_TERMINAL_ID',
} as const

/** The longest unix socket path Linux accepts (`sun_path` is 108 bytes with its NUL). */
export const SOCKET_PATH_MAX = 107

/** The directory under `$XDG_RUNTIME_DIR` that holds the floor's control sockets (mode 0700). */
export const SOCKET_DIR = 'agency-floor'

/**
 * What the worker-only socket's name ends with: `<profile>.sock` has `<profile>.worker.sock` beside it. A sandbox may bind
 * a socket of this name into a worker; it never binds the person's.
 */
export const WORKER_SOCKET_SUFFIX = '.worker.sock'

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export type Env = Readonly<Record<string, string | undefined>>

/** Throws unless `path` fits a unix socket address. */
export function checkSocketPath(path: string): string {
  const bytes = Buffer.byteLength(path, 'utf8')
  if (bytes > SOCKET_PATH_MAX) {
    throw new Error(`control socket path is ${bytes} bytes, over the ${SOCKET_PATH_MAX}-byte limit: ${path}`)
  }
  return path
}

/**
 * `$AGENCY_FLOOR_SOCKET`, else `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`. There is no fallback outside the
 * runtime dir: without either variable it throws.
 */
export function controlSocketPath(options: { profile: string; env?: Env }): string {
  const env = options.env ?? process.env
  const explicit = env[ENV.socket]
  if (explicit !== undefined && explicit !== '') return checkSocketPath(explicit)
  if (!PROFILE.test(options.profile)) {
    throw new Error(`profile name ${JSON.stringify(options.profile)} must be [A-Za-z0-9._-], starting alphanumeric`)
  }
  // `x.worker`'s own socket would be the name of profile x's worker-only socket.
  if (options.profile.endsWith('.worker')) throw new Error(`profile name ${JSON.stringify(options.profile)} must not end in .worker`)
  const runtime = env.XDG_RUNTIME_DIR
  if (runtime === undefined || runtime === '') {
    throw new Error(`neither ${ENV.socket} nor XDG_RUNTIME_DIR is set: no place for the control socket`)
  }
  return checkSocketPath(join(runtime, SOCKET_DIR, `${options.profile}.sock`))
}

/**
 * The worker-only control socket beside the control socket `path`: `<dir>/<name>.sock` is `<dir>/<name>.worker.sock`, and
 * a path without `.sock` gets the suffix appended. It refuses a `hello` without a terminal and its launch token, and
 * answers only the worker methods (R22); the floor hands it to its workers as `AGENCY_FLOOR_SOCKET`.
 * @throws when the result is over the socket path limit.
 */
export function workerSocketPath(path: string): string {
  const base = path.endsWith('.sock') ? path.slice(0, -'.sock'.length) : path
  return checkSocketPath(`${base}${WORKER_SOCKET_SUFFIX}`)
}

export interface WorkerEnvValues {
  /** The socket the worker reaches the floor on: the worker-only one for a Ticket's worker, the floor's own for the brain. */
  socket: string
  tokenFile: string
  ticket?: string
  assignment?: string
  worker: string
  recipe?: string
}

/** A worker's launch token file from its environment: `AGENCY_FLOOR_TOKEN_FILE`, else `AGENCY_FLOOR_LAUNCH_FILE`. */
export function tokenFileOf(env: Env): string | undefined {
  for (const name of [ENV.tokenFile, ENV.launchFile]) {
    const value = env[name]
    if (value !== undefined && value !== '') return value
  }
  return undefined
}

/** The `AGENCY_*` variables a worker's terminal gets at launch. */
export function workerEnv(values: WorkerEnvValues): Record<string, string> {
  const env: Record<string, string> = {
    [ENV.socket]: values.socket,
    [ENV.tokenFile]: values.tokenFile,
    [ENV.launchFile]: values.tokenFile,
    [ENV.worker]: values.worker,
  }
  if (values.ticket !== undefined) env[ENV.ticket] = values.ticket
  if (values.assignment !== undefined) env[ENV.assignment] = values.assignment
  if (values.recipe !== undefined) env[ENV.recipe] = values.recipe
  return env
}

/** Make `dir` a directory of ours with mode 0700: created when missing, tightened when wider, refused when foreign. */
export async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await lstat(dir)
  if (!info.isDirectory()) throw new Error(`${dir} is not a directory`)
  const uid = process.getuid?.()
  if (uid !== undefined && info.uid !== uid) throw new Error(`${dir} belongs to uid ${info.uid}, not ${uid}`)
  if ((info.mode & 0o777) !== 0o700) await chmod(dir, 0o700)
}
