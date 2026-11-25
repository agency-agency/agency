// Derived from devswha/ovis@741a7f1d (MIT), server/agent-identity.ts
// Port (C4): POSIX only (the floor's workers run on Linux), node-free; Ovis's agent catalog is replaced by the table of
// harnesses chat knows; Windows names, Letta titles and OpenCode session guessing are dropped.
//
// Which harness a terminal runs, from what hc says of it. The floor knows a worker's harness from its own launch
// record; this is the fallback for a terminal it did not start (or before its binding is read).
import type { HarnessId } from '@factory-floor/chat-model/reader'

/** The 7501 `app` names that differ from chat's harness id. */
const REPORTED_NAMES: Readonly<Record<string, HarnessId>> = {
  'claude-code': 'claude',
  antigravity: 'agy',
  'kimi-code': 'kimi',
  'grok-build': 'grok',
}

/** The binaries that name a harness when they are the program in front (or the script an interpreter runs). */
const BINARIES: Readonly<Record<string, HarnessId>> = {
  claude: 'claude',
  codex: 'codex',
  dsh: 'dsh',
  'dsh-tui': 'dsh',
  opencode: 'opencode',
  pi: 'pi',
  agy: 'agy',
  grok: 'grok',
  gemini: 'gemini',
}

/** The interpreters an agent's script runs under when its install is a script (npm's node bin, a Python entry point). */
const INTERPRETERS = new Set(['node', 'bun', 'python', 'python3'])

/** Interpreter options after which the next word is code or a module, not a script file. */
const NOT_A_SCRIPT = new Set(['-e', '--eval', '-p', '--print', '-c', '-m', '-'])

/** A path's last part, as POSIX names files. */
export function baseName(word: string): string {
  const trimmed = word.replace(/\/+$/, '')
  return trimmed.slice(trimmed.lastIndexOf('/') + 1)
}

/** The harness a program's own 7501 `app` names; null for none. An app chat has no table entry for is its own id. */
export function reportedAgent(app: string | null | undefined): HarnessId | null {
  if (!app) return null
  return Object.hasOwn(REPORTED_NAMES, app) ? REPORTED_NAMES[app]! : app
}

function scriptOf(argv: readonly string[]): string | null {
  for (const word of argv.slice(1)) {
    if (NOT_A_SCRIPT.has(word) || word === '--') return null
    if (!word.startsWith('-')) return word
  }
  return null
}

/**
 * The harness a process is: one of the known binaries run directly, or the extensionless script by that name an
 * interpreter runs (npm's bin, a Python entry point), never any `pi.js` that shares a name.
 */
export function processAgent(argv: readonly string[]): HarnessId | null {
  const first = baseName(argv[0] ?? '')
  const program = INTERPRETERS.has(first) ? baseName(scriptOf(argv) ?? '') : first
  if (!program) return null
  return Object.hasOwn(BINARIES, program) ? BINARIES[program]! : null
}

/** What hc says of a terminal that can name its harness. */
export interface AgentFacts {
  /** the app the program reported itself as (OSC 7501 `app`) */
  reported?: string | null
  /** the argv of the process in front of the terminal; its name alone when hc gives no argv */
  foreground?: readonly string[] | null
  /** the pid of the process in front (hc's `Foreground.pid`) */
  foregroundPid?: number | null
  /** the argv the terminal was started with and the pid that ran them (hc's `Terminal.argv` and `Terminal.pid`) */
  launcher?: { readonly argv: readonly string[]; readonly pid?: number | null } | null
}

/**
 * The harness a terminal runs: the program's own report first, else the process in front of it. Only when hc names no
 * process in front, the command the terminal was started with, and only while the process it started is still the one
 * in front (the same pid is the only proof hc gives): a terminal started as `claude` that now runs `codex` is Codex.
 */
export function agentOf(facts: AgentFacts): HarnessId | null {
  const reported = reportedAgent(facts.reported)
  if (reported) return reported
  if (facts.foreground?.length) return processAgent(facts.foreground)
  const launcher = facts.launcher
  if (!launcher?.argv.length || !startedInFront(facts.foregroundPid, launcher.pid)) return null
  return processAgent(launcher.argv)
}

function startedInFront(front: number | null | undefined, started: number | null | undefined): boolean {
  return typeof front === 'number' && front > 0 && front === started
}
