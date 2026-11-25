// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/boot/app-boot/src/index.ts
// installFailLoud and FAIL_LOUD_RELEASE_TIMEOUT_MS near-verbatim; the startup-audit rejection coalescing is in audit.ts.
import { inspect } from 'node:util'
import { isAssembledRejection } from './audit.ts'

/** The two process events {@link installFailLoud} turns into a fatal exit. */
export type FailLoudEvent = 'unhandledRejection' | 'uncaughtException'

/** The slice of `process` {@link installFailLoud} needs, injectable so specs never exit the real process. */
export interface FailLoudProcess {
  on(event: FailLoudEvent, handler: (err: unknown) => void): unknown
  off(event: FailLoudEvent, handler: (err: unknown) => void): unknown
  stderr: { write(chunk: string): unknown }
  /** Terminate the process. A fake that returns lets the caller continue, which only a spec observes. */
  exit(code: number): void
}

/** How long {@link installFailLoud} waits for its release hook before exiting anyway. */
export const FAIL_LOUD_RELEASE_TIMEOUT_MS = 2_000

/**
 * Install before boot to turn an unhandled rejection or an uncaught exception, at any point in the process
 * lifetime, into one labelled stderr diagnostic and `exit(1)`. Control never returns to the failed operation:
 * only the throw site knows which state is intact.
 *
 * The diagnostic is `util.inspect(err)`, not `err.stack`, so a `node:fs` error's `code`, `syscall`, `path` and any
 * `cause` chain are kept. It is written before the release, so a hanging or failing disposer cannot swallow the
 * reason. The release is awaited under {@link FAIL_LOUD_RELEASE_TIMEOUT_MS}; the timer stays referenced, so a
 * never-settling disposer cannot let Node reach an empty event loop and exit 0. The handlers stay installed while
 * the release runs and a latch keeps the first failure the reported one.
 *
 * A rejection the startup audit already reported is ignored during that audit's checkpoint (see `audit.ts`).
 * @param binName - the prefix of the diagnostic line.
 * @param proc - the process slice to register on; specs inject a fake.
 * @param release - teardown awaited (bounded) before the exit; its own failure is swallowed.
 * @returns the uninstaller that removes both handlers.
 */
export function installFailLoud(
  binName: string,
  proc: FailLoudProcess = process,
  release?: () => Promise<void> | void,
): () => void {
  let exiting = false
  const report = (err: unknown, label: string): void => {
    if (exiting) return
    exiting = true
    proc.stderr.write(`${binName}: ${label}: ${inspect(err, { depth: 4, maxArrayLength: 50 })}\n`)
    if (release === undefined) {
      proc.exit(1)
      return
    }
    void (async () => {
      let timer!: ReturnType<typeof setTimeout>
      try {
        await Promise.race([
          (async () => release())(),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, FAIL_LOUD_RELEASE_TIMEOUT_MS)
          }),
        ])
      } catch {
        // The fatal exit below owns the outcome; a failing release changes nothing.
      }
      clearTimeout(timer)
      proc.exit(1)
    })()
  }
  const onRejection = (err: unknown): void => {
    if (isAssembledRejection(err)) return
    report(err, 'fatal load failure')
  }
  const onException = (err: unknown): void => { report(err, 'fatal uncaught exception') }
  proc.on('unhandledRejection', onRejection)
  proc.on('uncaughtException', onException)
  return () => {
    proc.off('unhandledRejection', onRejection)
    proc.off('uncaughtException', onException)
  }
}
