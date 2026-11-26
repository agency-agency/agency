// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/dshd-outcome.spec.ts
// Changed: the verdict table of an hc terminal (state, reason, exit code, labels, core id) and each verdict's settlement and budget.
import { describe, expect, it } from 'vitest'
import { LABEL, type HcTerminal } from '@factory-floor/hc'
import { endFacts, INFRA_VERDICTS, infraSummary, settlementOf, verdictOf, type VerdictContext } from '../src/executor/verdict.ts'

const CONTEXT: VerdictContext = { core: 'core-1', masterId: 'm1', assignmentId: 'a1', stopping: false }
const ours = { [LABEL.id]: 'm1', [LABEL.assignment]: 'a1' }
const terminal = (overrides: Partial<HcTerminal> = {}): HcTerminal => ({
  address: 't1', name: 'fl-x-a1', argv: ['x'], cwd: '/', state: 'live', exit_code: null, signal: null, reason: null, created_ms: 0,
  cols: 80, rows: 24, labels: ours, status: null, status_ms: null, turn: 0, reported: false, screen: 'exact', ...overrides })
const finished = (reason: string, exit_code: number | null = null, signal: number | null = null) => terminal({ state: 'finished', reason, exit_code, signal })
const binding = { core: 'core-1' }

describe('verdictOf: the hc verdict table', () => {
  const rows: [string, HcTerminal | undefined, Partial<VerdictContext>, string][] = [
    ['hc does not know the terminal', undefined, {}, 'lost'],
    ['a live terminal runs', terminal(), {}, 'running'],
    ['exited 0', finished('exited', 0), {}, 'completed'],
    ['exited 3', finished('exited', 3), {}, 'task-failed'],
    ['killed after the floor stopped it', finished('killed', null, 1), { stopping: true }, 'stopped'],
    ['killed by someone else', finished('killed', null, 1), {}, 'killed'],
    ['signaled, not ours', finished('signaled', null, 9), {}, 'killed'],
    ['holder_lost', finished('holder_lost'), {}, 'cut'],
    ['stopped_by_restart', finished('stopped_by_restart'), {}, 'cut'],
    ['server_stop', finished('server_stop'), {}, 'cut'],
    ['host_shutdown', finished('host_shutdown'), {}, 'cut'],
    ['a live terminal still spawn_pending', terminal({ reason: 'spawn_pending' }), {}, 'launching'],
    ['a kept live terminal whose holder went away', terminal({ reason: 'holder_lost' }), {}, 'cut'],
    ['a finished terminal with no reason and exit 0', terminal({ state: 'finished', exit_code: 0 }), {}, 'completed'],
    ['a finished terminal with no reason and no exit code', terminal({ state: 'finished' }), {}, 'lost'],
    ['labels of another Assignment', terminal({ labels: { [LABEL.id]: 'm1', [LABEL.assignment]: 'a2' } }), {}, 'superseded'],
    ['labels of another floor', terminal({ labels: { [LABEL.id]: 'm2', [LABEL.assignment]: 'a1' } }), {}, 'superseded'],
    ['a different core id, whatever the terminal says', terminal(), { core: 'core-2' }, 'lost'],
  ]
  for (const [what, t, context, expected] of rows) {
    it(`${what} → ${expected}`, () => { expect(verdictOf(t, binding, { ...CONTEXT, ...context })).toBe(expected) })
  }
})

describe('settlementOf: what each verdict does to a running Assignment', () => {
  it('reports a task failure on the agent budget, and interrupts an infrastructure failure on its own', () => {
    expect(settlementOf('completed', 'fl-x-a1')).toEqual({ kind: 'report', budget: 'agent', summary: 'Worker fl-x-a1 exited without a report.' })
    expect(settlementOf('task-failed', 'fl-x-a1', { exitCode: 2 })).toMatchObject({ kind: 'report', budget: 'agent', summary: expect.stringContaining('exited 2') })
    expect(settlementOf('killed', 'fl-x-a1', { signal: 15 })).toMatchObject({ kind: 'report', budget: 'agent', summary: expect.stringContaining('signal 15') })
    expect(settlementOf('stopped', 'fl-x-a1')).toEqual({ kind: 'none', budget: 'none' })
    for (const verdict of ['cut', 'lost', 'never-ran', 'superseded'] as const) {
      expect(settlementOf(verdict, 'fl-x-a1').budget).toBe('infra')
      expect(INFRA_VERDICTS.has(verdict)).toBe(true)
    }
    expect(INFRA_VERDICTS.has('task-failed')).toBe(false)
  })

  it('keeps the end facts a binding records', () => {
    expect(endFacts(finished('exited', 3))).toEqual({ exitCode: 3, reason: 'exited' })
    expect(endFacts(finished('killed', null, 9))).toEqual({ signal: 9, reason: 'killed' })
    expect(endFacts(terminal({ reason: 'not-a-reason' }))).toEqual({})
    expect(endFacts(undefined)).toEqual({})
  })

  it('says that no worker failed its task when the infrastructure budget ran out', () => {
    expect(infraSummary(6, 'launch: spawn_failed')).toMatch(/^The floor could not keep a worker running: 6 infrastructure failures in a row \(the last: launch: spawn_failed\)\. No worker failed its task\./)
  })
})
