// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/boot/cmdline/src/index.ts
// Changed: Ported launch services; parseCmdline now builds on node:util parseArgs, keeping the donor's launcher precondition.
/**
 * @agency/cmdline — command line and process lifecycle services for Cordis.
 * @module @agency/cmdline
 */

import { parseArgs } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'

/**
 * The invocation's inner arguments: everything after the launcher's own flags,
 * verbatim and in argv order.
 */
export interface CmdlineArgs {
  /**
   * Read the inner arguments.
   * @returns the arguments in argv order; empty when the invocation carried none.
   */
  get(): readonly string[]
}

/** Request bounded process exit; the launcher wires it to its shutdown controller. */
export interface AppExit {
  /**
   * Request exit once the tree has been disposed.
   * @param code - the process exit code.
   */
  (code: number): void
}

/** Successful application-startup signal owned by the launcher. */
export interface AppReady {
  /**
   * Run a listener once successful startup is committed. A failed or
   * externally terminated startup never calls it.
   * @param listener - work that may begin only after successful startup.
   * @returns a disposer that cancels a pending listener.
   */
  onReady(listener: () => void): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The invocation's inner arguments; provided by a launcher before the tree mounts. */
    cmdlineArgs?: CmdlineArgs
    /** Bounded process-exit request; provided by a launcher before the tree mounts. */
    appExit?: AppExit
    /** Successful startup signal; provided by a launcher before the tree mounts. */
    appReady?: AppReady
  }
}

/** The launcher facts an app needs. */
export interface CmdlineHost {
  /** The invocation's inner arguments, in argv order. */
  args: readonly string[]
  /** Bounded process-exit request. */
  exit: AppExit
  /** Successful startup signal for lifecycle work that must not mask boot failure. */
  ready?: AppReady
}

/**
 * Provide launcher facts on a host context before any tree entry mounts: the
 * command line, bounded exit request, and optional successful-startup signal.
 * An embedding host with no command line provides an empty argument list; a
 * host that mounts a stdio application also provides readiness.
 * @param ctx - the host context the tree will mount under.
 * @param host - the invocation's arguments, exit request, and optional readiness signal.
 */
export function provideCmdline(ctx: Context, host: CmdlineHost): void {
  const snapshot: readonly string[] = Object.freeze([...host.args])
  ctx.provide('cmdlineArgs', { get: () => snapshot })
  ctx.provide('appExit', host.exit)
  if (host.ready !== undefined) ctx.provide('appReady', host.ready)
}

/** Process stdin operations used to bind a stdio application's lifetime. */
export interface AppStdin {
  /** Whether EOF arrived before the application bound its listener. */
  readonly readableEnded: boolean
  /** Subscribe once to stdin EOF. */
  once(event: 'end', listener: () => void): unknown
  /** Remove a previously installed stdin EOF listener. */
  off(event: 'end', listener: () => void): unknown
}

/** Process streams used by app command lines and stdio lifetime binding; tests substitute them. */
export const internals: {
  stdin: AppStdin
  stdout: { write(chunk: string): unknown }
  stderr: { write(chunk: string): unknown }
} = {
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
}

/**
 * Make stdin EOF request the launcher's bounded successful shutdown after
 * {@link AppReady} commits. A startup rejection therefore remains the process
 * outcome when it races EOF. The caller invokes this only after
 * {@link parseCmdline} accepted the invocation, so a usage failure starts no
 * transport lifecycle. This listener does not read or resume stdin: the
 * protocol transport owns input and receives bytes buffered before it mounts.
 * Disposal removes the EOF and readiness listeners.
 * @param ctx - app plugin context carrying the launcher's exit request.
 * @param label - effect label naming the owning application.
 */
export function exitOnStdinEnd(ctx: Context, label: string): void {
  const exit = ctx.get('appExit')
  const ready = ctx.get('appReady')
  if (exit === undefined || ready === undefined) {
    throw new Error('stdio app: the launcher must provide ctx.appExit and ctx.appReady before the tree mounts')
  }
  const stdin = internals.stdin
  let active = true
  let ended = false
  let cancelReady = (): void => {}
  const onEnd = (): void => {
    if (!active || ended) return
    ended = true
    cancelReady = ready.onReady(() => { exit(0) })
  }
  ctx.effect(() => () => {
    active = false
    cancelReady()
    stdin.off('end', onEnd)
  }, label)
  stdin.once('end', onEnd)
  if (stdin.readableEnded) queueMicrotask(onEnd)
}

/** Option specification for {@link parseCmdline}. */
export interface CmdlineOptionSpec {
  type: 'string' | 'boolean'
  short?: string
  multiple?: boolean
  default?: string | boolean
}

/** Command line specification for {@link parseCmdline}. */
export interface CmdlineSpec {
  options: Record<string, CmdlineOptionSpec>
  allowPositionals?: boolean
}

/**
 * Parse the launcher's arguments with `node:util` `parseArgs`.
 *
 * On a parse error, writes the error message followed by a newline to `internals.stderr`,
 * requests `ctx.appExit(2)`, and returns `undefined`: a rejected invocation is terminal.
 *
 * @param ctx - plugin context carrying `cmdlineArgs` and `appExit`.
 * @param spec - command line options and positional specification.
 * @returns parsed option values and positional arguments, or `undefined` on error.
 * @throws when the launcher did not provide the command line and exit request: without
 * them a plugin would run on no arguments, or report a usage error and keep running.
 */
export function parseCmdline(
  ctx: Context,
  spec: CmdlineSpec,
): { values: Record<string, unknown>; positionals: string[] } | undefined {
  // Read through the global service store, not the property proxy: both are
  // optional host values, and the plugin only needs to inject what it uses.
  const args = ctx.get('cmdlineArgs')
  const exit = ctx.get('appExit')
  if (args === undefined || exit === undefined) {
    throw new Error('parseCmdline: the launcher must provide ctx.cmdlineArgs and ctx.appExit before the tree mounts')
  }
  try {
    const result = parseArgs({
      args: [...args.get()],
      options: spec.options,
      allowPositionals: spec.allowPositionals ?? false,
      strict: true,
    })
    return {
      values: result.values,
      positionals: result.positionals,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    internals.stderr.write(`${message}\n`)
    exit(2)
    return undefined
  }
}
