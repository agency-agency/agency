// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/experimental/cua-macos/src/shared-native.ts:143-150 (the per-user directory under the literal /tmp, mode 0700, owner-checked, refused otherwise) and Swift SharedHelperRuntime.swift:48-50 (path bytes < sizeof(sun_path)); agency-agency/agency@0c1631b (nov-spike) packages/agency/rpc/src/env.ts (AGENCY_CORE_SOCKET, the profile-name rule, checkSocketPath); agency-agency/agency@15f5481 packages/agency/rpc/src/env.ts, the prototype's first one (`$XDG_RUNTIME_DIR/agency-core/<profile>.sock` when XDG_RUNTIME_DIR is set, CORE_SOCKET_DIR = 'agency-core').
// Changed: the directory is $XDG_RUNTIME_DIR/agency-core when XDG_RUNTIME_DIR is set and not empty (the first prototype's rule: a folder under `/tmp` can be cleaned while a long-running core uses it), else /tmp/agency-core-<uid>, on Linux and macOS alike (never TMPDIR, never the prototype's socket folder, no fallback under XDG_STATE_HOME); the limit is per system, 108 and 104 bytes of sun_path, and the path must be shorter; a directory that is not owned by the user with mode 0700 is refused, not tightened; the prototype's worker socket, ENV table, token file and SOCKET_DIR are gone.
import { mkdir, lstat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { HarnessError } from '@agency-agency/error'

/** The environment variable that names the socket path outright; it wins over the path rule. */
export const SOCKET_ENV = 'AGENCY_CORE_SOCKET'

/** `sizeof(sun_path)` by system: the socket path in bytes must be shorter than this (DSH's Swift rule, `<`). */
const SUN_PATH_BYTES: Readonly<Record<string, number>> = { linux: 108, darwin: 104 }

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export type Env = Readonly<Record<string, string | undefined>>

/**
 * `sizeof(sun_path)` of `platform`.
 * @throws when the system is neither Linux nor macOS.
 */
export function sunPathBytes(platform: string = process.platform): number {
  const bytes = SUN_PATH_BYTES[platform]
  if (bytes === undefined) throw new HarnessError(`agency core socket: ${platform} is not a system with a known socket path size`, 'SOCKET_PLATFORM')
  return bytes
}

/** Throws unless `path` is shorter, in UTF-8 bytes, than `sun_path` on `platform`. */
export function checkSocketPath(path: string, platform: string = process.platform): string {
  const limit = sunPathBytes(platform)
  const bytes = Buffer.byteLength(path, 'utf8')
  if (bytes >= limit) {
    throw new HarnessError(`agency core socket path is ${bytes} bytes, not under the ${limit}-byte sun_path of ${platform}: ${path}`, 'SOCKET_PATH_LENGTH')
  }
  return path
}

/** The folder of core sockets under `$XDG_RUNTIME_DIR`: the first prototype's `CORE_SOCKET_DIR`. */
const RUNTIME_SOCKET_DIR = 'agency-core'

/** The per-user directory of core sockets without `XDG_RUNTIME_DIR`: `/tmp/agency-core-<uid>`, the shape of DSH's `/tmp/dsh-cua-<uid>`. */
export function socketDirectory(uid: number = userInfo().uid): string {
  return `/tmp/agency-core-${uid}`
}

export interface SocketPathOptions {
  /** The profile the core runs; required unless `$AGENCY_CORE_SOCKET` is set. */
  profile?: string | undefined
  env?: Env
  uid?: number
  platform?: string
}

/**
 * `$AGENCY_CORE_SOCKET` when set and not empty; else `$XDG_RUNTIME_DIR/agency-core/<profile>.sock` when
 * `XDG_RUNTIME_DIR` is set and not empty; else `/tmp/agency-core-<uid>/<profile>.sock`. The same on Linux and macOS
 * (which has no `XDG_RUNTIME_DIR`), whatever `TMPDIR` is.
 * @throws when the path does not fit `sun_path`, or the profile is missing or not a name that stays one path segment.
 */
export function controlSocketPath(options: SocketPathOptions = {}): string {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const explicit = env[SOCKET_ENV]
  if (explicit !== undefined && explicit !== '') return checkSocketPath(explicit, platform)
  const profile = options.profile
  if (profile === undefined) {
    throw new HarnessError(`agency core socket: no profile name and ${SOCKET_ENV} is not set`, 'SOCKET_PROFILE')
  }
  if (!PROFILE.test(profile)) {
    throw new HarnessError(`profile name ${JSON.stringify(profile)} must be [A-Za-z0-9._-], starting alphanumeric, to name a socket`, 'SOCKET_PROFILE')
  }
  const runtime = env.XDG_RUNTIME_DIR
  if (runtime !== undefined && runtime !== '') return checkSocketPath(join(runtime, RUNTIME_SOCKET_DIR, `${profile}.sock`), platform)
  return checkSocketPath(join(socketDirectory(options.uid), `${profile}.sock`), platform)
}

/**
 * Make `dir` a directory of ours with mode 0700: created when missing, and refused unless it is a real directory owned
 * by the user with mode 0700 (DSH's cua rule; the prototype tightened a wider one).
 */
export async function privateDir(dir: string): Promise<void> {
  const uid = userInfo().uid
  try { await mkdir(dir, { recursive: true, mode: 0o700 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const info = await lstat(dir)
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777) !== 0o700) {
    throw new HarnessError(`${dir} must be a real directory owned by the current user with mode 0700`, 'SOCKET_DIRECTORY')
  }
}
