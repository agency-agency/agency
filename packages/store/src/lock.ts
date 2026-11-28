// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/infra/lock.ts
// Changed: `holdDirectory` joins the wait and the lock in one call and names the directory when another floor holds it.
/**
 * The one directory lock: a proper-lockfile lock of the state directory and of the scheduled inbox. When a lock counts as
 * stale, the bounded wait for a lock a killed process left, and the failure that names the directory a second floor met.
 */
import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, lockSync } from 'proper-lockfile'

/** Age at which a lock that its holder stopped refreshing counts as left by a process that died (proper-lockfile `stale`). */
export const LOCK_STALE_MS = 30_000

/** A directory another live process holds, still held when the wait was over. `code` is `DIRECTORY_HELD`. */
export class DirectoryHeld extends Error {
  readonly code = 'DIRECTORY_HELD'
  constructor(readonly directory: string, readonly what: string, cause: unknown) {
    super(`The ${what} ${directory} is held by another floor: ${(cause as Error).message}`, { cause })
    this.name = 'DirectoryHeld'
  }
}

/** What {@link holdDirectory} needs to know of the directory and of the one waiting for it. */
export interface HoldOptions {
  /** What the directory is, for the message that names it: `state directory`, `inbox`. */
  what: string
  /** How long to wait for a lock a killed process left to go stale, in milliseconds; `0` refuses at once. */
  waitMs: number
  /** Ends the wait; {@link holdDirectory} then returns undefined and takes nothing. */
  signal: AbortSignal
  /** Called, from proper-lockfile's own timer, when the lock is lost or taken over while held. */
  onCompromised: (error: Error) => void
}

/**
 * Wait, for at most `waitMs`, until no live process holds the lock of `path`. A process killed before its shutdown leaves its lock
 * behind until it goes stale, so a start right after such a kill takes it over instead of failing. Returns when the lock is free, the time
 * is up or `signal` aborts; `holdDirectory` then takes the lock itself and refuses a holder that is still alive.
 */
async function lockReleased(path: string, waitMs: number, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + waitMs
  while (!signal.aborted && Date.now() < deadline && existsSync(path) && await check(path, { stale: LOCK_STALE_MS })) {
    await sleep(Math.min(1_000, deadline - Date.now()), undefined, { signal }).catch(() => { /* Aborted: the loop ends. */ })
  }
}

/**
 * Hold the directory `path` (which must exist): the one place that takes a directory lock. It waits within `waitMs` for a lock a
 * killed process left, then takes the lock, so one process works in the directory.
 * @param path - the directory to hold.
 * @param options - what the directory is called in a refusal, the wait, its abort and the lost-lock callback.
 * @returns the release, or undefined when `signal` aborted during the wait.
 * @throws {DirectoryHeld} when a live process still holds it; the message names the directory. Any other failure of the lock passes through.
 */
export async function holdDirectory(path: string, options: HoldOptions): Promise<(() => void) | undefined> {
  await lockReleased(path, options.waitMs, options.signal)
  if (options.signal.aborted) return undefined
  try {
    return lockSync(path, { stale: LOCK_STALE_MS, onCompromised: options.onCompromised })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw new DirectoryHeld(path, options.what, error)
    throw error
  }
}
