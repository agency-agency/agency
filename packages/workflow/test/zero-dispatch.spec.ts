// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/workflow-zero-dispatch.spec.ts
// Changed (factory-floor F2): the first run is a scripted backend, not the superagent's workflow Source (F10 ports that).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentCall, AgentOutcome } from '../src/backend.ts'
import { MemoryJournal, parseJournal, runWorkflow } from '../src/index.ts'

const FIXTURE = join(import.meta.dirname, 'fixtures', 'fixture-3.workflow.js')

/** What the three fixture nodes answer when a worker does what each prompt says (the superagent's floor test reports). */
function worker(call: AgentCall): AgentOutcome {
  if (call.opts.label === 'b1') return { object: { a1: 'alpha t', a2: 'beta t' } }
  return { text: 'DONE' }
}

it('the exported fixture journal replays with zero dispatch', async () => {
  const journal = new MemoryJournal()
  const first = await runWorkflow(readFileSync(FIXTURE, 'utf8'), { backend: { name: 'worker', run: async call => worker(call) }, args: { tag: 't' },
    journal, cacheIdentity: 'content' })
  expect(first.status).toBe('completed')
  const dispatched = vi.fn(async () => { throw new Error('dispatched') })
  const replayed = await runWorkflow(readFileSync(FIXTURE, 'utf8'), { backend: { name: 'refusing', run: dispatched }, args: { tag: 't' },
    resumeFrom: parseJournal(journal.text()), cacheIdentity: 'content' })
  expect(replayed.status).toBe('completed')
  expect(replayed.result).toEqual(first.result)
  expect(replayed.result).toEqual({ a1: 'DONE', a2: 'DONE', b1: { a1: 'alpha t', a2: 'beta t' } })
  expect(replayed.calls.map(call => call.state)).toEqual(['cached', 'cached', 'cached'])
  expect(dispatched).not.toHaveBeenCalled()
})
/**
 * A journal exported from a live run, one JSON line per record: `REPLAY_JOURNAL` names its file, `REPLAY_SCRIPT` the script it
 * ran (the fixture unless set) and `REPLAY_ARGS` the run's arguments as JSON, which the content identity of each call depends on.
 */
const live = process.env.REPLAY_JOURNAL
it.skipIf(!live)('an exported live journal replays with zero dispatch', async () => {
  const dispatched = vi.fn(async () => { throw new Error('dispatched') })
  const args: unknown = process.env.REPLAY_ARGS ? JSON.parse(process.env.REPLAY_ARGS) : undefined
  const replayed = await runWorkflow(readFileSync(process.env.REPLAY_SCRIPT || FIXTURE, 'utf8'), { backend: { name: 'refusing', run: dispatched },
    ...args !== undefined && { args }, resumeFrom: parseJournal(readFileSync(live!, 'utf8')), cacheIdentity: 'content', resumeFailures: 'replay' })
  expect(replayed.status).toBe('completed')
  expect(replayed.calls.map(call => call.state).filter(state => state !== 'cached')).toEqual([])
  expect(dispatched).not.toHaveBeenCalled()
})
