// Derived from devswha/ovis@741a7f1d (MIT), server/agent-identity.ts
// Changed: Linux only, and a short binary table for Tom's harnesses in place of Ovis's agent catalog; Letta's title status and OpenCode sessions left out.
/**
 * Which agent a terminal runs, when the floor's own launch record does not say: the program's own
 * OSC 7501 `app` first, else the process in front of it, else the argv the terminal was started
 * with while that process is still the one in front.
 */

import { posix } from 'node:path'
import type { AgentStatus } from './attention.ts'

/** The process names that are each agent (a detect binary run directly, or the script an interpreter runs). */
export const AGENT_BINARIES: Readonly<Record<string, readonly string[]>> = {
  claude: ['claude'],
  codex: ['codex'],
  dsh: ['dsh', 'dsh-tui'],
  agy: ['agy'],
  gemini: ['gemini'],
  opencode: ['opencode'],
  pi: ['pi'],
  grok: ['grok'],
}

const REPORTED_NAMES: Readonly<Record<string, string>> = { 'claude-code': 'claude', antigravity: 'agy', 'kimi-code': 'kimi', 'grok-build': 'grok' }

/** The interpreters an agent's script runs under when its install is a script (npm's node bin, a Python entry point). */
const INTERPRETERS = new Set(['node', 'bun', 'python', 'python3'])

/** Interpreter options after which the next word is code or a module, not a script file. */
const NOT_A_SCRIPT = new Set(['-e', '--eval', '-p', '--print', '-c', '-m', '-'])

export interface PaneFacts {
  /** the app the program reported itself as (OSC 7501 `app`) */
  reported?: string | null
  /** the argv of the process in front of the terminal; its name alone when hc gives no argv */
  foreground?: readonly string[] | null
  /** the pid of the process in front (hc's `Foreground.pid`) */
  foregroundPid?: number | null
  /** how the terminal was started: the argv it was given, and the pid of the process that ran them (hc's `Terminal.pid`) */
  launcher?: { readonly argv: readonly string[]; readonly pid?: number | null } | null
}

export function programName(word: string): string {
  return posix.basename(word).replace(/\.(?:js|mjs|cjs)$/i, '')
}

export function reportedAgent(app: string | null | undefined): string | null {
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

/** The agent a foreground process is: one of its binaries run directly, or the extensionless script by that name an interpreter runs. */
export function processAgent(argv: readonly string[]): string | null {
  const first = posix.basename(argv[0] ?? '')
  const program = INTERPRETERS.has(first) ? posix.basename(scriptOf(argv) ?? '') : first
  if (!program) return null
  for (const [agent, binaries] of Object.entries(AGENT_BINARIES)) if (binaries.includes(program)) return agent
  return null
}

/**
 * The status a program's own report says (hc keeps its OSC 7501 word: idle, working, done, blocked,
 * error, …): an error says nothing about the turn having finished, so it shows as unknown, like a
 * word neither side knows. Never done.
 */
export function reportedStatus(state: string | null | undefined): AgentStatus {
  switch (state) {
    case 'working':
    case 'blocked':
    case 'idle':
    case 'done':
      return state
    default:
      return 'unknown'
  }
}

/**
 * The agent a terminal runs: the program's own report first, else the process in front of it. Only
 * when hc names no program in front, the command the terminal was started with, and only while the
 * process it started is still the one in front (the same pid is the only proof hc gives).
 */
export function paneAgent(facts: PaneFacts): string | null {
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
