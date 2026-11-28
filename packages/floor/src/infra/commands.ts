// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/infra/commands.ts
// Changed: the account CLIs (`gh`, `lark-cli`) and the `Deployment` they read dropped; `run`, `git`, `CliError`, `commandError` and `validItems` kept.
/** Subprocess wrapper for the host commands a Source or a prepare step runs. */
import { execFile } from 'node:child_process'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const exec = promisify(execFile)
const TIMEOUT_MS = 90_000
/**
 * Error thrown by Commands when a CLI invocation fails, capturing stderr diagnostics, API error codes, and exit status without echoing command arguments.
 * Source channels and pollers inspect its code to distinguish gone conversations from retryable failures.
 */
export class CliError extends Error {
  constructor(message: string, readonly code?: number, readonly exitCode?: number) { super(message) }
}
/** Extracts a sanitized error from a failed subprocess without echoing argv, which may contain message text. */
export function commandError(error: unknown, program = 'command'): Error {
  if (error instanceof Error && error.name === 'AbortError') return error
  const exitCode = error && typeof error === 'object' && 'code' in error && typeof error.code === 'number' ? error.code : undefined
  if (error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string') {
    const stderr = error.stderr.trim()
    let parsed: { error?: { code?: number; message?: string } } | undefined
    try { parsed = JSON.parse(stderr.slice(stderr.indexOf('{'))) as typeof parsed }
    catch { /* Non-JSON CLI diagnostics are retained below. */ }
    const code = parsed?.error?.code
    if (parsed?.error?.message) return new CliError(`${parsed.error.message}${code ? ` (${code})` : ''}`, code, exitCode)
    // A CLI that prints an HTTP status (such as `Not Found (HTTP 404)`) on failure reports it as the error code.
    if (stderr) return new CliError(stderr.slice(0, 2000), Number(/\bHTTP (\d{3})\b/.exec(stderr)?.[1]) || undefined, exitCode)
  }
  return new CliError(`${basename(program)} ${ended(error)}`, undefined, exitCode)
}
function ended(error: unknown): string {
  const { killed, signal, code } = (error ?? {}) as { killed?: boolean; signal?: string | null; code?: unknown }
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'printed more output than it may'
  // `execFile` timeout terminates the process with SIGTERM and sets `killed: true`.
  if (killed && signal === 'SIGTERM') return `timed out after ${TIMEOUT_MS / 1000} s`
  if (signal) return `was stopped by ${signal}`
  if (typeof code === 'number') return `exited with code ${code}`
  return typeof code === 'string' ? `could not run: ${code}` : 'failed'
}
export interface Tally { skipped: number }
/** Parses array elements against a schema, skipping invalid items and incrementing `tally.skipped`. */
export function validItems<T>(item: z.ZodType<T>, list: readonly unknown[], tally?: Tally): T[] {
  const items = list.flatMap(value => { const parsed = item.safeParse(value); return parsed.success ? [parsed.data] : [] })
  if (tally) tally.skipped += list.length - items.length
  return items
}
/**
 * Executes the host CLIs a Source or a prepare step runs (such as `git`), with a timeout, the floor's lifetime signal and
 * extra environment variables, translating failures into `CliError` without echoing argv.
 */
export class Commands {
  /**
   * @param environment - variables overriding `process.env` for every command.
   * @param signal - aborts every command once the floor stops.
   */
  constructor(private readonly environment: Record<string, string | undefined>, private readonly signal: AbortSignal) {}
  withSignal(signal?: AbortSignal): Commands { return signal ? new Commands(this.environment, AbortSignal.any([this.signal, signal])) : this }
  /** Runs `program`; `gh` never prompts (`GH_PROMPT_DISABLED`), as no one answers it. */
  async run(program: string, args: string[], cwd?: string): Promise<string> {
    try {
      const { stdout } = await exec(program, args, { cwd, signal: this.signal, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, ...this.environment, GH_PROMPT_DISABLED: '1' } })
      return stdout
    } catch (error) { throw commandError(error, program) }
  }
  /** Runs `git` on PATH. */
  async git(args: string[], cwd: string): Promise<string> { return this.run('git', args, cwd) }
}
