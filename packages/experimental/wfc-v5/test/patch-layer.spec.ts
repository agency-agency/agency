import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import yaml from 'js-yaml'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import { FakeBackend, FIXTURES, loadScript, validateJournal, type WfcBackend, type WfcCall, type WfcOutcome } from '@factory-floor/wfc-harness'
import { dumpTree, loadTree, openRun, type StepConfig } from '../src/index.ts'

const dirs: string[] = []
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'wfc-v5-spec-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const journalOf = (lines: object[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join('')

/** A backend whose calls with `slow` in the prompt wait for the test; every call is recorded. */
function gatedBackend() {
  const calls: string[] = []
  const gates: { prompt: string; open: (o: WfcOutcome) => void }[] = []
  let arrived: (prompt: string) => void = () => {}
  const backend: WfcBackend = {
    name: 'gated',
    run(call: WfcCall) {
      calls.push(call.prompt)
      if (!call.prompt.includes('slow')) return Promise.resolve({ text: `answer to ${call.prompt}` })
      return new Promise<WfcOutcome>((open) => {
        gates.push({ prompt: call.prompt, open })
        arrived(call.prompt)
      })
    },
  }
  const nextSlow = () => new Promise<string>((r) => (arrived = r))
  return { backend, calls, gates, nextSlow }
}

const TWO_STEPS = [
  "export const meta = { name: 'two-steps', description: 'a fast step, then a slow one' }",
  "phase('Go')",
  "const fast = await agent('fast step', { label: 'fast' })",
  "const slow = await agent('slow step', { label: 'slow' })",
  'return { fast, slow }',
].join('\n')

describe('wfc-v5: the run is a Loader entry tree', () => {
  it('fixture a leaves workflow.yml with four settled step rows, the same rows the Loader holds', async () => {
    const spec = FIXTURES.find((f) => f.id === 'a-fanout')!
    const runDir = tempDir()
    const lines: object[] = []
    let n = 0
    const open = await openRun({ backend: new FakeBackend(spec.backend), journal: { append: (l) => void lines.push(l) }, runDir, newAgentId: () => `a${++n}` })
    try {
      const outcome = await open.run.execute(loadScript(spec).source, spec.args)
      expect(outcome.status).toBe('completed')
      const rows = yaml.load(readFileSync(join(runDir, 'workflow.yml'), 'utf8'), { schema: entryListSchema }) as { id: string; name: string; config: StepConfig }[]
      expect(rows.map((r) => r.id)).toEqual(['s1', 's2', 's3', 's4'])
      expect(rows.every((r) => r.name === 'cordis:wfc-step' && r.config.state === 'done' && r.config.phase === 'Review')).toBe(true)
      expect(rows.map((r) => r.config.label)).toEqual(['review-parser', 'review-scheduler', 'review-storage', 'review-cli'])
      const loaded = [...open.ctx.loader.entries()].map((e) => ({ id: e.id, config: e.options.config as StepConfig }))
      expect(loaded).toEqual(rows.map((r) => ({ id: r.id, config: r.config })))
      expect(rows.map((r) => r.config.result)).toEqual((outcome.result as { verdicts: unknown[] }).verdicts)
    } finally {
      await open.close()
    }
  })

  it('editing a pending row and reloading re-runs only that row, with the edited prompt', async () => {
    const runDir = tempDir()
    const lines: object[] = []
    let n = 0
    const g = gatedBackend()
    const open = await openRun({ backend: g.backend, journal: { append: (l) => void lines.push(l) }, runDir, newAgentId: () => `a${++n}` })
    try {
      const slowArrived = g.nextSlow()
      const done = open.run.execute(TWO_STEPS, undefined)
      expect(await slowArrived).toBe('slow step')
      await open.ctx.loader.await()
      const before = open.run.applies()
      expect(before).toEqual({ s1: 2, s2: 1 })

      const file = join(runDir, 'workflow.yml')
      const rows = loadTree(readFileSync(file, 'utf8'))
      expect(rows.map((r) => r.config.state)).toEqual(['done', 'pending'])
      const edited = rows.map((r) => (r.id === 's2' ? { ...r, config: { ...r.config, prompt: 'slow step, edited' } } : r))
      writeFileSync(file, dumpTree(edited))

      const editedArrived = g.nextSlow()
      expect(await open.run.reload()).toEqual({ reapplied: ['s2'], ignored: [] })
      expect(open.run.applies()).toEqual({ s1: 2, s2: 2 })
      expect(await editedArrived).toBe('slow step, edited')

      // The superseded attempt answers late and is ignored; the edited one settles the script's agent() call.
      g.gates[0]!.open({ text: 'stale answer' })
      g.gates[1]!.open({ text: 'fresh answer' })
      const outcome = await done
      expect(outcome).toMatchObject({ status: 'completed', result: { fast: 'answer to fast step', slow: 'fresh answer' } })
      expect(g.calls).toEqual(['fast step', 'slow step', 'slow step, edited'])
      expect(lines.map((l) => (l as { type: string }).type)).toEqual(['launched', 'started', 'result', 'started', 'failed', 'started', 'result'])
      expect(validateJournal(journalOf(lines))).toEqual([])
      expect(loadTree(readFileSync(file, 'utf8')).map((r) => [r.config.state, r.config.prompt])).toEqual([
        ['done', 'fast step'],
        ['done', 'slow step, edited'],
      ])
    } finally {
      await open.close()
    }
  })

  it('an edit to a settled row is refused and the row is not re-applied', async () => {
    const runDir = tempDir()
    const g = gatedBackend()
    const open = await openRun({ backend: g.backend, journal: { append: () => {} }, runDir, newAgentId: () => 'a' })
    try {
      const slowArrived = g.nextSlow()
      const done = open.run.execute(TWO_STEPS, undefined)
      await slowArrived
      await open.ctx.loader.await()
      const file = join(runDir, 'workflow.yml')
      const rows = loadTree(readFileSync(file, 'utf8'))
      writeFileSync(file, dumpTree(rows.map((r) => (r.id === 's1' ? { ...r, config: { ...r.config, prompt: 'rewritten' } } : r))))
      expect(await open.run.reload()).toEqual({ reapplied: [], ignored: ['s1'] })
      expect(open.run.applies()).toEqual({ s1: 2, s2: 1 })
      g.gates[0]!.open({ text: 'slow answer' })
      expect((await done).result).toEqual({ fast: 'answer to fast step', slow: 'slow answer' })
      expect(g.calls).toEqual(['fast step', 'slow step'])
    } finally {
      await open.close()
    }
  })

  it('closing a run mid-flight writes no further journal lines and disposes every row', async () => {
    const runDir = tempDir()
    const lines: object[] = []
    const g = gatedBackend()
    const open = await openRun({ backend: g.backend, journal: { append: (l) => void lines.push(l) }, runDir, newAgentId: () => 'a' })
    const slowArrived = g.nextSlow()
    void open.run.execute(TWO_STEPS, undefined)
    await slowArrived
    const written = lines.length
    const fibers = [...open.ctx.loader.entries()].map((e) => e.fiber)
    expect(fibers).toHaveLength(2)
    await open.close()
    g.gates[0]!.open({ text: 'too late' })
    await new Promise((r) => setImmediate(r))
    expect(lines).toHaveLength(written)
    expect(fibers.map((f) => f?.state)).toEqual([4, 4])
    expect(open.ctx.get('wfcRun')).toBeUndefined()
  })
})
