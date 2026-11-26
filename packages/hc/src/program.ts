import type { HcPort } from './port.ts'

export interface ProgramSpec {
  argv: string[]
  cwd: string
  name: string
  labels: Record<string, string>
  env?: Record<string, string>
  checkInS?: number
  deadlineS?: number
  tailLines?: number
  refusal?: RegExp[]
  remove?: boolean
}

export interface ProgramOutcome {
  status: 'completed' | 'failed' | 'killed'
  exitCode?: number
  detail?: string
  tail: string
  terminal: string
}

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

  for (;;) {
    const waitS =
      deadlineMs !== undefined
        ? Math.max(0.001, Math.min(checkInS, (deadlineMs - Date.now()) / 1000))
        : checkInS

    const waited = await port.wait(terminal, waitS)

    if (waited.ended) {
      const tail = await port.read(terminal, spec.tailLines)
      if (spec.remove) await port.rm(terminal)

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
        ...(waited.reason ? { detail: waited.reason } : {}),
        tail,
        terminal,
      }
    }

    if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
      await port.kill(terminal)
      const tail = await port.read(terminal, spec.tailLines)
      if (spec.remove) await port.rm(terminal)
      return { status: 'killed', detail: 'deadline', tail, terminal }
    }
  }
}
