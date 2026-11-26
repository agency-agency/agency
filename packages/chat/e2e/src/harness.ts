// The step recorder of the end-to-end runs: named steps, checks inside them, waits with deadlines, and the report.
// A step that throws or has a failed check fails; the steps after a failed one are skipped, so one cause shows once.

export interface Check { ok: boolean; what: string; detail?: unknown }
export interface StepReport { name: string; ok: boolean; skipped?: true; ms: number; checks: Check[]; error?: string }

export class Run {
  readonly steps: StepReport[] = []
  readonly started = Date.now()
  private current: StepReport | null = null
  private failed = false

  private readonly print: (line: string) => void

  constructor(print: (line: string) => void = (line) => console.log(line)) {
    this.print = print
  }

  get ok(): boolean {
    return !this.failed && this.steps.length > 0 && this.steps.every((s) => s.ok)
  }

  /** Milliseconds since the run started. */
  ms(): number {
    return Date.now() - this.started
  }

  /** Records a check in the current step; returns whether it held. */
  check(ok: boolean, what: string, detail?: unknown): boolean {
    const entry: Check = detail === undefined ? { ok, what } : { ok, what, detail }
    if (this.current) this.current.checks.push(entry)
    this.print(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
    return ok
  }

  /** Runs one named step. Skipped (and not run) once an earlier step failed. */
  async step<T>(name: string, body: () => Promise<T>): Promise<T | undefined> {
    if (this.failed) {
      this.steps.push({ name, ok: false, skipped: true, ms: 0, checks: [] })
      this.print(`SKIP ${name}`)
      return undefined
    }
    const report: StepReport = { name, ok: true, ms: 0, checks: [] }
    this.current = report
    this.steps.push(report)
    this.print(`STEP ${name}`)
    const t0 = Date.now()
    try {
      const value = await body()
      report.ms = Date.now() - t0
      report.ok = report.checks.every((c) => c.ok)
      if (!report.ok) this.failed = true
      this.print(`${report.ok ? 'PASS' : 'FAIL'} ${name} (${report.ms} ms)`)
      return value
    } catch (error) {
      report.ms = Date.now() - t0
      report.ok = false
      report.error = error instanceof Error ? error.message : String(error)
      this.failed = true
      this.print(`FAIL ${name} (${report.ms} ms): ${report.error}`)
      return undefined
    } finally {
      this.current = null
    }
  }
}

/** Waits until `pred` gives a value other than undefined/false/null, polling every `everyMs`; throws at the deadline. */
export async function until<T>(pred: () => T | undefined | null | false, what: string, timeoutMs = 15_000, everyMs = 20): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = pred()
    if (value !== undefined && value !== null && value !== false) return value
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, everyMs))
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
