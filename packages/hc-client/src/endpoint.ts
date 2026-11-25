// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-socket.ts
// Changed: no herdr-sidebar or test-session imports (a 20-line read of config.toml's top-level `socket`, a realpath compare); no Windows pipe; the holder path and the 107-byte limit of herdr-core paths.rs.
/**
 * Where the core of this environment listens, as hc works it out (herdr-core paths.rs +
 * platform/unix.rs: endpoints), and whether its socket file is there. It reads hc's config.toml and
 * the home of the user and nothing more; it never connects.
 */

import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

type Env = Record<string, string | undefined>

/** The longest unix socket path Linux takes (sun_path less its terminating NUL). */
export const SOCKET_PATH_MAX = 107
/** config.toml is read only when it is a regular file of a config's size. */
const CONFIG_MAX_BYTES = 1024 * 1024

export interface CoreSocketOptions {
  env?: Env
  home?: string
  /** `/run/user/<uid>` when that folder exists, else null: hc's runtime dir without XDG_RUNTIME_DIR */
  userRuntimeDir?: string | null
}

export interface CoreSocket {
  session: string
  path: string
  /** the socket file is there; it is never connected to, so a core that died may leave one */
  running: boolean
}

/**
 * Where the core of this environment listens: HC_SOCKET, else `socket` in its config.toml, else
 * `<session>.sock` in herdr-core under the runtime dir (XDG_RUNTIME_DIR, else /run/user/<uid>), else
 * beside the state in `$XDG_STATE_HOME/herdr-core/<session>/`. The session is HC_SESSION, else `default`.
 */
export function coreSocket(options: CoreSocketOptions = {}): CoreSocket {
  const env = options.env ?? process.env
  const home = options.home ?? (env['HOME'] || homedir())
  const session = env['HC_SESSION']?.trim() || 'default'
  const config = join(env['XDG_CONFIG_HOME'] || join(home, '.config'), 'herdr-core', 'config.toml')
  const state = join(env['XDG_STATE_HOME'] || join(home, '.local', 'state'), 'herdr-core', session)
  const run = runtimeDir(env, options)
  const path = env['HC_SOCKET'] || configuredSocket(config) || (run === null ? join(state, `${session}.sock`) : join(run, 'herdr-core', `${session}.sock`))
  return { session, path, running: exists(path) }
}

/**
 * The holder socket hc derives from a core socket (paths.rs): beside an explicit socket as
 * `<name>.holder.sock`, else `<session>.holder.sock` in the runtime dir. Each holder adds `.<8 hex>`.
 */
export function holderSocket(socket: string, explicit: boolean, session: string): string {
  if (explicit) return join(dirname(socket), `${basename(socket).replace(/\.sock$/, '')}.holder.sock`)
  return join(dirname(socket), `${session}.holder.sock`)
}

/**
 * Why hc could not serve a socket at `path`, or null: the longest path hc makes from it (a holder's,
 * `<name>.holder.<8 hex>.sock`) must fit Linux's 107 bytes, as hc itself refuses (kind `usage`).
 */
export function socketPathProblem(path: string, session = 'default', explicit = true): string | null {
  const holder = holderSocket(path, explicit, session).replace(/\.sock$/, '.00000000.sock')
  const longest = [path, holder].sort((a, b) => Buffer.byteLength(b) - Buffer.byteLength(a))[0]!
  const bytes = Buffer.byteLength(longest)
  return bytes > SOCKET_PATH_MAX ? `${longest} is ${bytes} bytes, over the ${SOCKET_PATH_MAX}-byte socket path limit` : null
}

/** One spelling of a socket: absolute, through the links of its folder. */
export function sameSocket(path: string): string {
  const absolute = resolve(path)
  try {
    return join(realpathSync(dirname(absolute)), basename(absolute))
  } catch {
    return absolute
  }
}

/**
 * Whether hc in `env` would reach the user's default core: the one this process's environment, or its
 * owner's home, names when no HC_SOCKET or HC_SESSION does.
 */
export function userCore(env: Env): boolean {
  const unnamed = { ...process.env, HC_SOCKET: undefined, HC_SESSION: undefined }
  const defaults = [coreSocket({ env: unnamed }).path, coreSocket({ env: unnamed, home: homedir() }).path].map(sameSocket)
  return defaults.includes(sameSocket(coreSocket({ env }).path))
}

function runtimeDir(env: Env, options: CoreSocketOptions): string | null {
  if (env['XDG_RUNTIME_DIR']) return env['XDG_RUNTIME_DIR']
  if (options.userRuntimeDir !== undefined) return options.userRuntimeDir
  const uid = process.getuid?.()
  if (uid === undefined) return null
  const dir = `/run/user/${uid}`
  try {
    return statSync(dir).isDirectory() ? dir : null
  } catch {
    return null
  }
}

/** `socket` at the top level of hc's config.toml (before any `[table]`), when it sets one. */
export function configuredSocket(config: string): string | null {
  let text: string
  try {
    const stat = statSync(config)
    if (!stat.isFile() || stat.size > CONFIG_MAX_BYTES) return null
    text = readFileSync(config, 'utf8')
  } catch {
    return null
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('[')) return null
    const match = /^socket\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(line)
    if (!match) continue
    const value = match[1] !== undefined ? unescapeBasic(match[1]) : match[2]!
    return value === '' ? null : value
  }
  return null
}

function unescapeBasic(value: string): string {
  return value.replace(/\\(["\\])/g, '$1')
}

function exists(path: string): boolean {
  try {
    statSync(path)
    return true
  } catch {
    return false
  }
}

/** hc's rule for a session name (paths.rs): 1-64 of `A-Za-z0-9_.-`, never `.` or `..`. */
export function plainSession(session: string): string | null {
  return /^[A-Za-z0-9_.-]{1,64}$/.test(session) && session !== '.' && session !== '..' ? session : null
}
