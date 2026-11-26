// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/util/home-paths/src/index.ts
// Changed: replaced dsh/agents/backup helpers with agency XDG categories, agencyPath and displayPath

import { opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

/** Environment variable that overrides the agency home. */
export const AGENCY_HOME_ENV = 'AGENCY_HOME'

/**
 * Give a native filesystem watcher one canonical spelling of a path, even
 * when its final components do not exist yet. The deepest existing ancestor
 * is resolved through {@link realpath}; when a suffix is missing, that
 * ancestor is also proved to be an enumerable directory before the suffix is
 * restored. This prevents Windows from treating a regular-file ancestor as
 * ordinary absence, and prevents short-name aliases from being mixed with
 * long paths emitted by the native watcher backend.
 * @param path - Watch target or root, resolved against the current directory.
 * @returns the target with its existing ancestor canonicalized.
 * @throws when ancestor traversal encounters an error other than absence, or
 * the existing ancestor of a missing suffix is not an enumerable directory.
 */
export async function canonicalizeWatchPath(path: string): Promise<string> {
  let current = resolve(path)
  const missing: string[] = []
  while (true) {
    try {
      const canonical = await realpath(current)
      if (missing.length > 0) {
        // A Windows file-as-parent probe reports ENOENT. Opening the resolved
        // ancestor preserves the cross-platform directory requirement.
        const directory = await opendir(canonical)
        await directory.close()
      }
      return join(canonical, ...missing.reverse())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const parent = dirname(current)
      /* v8 ignore next -- a filesystem root exists, so traversal resolves before this guard */
      if (parent === current) throw error
      missing.push(basename(current))
      current = parent
    }
  }
}

/**
 * Expand supported tilde prefixes against the operating-system home.
 * @param path - configured path that may begin with `~`, `~/`, or `~\`.
 * @returns the expanded path, or the original value when no supported prefix is present.
 */
export function expandHomePath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/** Category directory under an agency root, named after the XDG Base Directory kinds. */
export type PathCategory = 'config' | 'data' | 'state' | 'cache'

/** A category directory with optional explicit home and environment overrides. */
export interface AgencyPathOptions {
  /** Category directory to join under. */
  category: PathCategory
  /** Explicit agency-home override, which has highest precedence. */
  home?: string | undefined
  /** Environment mapping used to read `AGENCY_HOME` and XDG base directories. */
  env?: Record<string, string | undefined>
}

const XDG_HOME_ENV: Record<PathCategory, string> = {
  config: 'XDG_CONFIG_HOME',
  data: 'XDG_DATA_HOME',
  state: 'XDG_STATE_HOME',
  cache: 'XDG_CACHE_HOME',
}

const XDG_FALLBACK: Record<PathCategory, readonly string[]> = {
  config: ['.config'],
  data: ['.local', 'share'],
  state: ['.local', 'state'],
  cache: ['.cache'],
}

function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const value = env[name]
  return value !== undefined && value.trim().length > 0 ? value : undefined
}

function xdgBase(category: PathCategory, env: Record<string, string | undefined>): string {
  const configured = envValue(env, XDG_HOME_ENV[category])
  if (configured !== undefined) return resolve(expandHomePath(configured))
  return join(homedir(), ...XDG_FALLBACK[category]!)
}

/**
 * Join path segments onto one category directory of the agency home without
 * creating it.
 *
 * Precedence for the home is an explicit `home`, then `$AGENCY_HOME`, then the
 * XDG base directory for the category with `agency` appended. Empty or
 * whitespace-only environment values are treated as unset.
 * @param location - category under the resolved home, or a category with explicit overrides.
 * @param segments - path segments appended to the category directory; an empty list returns the directory itself.
 * @returns the normalized absolute path.
 */
export function agencyPath(location: PathCategory | AgencyPathOptions, ...segments: string[]): string {
  const options: AgencyPathOptions = typeof location === 'string' ? { category: location } : location
  const env = options.env ?? process.env
  const selected = options.home !== undefined ? options.home : envValue(env, AGENCY_HOME_ENV)
  if (selected !== undefined) {
    return join(resolve(expandHomePath(selected)), options.category, ...segments)
  }
  return join(xdgBase(options.category, env), 'agency', ...segments)
}

/**
 * Describe a path relative to the operating-system home for user-facing display.
 * @param path - absolute or relative path to label.
 * @returns `~` for the home itself, `~/...` for descendants, otherwise the original value.
 */
export function displayPath(path: string): string {
  const home = homedir()
  if (path === home) return '~'
  if (path.startsWith(`${home}/`) || path.startsWith(`${home}\\`)) return `~${path.slice(home.length)}`
  return path
}
