// Launch decoration for a floor-launched Claude worker: the floor chooses the session id, so the transcript path is
// known before Claude writes its first byte (plan P3 §3.3; L3 §8 "floor-launched station").
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { LaunchPlan, TranscriptRef } from '@factory-floor/chat-model/reader'
import { defaultConfigDir, transcriptPath } from './binding.ts'

/** Options that already name, resume or continue a session: Claude then chooses (or keeps) the id itself. */
const SESSION_OPTIONS = new Set(['--session-id', '--resume', '-r', '--continue', '-c'])

export function isClaudeArgv0(argv0: string | undefined): boolean {
  return argv0 !== undefined && basename(argv0) === 'claude'
}

/** Whether argv names a session already (`--session-id x`, `--session-id=x`, `--resume`, `-r`, `--continue`, `-c`). */
export function namesSession(argv: readonly string[]): boolean {
  for (const arg of argv.slice(1)) {
    if (arg === '--') break
    const flag = arg.startsWith('--') ? arg.split('=', 1)[0] as string : arg
    if (SESSION_OPTIONS.has(flag)) return true
  }
  return false
}

export interface DecorateOptions { worker?: string; uuid?: () => string; home?: string }

/**
 * Adds `--session-id <uuid>` right after argv0 when argv0 is `claude` and no session option is present, and returns
 * where that session's transcript will be. Anything else passes through unchanged. Never throws: a launch must not
 * fail because chat could not decorate it.
 */
export function decorateClaudeLaunch(plan: LaunchPlan, opts: DecorateOptions = {}): { plan: LaunchPlan; ref?: TranscriptRef } {
  try {
    const [argv0, ...rest] = plan.argv
    if (!isClaudeArgv0(argv0) || namesSession(plan.argv)) return { plan }
    const sessionId = (opts.uuid ?? randomUUID)()
    const configDir = defaultConfigDir(plan.env, opts.home)
    const argv = [argv0 as string, '--session-id', sessionId, ...rest]
    const ref: TranscriptRef = { harness: 'claude', path: transcriptPath(configDir, plan.cwd, sessionId), sessionId, configDir, cwd: plan.cwd }
    return { plan: { ...plan, argv }, ref }
  } catch {
    return { plan }
  }
}
