// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), apps/cli/src/process-shutdown.ts
// Near-verbatim; the timeout is a parameter of the launcher (stopTimeoutMs) instead of a module constant.

/** The default bound on a signal-driven disposal before the process exits anyway. */
export const PROCESS_SHUTDOWN_TIMEOUT_MS = 5_000

/** A bounded, single-shot process shutdown. */
export interface ProcessShutdown {
  /** Dispose, then set `process.exitCode` (the process ends when the loop drains). */
  shutdown(code: number): Promise<void>
  /** A signal: dispose, then exit with `code`. A second signal while disposal runs exits at once. */
  interrupt(code: number): void
}

/**
 * @param dispose - the app's teardown; awaited once.
 * @param forceExit - ends the process now (`process.exit`).
 * @param complete - records the exit code and lets the loop drain (`process.exitCode = code`).
 * @param timeoutMs - the bound after which the process exits with the requested code anyway.
 */
export function createProcessShutdown(
  dispose: () => Promise<void>,
  forceExit: (code: number) => void = (code) => { process.exit(code) },
  complete: (code: number) => void = (code) => { process.exitCode = code },
  timeoutMs = PROCESS_SHUTDOWN_TIMEOUT_MS,
): ProcessShutdown {
  let pending: Promise<void> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let completed = false
  let forceExited = false

  const forceExitOnce = (code: number): void => {
    if (forceExited) return
    forceExited = true
    if (timeout !== undefined) clearTimeout(timeout)
    forceExit(code)
  }

  const completeOnce = (code: number): void => {
    if (completed || forceExited) return
    completed = true
    if (timeout !== undefined) clearTimeout(timeout)
    complete(code)
  }

  const start = (code: number, forceAfterDispose: boolean): Promise<void> => {
    if (pending !== undefined) return pending
    timeout = setTimeout(() => { forceExitOnce(code) }, timeoutMs)
    pending = Promise.resolve().then(dispose).then(
      () => {
        if (forceAfterDispose) forceExitOnce(code)
        else completeOnce(code)
      },
      () => { forceExitOnce(code) },
    )
    return pending
  }

  return {
    shutdown(code) {
      return start(code, false)
    },
    interrupt(code) {
      if (pending !== undefined) {
        forceExitOnce(code)
        return
      }
      void start(code, true)
    },
  }
}
