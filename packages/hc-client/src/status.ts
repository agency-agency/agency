// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/snapshot.ts
// Changed: only the pure status helpers at the top of the file (the Herdr v1 layout, workspaces and tabs left out); Linux-local, so no host platform argument.
/**
 * What a terminal's OSC 7501 report says, in the words a client shows: `error` is unknown and never
 * done; "done" is decided by the turn and `herdr.seen` (attention.ts); kind and message only when
 * blocked; progress only an integer 0..100 while working or blocked.
 */

import { paneAgent, reportedAgent, reportedStatus } from './agent-identity.ts'
import { type AgentStatus, shownStatusOfWord } from './attention.ts'
import type { Foreground, Status, Terminal } from './hc-api.generated.ts'

export { SEEN_LABEL, seenTurnOf } from './attention.ts'

/**
 * One OSC 7501 report (hc's `Status`): the program's own words. `kind` (permission, question, auth)
 * comes with `blocked` only, `progress` (0 to 100) with `working` or `blocked`, each only when the
 * program said.
 */
export type HcStatus = Pick<Status, 'state'> & Partial<Pick<Status, 'app' | 'title' | 'msg' | 'kind' | 'progress'>>
export type HcForeground = Pick<Foreground, 'pid' | 'name'> & Partial<Pick<Foreground, 'argv' | 'cwd'>>

export type HcTerminal = Pick<Terminal, 'address' | 'cols' | 'rows' | 'cwd' | 'state'> &
  Partial<Pick<Terminal, 'argv' | 'pid' | 'name' | 'title' | 'labels' | 'turn' | 'parent' | 'records'>> &
  { status?: HcStatus | null; foreground?: HcForeground | null }

/** What a blocked or working report adds to its word: kind and message when blocked, progress when working or blocked. */
export interface ReportedFacts { agent_kind?: string; agent_message?: string; agent_progress?: number }

/**
 * A terminal on another machine the core reaches (`hc machine add vps`): hc lists and reports it
 * under that machine's name (`vps/t14`), where this core's own are bare (`t7`). The floor is
 * machine-local, so none of those is its worker.
 */
export function onOtherMachine(address: string): boolean {
  return address.includes('/')
}

/** The one object guard of this package: hc's records come from outside. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * agy reports `blocked` permission "Approve plan" when a turn ends on an artifact for review, while
 * its own input box takes the reply as at any rest: at rest here. A question in those words is still a question.
 */
export function agyPlanReview(status: HcStatus | null | undefined): boolean {
  return status?.app === 'antigravity' && status.state === 'blocked' && status.kind === 'permission' && status.msg === 'Approve plan'
}

export function agentStatusOf(status: HcStatus | null | undefined): AgentStatus {
  return agyPlanReview(status) ? 'done' : reportedStatus(status?.state)
}

/** The status a terminal shows (attention.ts `shownStatusOfWord`), from its program's report. */
export function shownStatusOf(status: HcStatus | null | undefined, turn: number | undefined, labels: Readonly<Record<string, string>> | undefined, firstTurn?: number): AgentStatus {
  return shownStatusOfWord(agentStatusOf(status), turn, labels, firstTurn)
}

export function agentOfStatus(status: HcStatus | null | undefined): string | null {
  return reportedAgent(status?.app)
}

export function agentOf(terminal: Pick<HcTerminal, 'status' | 'foreground'> & { argv?: readonly string[] | undefined; pid?: number | null }): string | null {
  const front = terminal.foreground
  return paneAgent({ reported: terminal.status?.app, foreground: front?.argv?.length ? front.argv : front?.name ? [front.name] : null, foregroundPid: front?.pid ?? null, launcher: terminal.argv?.length ? { argv: terminal.argv, pid: terminal.pid ?? null } : null })
}

/** hc's record of the process in front of a terminal (a record's `foreground`, a `foreground` event's data); null for none or another shape. */
export function foregroundOf(value: unknown): HcForeground | null {
  if (!isRecord(value) || typeof value['pid'] !== 'number' || typeof value['name'] !== 'string') return null
  const argv = value['argv']
  const cwd = value['cwd']
  return { pid: value['pid'], name: value['name'], ...(Array.isArray(argv) && argv.every((word) => typeof word === 'string') ? { argv } : {}), ...(typeof cwd === 'string' ? { cwd } : {}) }
}

/** A report's kind, message and progress, each only where the protocol gives it meaning. */
export function reportedFacts(status: HcStatus | null | undefined): ReportedFacts {
  if (!status || agyPlanReview(status)) return {}
  const { kind, msg, progress } = status
  return {
    ...(status.state === 'blocked' && typeof kind === 'string' && kind !== '' ? { agent_kind: kind } : {}),
    ...(status.state === 'blocked' && typeof msg === 'string' && msg.trim() !== '' ? { agent_message: msg } : {}),
    ...((status.state === 'working' || status.state === 'blocked') && typeof progress === 'number' && Number.isInteger(progress) && progress >= 0 && progress <= 100 ? { agent_progress: progress } : {}),
  }
}

/**
 * A shell running a command string (`sh -c "codex …"`): how hc runs a template's `command:` line. dash
 * stays in front under its own pid and runs the program as its child, so hc names only the shell;
 * read the job below it (foreground-job.ts).
 */
export function runsCommandString(foreground: HcForeground | null | undefined): foreground is HcForeground {
  const [program, flags] = foreground?.argv ?? []
  return /(?:^|\/)(?:sh|bash|dash|zsh)$/.test(program ?? '') && /^-[a-z]*c[a-z]*$/.test(flags ?? '')
}
