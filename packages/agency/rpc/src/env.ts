import { chmod, lstat, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type Env = Readonly<Record<string, string | undefined>>

export const SOCKET_PATH_MAX = 107

export const CORE_ENV = { socket: 'AGENCY_CORE_SOCKET' } as const

export const CORE_SOCKET_DIR = 'agency-core'

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Throws unless `path` fits a unix socket address. */
export function checkSocketPath(path: string): string {
  const bytes = Buffer.byteLength(path, 'utf8')
  if (bytes > SOCKET_PATH_MAX) {
    throw new Error(`control socket path is ${bytes} bytes, over the ${SOCKET_PATH_MAX}-byte limit: ${path}`)
  }
  return path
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

/**
 * Socket path for core: `$AGENCY_CORE_SOCKET`, else `$XDG_RUNTIME_DIR/agency-core/<profile>.sock`,
 * else fallback to `<state home>/agency/run/<profile>.sock`.
 */
export function coreSocketPath(options: { profile: string; env?: Env }): string {
  const env = options.env ?? process.env
  const explicit = env[CORE_ENV.socket]
  if (explicit !== undefined && explicit !== '') return checkSocketPath(explicit)
  if (!PROFILE.test(options.profile)) {
    throw new Error(`profile name ${JSON.stringify(options.profile)} must be [A-Za-z0-9._-], starting alphanumeric`)
  }
  const runtime = env.XDG_RUNTIME_DIR
  if (runtime !== undefined && runtime !== '') {
    return checkSocketPath(join(runtime, CORE_SOCKET_DIR, `${options.profile}.sock`))
  }
  const stateHome = env.XDG_STATE_HOME !== undefined && env.XDG_STATE_HOME !== ''
    ? env.XDG_STATE_HOME
    : join(homedir(), '.local', 'state')
  return checkSocketPath(join(stateHome, 'agency', 'run', `${options.profile}.sock`))
}
