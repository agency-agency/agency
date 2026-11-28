// `engineSink` and `engineMeta`, the vendored interpreter seen through the engine, on real runs of `runWorkflow`: which of
// its run events become `workflow/*` events, and which start no agent.
import { MemoryJournal, parseJournal, runWorkflow, type Backend, type LoadedJournal } from '@factory-floor/workflow'
import { expect, it } from 'vitest'
import { engineMeta, engineSink, type WorkflowEmit, type WorkflowMeta } from '../src/index.ts'

const SCRIPT = `export const meta = {
  name: 'sink',
  description: 'A call answered on its second attempt, then one that never answers.',
  phases: [{ title: 'Work', detail: 'the two calls' }],
}
phase('Work')
log('starting')
const retried = await agent('Answer when you have something.', { label: 'retried' })
const silent = await agent('Say nothing.')
return { retried, silent }
`

/** The `retried` call answers on its second attempt; every other call never answers (no text), so it ends null. */
const backend: Backend = {
  name: 'scripted',
  run: async call => call.opts.label === 'retried' && call.attempt === 2 ? { text: 'done' } : {},
}

/** One run of the script with every `workflow/*` event the sink emits, in order. */
async function run(resumeFrom?: LoadedJournal) {
  const events: unknown[][] = []
  const emit: WorkflowEmit = (name, ...args) => { events.push([name, ...args.slice(1)]) }
  const journal = new MemoryJournal()
  const result = await runWorkflow(SCRIPT, {
    backend, runId: 'wf-sink', maxAttempts: 2, journal, cacheIdentity: 'content', resumeFailures: 'replay',
    events: engineSink({ id: 'wf-sink', meta: engineMeta(SCRIPT) }, emit), ...resumeFrom && { resumeFrom },
  })
  return { events, result, journal }
}

it('emits one agent-start per agent() call and one agent-end when it settles, whatever its attempts, and drops run_start and run_end', async () => {
  const { events, result } = await run()
  expect(result).toMatchObject({ status: 'completed', result: { retried: 'done', silent: null } })
  const agent = { phase: 'Work', terminal: '', assignment: '' }
  expect(events).toEqual([
    ['workflow/phase', 'Work'],
    ['workflow/log', 'starting'],
    ['workflow/agent-start', { seq: 1, label: 'retried', ...agent }],
    ['workflow/agent-end', { seq: 1, label: 'retried', ...agent, outcome: 'ok' }],
    // A call with no label is named by its sequence number; a null is a failed agent, which the interpreter also logs.
    ['workflow/agent-start', { seq: 2, label: '#2', ...agent }],
    ['workflow/log', '[#2] failed: no text output'],
    ['workflow/agent-end', { seq: 2, label: '#2', ...agent, outcome: 'failed' }],
  ])
})

it('starts no agent for a call a resume answers from the journal, a result or a replayed failure', async () => {
  const first = await run()
  const { events, result } = await run(parseJournal(first.journal.text()))
  expect(result).toMatchObject({ status: 'completed', result: { retried: 'done', silent: null } })
  expect(events).toEqual([['workflow/phase', 'Work'], ['workflow/log', 'starting']])
})

it('gives the engine the script\'s own meta, from the interpreter\'s parse of it', () => {
  const meta: WorkflowMeta = engineMeta(SCRIPT)
  expect(meta).toEqual({ name: 'sink', description: 'A call answered on its second attempt, then one that never answers.',
    phases: [{ title: 'Work', detail: 'the two calls' }] })
  expect(() => engineMeta('return 1')).toThrow()
})
