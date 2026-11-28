/**
 * One program run as a labelled terminal to its end, reported in DSH's job words (`completed`, `failed`, `killed`).
 *
 * The program's end is its exit: `terminal.wait` also answers when a program that reports status comes to rest
 * (`reason: 'status'`), and at once for as long as it stays there, so such an answer is a check-in, not an end.
 */
import { HcLive, type HcPort } from './port.ts'

export interface ProgramSpec {
  argv: string[]
  cwd: string
  name: string
  labels: Record<string, string>
  env?: Record<string, string>
  /** seconds between check-ins (default 30) */
  checkInS?: number
  /** seconds before the program is killed (default: none) */
  deadlineS?: number
  tailLines?: number
  /** a match in the screen's tail makes even exit 0 `failed`, detail `refused` */
  refusal?: RegExp[]
  /** remove the terminal once its program has ended; one hc still holds after a kill is left, named by `terminal` */
  remove?: boolean
}

export interface ProgramOutcome {
  status: 'completed' | 'failed' | 'killed'
  exitCode?: number
  detail?: string
  tail: string
  terminal: string
}

/** How long a program at rest is left before the next check-in, at most (terminal.wait would answer at once). */
const AT_REST_PAUSE_MS = 1_000

const pause = (ms: number) => new Promise<void>((wake) => setTimeout(wake, ms))

export async function runProgram(port: HcPort, spec: ProgramSpec): Promise<ProgramOutcome> {
  const t = await port.run({
    argv: spec.argv,
    cwd: spec.cwd,
    env: spec.env ?? {},
    labels: spec.labels,
    name: spec.name,
    outlive_parent: true,
    no_parent: true,
    no_notify: true,
  })
  const terminal = t.address

  const checkInS = spec.checkInS ?? 30
  const deadlineMs = spec.deadlineS !== undefined ? Date.now() + spec.deadlineS * 1000 : undefined
  const leftMs = () => (deadlineMs !== undefined ? Math.max(1, deadlineMs - Date.now()) : Number.POSITIVE_INFINITY)

  for (;;) {
    const waited = await port.wait(terminal, Math.min(checkInS, leftMs() / 1000))

    if (waited.ended && waited.reason === 'exit') {
      const tail = await port.read(terminal, spec.tailLines)
      if (spec.remove) await remove(port, terminal)

      if (spec.refusal?.some((re) => re.test(tail))) {
        return {
          status: 'failed',
          ...(waited.exit_code !== null ? { exitCode: waited.exit_code } : {}),
          detail: 'refused',
          tail,
          terminal,
        }
      }

      if (waited.exit_code === 0) {
        return { status: 'completed', exitCode: 0, tail, terminal }
      }

      return {
        status: 'failed',
        ...(waited.exit_code !== null ? { exitCode: waited.exit_code } : {}),
        detail: waited.reason,
        tail,
        terminal,
      }
    }

    if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
      await port.kill(terminal)
      const tail = await port.read(terminal, spec.tailLines)
      if (spec.remove) await remove(port, terminal)
      return { status: 'killed', detail: 'deadline', tail, terminal }
    }

    if (waited.ended) await pause(Math.min(checkInS * 1000, AT_REST_PAUSE_MS, leftMs()))
  }
}

/** `terminal.rm`, unless hc still holds the program: `terminal.kill` can answer before the program has ended. */
async function remove(port: HcPort, terminal: string): Promise<void> {
  try {
    await port.rm(terminal)
  } catch (error) {
    if (!(error instanceof HcLive)) throw error
  }
}
