// A workflow run's token budget (L2): `budget` as the tool takes it, kept on the run's record across an idempotent request and a
// restart, and handed through the engine's start request to the interpreter as `budgetTotal`, which the script reads as `budget`.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_BUDGET, workflowTools } from '../../src/sources/workflow-tools.ts'
import { newDirectory } from '../fixture.ts'
import { running, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

const hosts: WorkflowHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.stop().catch(() => {})
  for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true })
})
function start(directory = newDirectory()) {
  if (!directories.includes(directory)) directories.push(directory)
  const h = workflowHost(directory); hosts.push(h)
  const script = join(directory, 'tokens.workflow.js')
  writeFileSync(script, `export const meta = { name: 'tokens', description: 'reads its budget' }\nconst a = await agent('one', {label:'one'}); return { total: budget.total, remaining: budget.remaining(), a };`)
  return { h, script, directory }
}

describe('a workflow run\'s token budget', () => {
  it('the tool takes a budget, the run keeps it, and the interpreter runs under it', async () => {
    const { h, script, directory } = start(); await h.started
    const tool = workflowTools(h.runs)[0]!
    const value = await tool.execute(tool.schema.parse({ script, cwd: directory, budget: 40 }), new AbortController().signal) as { run_id: string; budget?: number }
    expect(value.budget).toBe(40)
    expect(h.run(value.run_id)?.budgetTotal).toBe(40)
    expect(h.runs.status(value.run_id)[0]?.budget).toBe(40)
    await h.report('one', 'ok')
    await until(() => h.run(value.run_id)?.state === 'completed')
    // The Ticket backend reports no output tokens per node, so nothing is spent: the ceiling is read, not reached.
    expect(h.run(value.run_id)?.result).toEqual({ total: 40, remaining: 40, a: 'ok' })
  })

  it('a run started with no budget runs as before: no ceiling, none on its record', async () => {
    const { h, script, directory } = start(); await h.started
    const started = h.runs.startRun({ script, cwd: directory })
    expect('budget' in started).toBe(false)
    expect(h.run(started.run_id)?.budgetTotal).toBeUndefined()
    expect('budget' in h.runs.status(started.run_id)[0]!).toBe(false)
    await h.report('one', 'ok')
    await until(() => h.run(started.run_id)?.state === 'completed')
    expect(h.run(started.run_id)?.result).toMatchObject({ total: null, a: 'ok' })
  })

  it('keeps the first budget on an idempotent Source request and on the restart\'s resume', async () => {
    const { h: first, script, directory } = start(); await first.started
    const request = { script, cwd: directory, budget: 500, trigger_id: 'budgeted-request' }
    const started = first.runs.startRun(request)
    expect(first.runs.startRun({ ...request, budget: 900 })).toMatchObject({ state: 'already-started', budget: 500 })
    await running(first, 'one')
    await first.stop(); hosts.splice(hosts.indexOf(first), 1)
    const second = workflowHost(directory); hosts.push(second); await second.started
    expect(second.runs.status(started.run_id)[0]?.budget).toBe(500)
    await running(second, 'one')
    await second.report('one', 'ok')
    await until(() => second.run(started.run_id)?.state === 'completed')
    expect(second.run(started.run_id)?.result).toMatchObject({ total: 500, a: 'ok' })
  })

  it('refuses a budget that is not a whole number from 1 through the maximum, at the schema and at the Source', async () => {
    const { h, script, directory } = start(); await h.started
    const tool = workflowTools(h.runs)[0]!
    for (const n of [0, -1, 1.5, MAX_BUDGET + 1, Infinity, NaN]) {
      expect(tool.schema.safeParse({ script, cwd: directory, budget: n }).success).toBe(false)
      expect(() => h.runs.startRun({ script, cwd: directory, budget: n })).toThrow(RangeError)
    }
    expect(h.runs.status()).toHaveLength(0)
  })
})
