// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/boot/hmr/src/watch-config.ts
// Ported: no Context, effect or Cordis logger (the launcher owns the watch, its disposal and its stderr lines); chokidar 4.0.3; the profile inputs fingerprint (hmr's lastInputs) added.
import { readFileSync, realpathSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { watch, type ChokidarOptions } from 'chokidar'
import { MANIFEST_KEY, type PackageJson } from './manifest.ts'
import type { Profile } from './profile.ts'

async function findWatchRoot(filename: string): Promise<{ filename: string; root: string; depth: number }> {
  let root = dirname(filename)
  let depth = 0
  while (true) {
    try {
      if (!(await stat(root)).isDirectory()) throw new Error(`config watch parent is not a directory: ${root}`)
      const canonicalRoot = await realpath(root)
      return { filename: resolve(canonicalRoot, relative(root, filename)), root: canonicalRoot, depth }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const parent = dirname(root)
      if (parent === root) throw error
      root = parent
      depth += 1
    }
  }
}

/**
 * Watch one config path and its parent chain without subscribing to sibling files or directories. Missing parents
 * are observed as they appear. Additions, changes and removals call `refresh`, serially: a change seen while a
 * refresh runs makes one more run after it, never a second one alongside it.
 * @param filename - absolute path of the file; it may not exist yet.
 * @param refresh - rebuilds from the file's current content.
 * @param warn - receives a refresh failure or a watcher error after startup.
 * @param options - chokidar options; write stabilisation (`awaitWriteFinish`) is on unless they turn it off.
 * @returns a disposer that closes the watcher and waits for the refresh in flight.
 * @throws when path resolution or watcher startup fails.
 */
export async function watchConfig(
  filename: string, refresh: () => Promise<void> | void, warn: (error: Error) => void, options: ChokidarOptions = {},
): Promise<() => Promise<void>> {
  const target = await findWatchRoot(filename)
  const { cwd: _cwd, ignored: _ignored, ...watchOptions } = options
  const watcher = watch(target.root, {
    // Stabilised events bypass chokidar's lossy 50 ms change-event throttle, and a half-written file is never read.
    awaitWriteFinish: true, ...watchOptions, depth: target.depth, ignoreInitial: false,
    ignored: (path) => {
      const remainder = relative(resolve(path), target.filename)
      return remainder === '..' || remainder.startsWith(`..${sep}`)
    },
  })
  const state = { dirty: false }
  let running: Promise<void> | undefined
  const onChange = (path: string): void => {
    const observed = resolve(path)
    if (observed !== filename && observed !== target.filename) return
    state.dirty = true
    if (running) return
    running = (async () => {
      while (state.dirty) {
        state.dirty = false
        try {
          await refresh()
        } catch (reason) {
          warn(reason instanceof Error ? reason : new Error(String(reason), { cause: reason }))
        }
      }
    })().finally(() => { running = undefined })
  }
  watcher.on('add', onChange)
  watcher.on('change', onChange)
  watcher.on('unlink', onChange)
  const ready = Promise.withResolvers<void>()
  let pending = true
  let disposed = false
  watcher.once('ready', () => { pending = false; ready.resolve() })
  const onError = (error: unknown): void => {
    // A watcher error after disposal is not actionable: this registration's path is gone and no refresh will run.
    if (disposed) return
    if (pending) {
      pending = false
      ready.reject(error)
    } else {
      warn(error instanceof Error ? error : new Error(String(error)))
    }
  }
  watcher.on('error', onError)
  const dispose = async (): Promise<void> => {
    disposed = true
    // close() drops every listener but can leave a scheduled write-settle poll; an 'error' it emits with no
    // listener would be rethrown as an uncaught exception, so re-attach across the close.
    const closing = watcher.close()
    watcher.on('error', onError)
    await closing
    await running
  }
  try {
    await ready.promise
    return dispose
  } catch (error) {
    await dispose()
    throw error
  }
}

function canonicalPath(filename: string): string {
  try {
    return realpathSync(filename)
  } catch {
    return resolve(filename)
  }
}

/**
 * The files a serving profile is recomposed from: its manifest (`agency.profile.bundles`), its own patch layer and
 * the `--patch` overlays. A file named twice, under any spelling, is listed once. Bundle patch files are not
 * watched: they belong to installed packages, and SIGHUP re-reads them.
 */
export function profileWatchFiles(profile: Pick<Profile, 'dir' | 'patchPath' | 'overlayPaths'>): string[] {
  const seen = new Set<string>()
  return [join(profile.dir, 'package.json'), profile.patchPath, ...profile.overlayPaths].filter((file) => {
    const canonical = canonicalPath(file)
    if (seen.has(canonical)) return false
    seen.add(canonical)
    return true
  })
}

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/**
 * What a recompose would read, as one string: the manifest's bundle list (its other fields, such as a pnpm
 * dependency edit, change nothing) and the text of every other watched file. Equal inputs mean the running tree is
 * current, so a watch event that changed nothing (the watcher's first `add`, a touch, a write of the same text)
 * does not recompose. A manifest that does not parse counts by its text, so the recompose that follows reports it.
 * @param files - as {@link profileWatchFiles} lists them: the manifest first.
 */
export function profileInputs(files: readonly string[]): string {
  return JSON.stringify(files.map((file, index) => {
    const text = readOrNull(file)
    if (index !== 0 || text === null) return text
    try {
      return { bundles: (JSON.parse(text) as PackageJson)[MANIFEST_KEY]?.profile?.bundles ?? null }
    } catch {
      return text
    }
  }))
}
