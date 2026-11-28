// A scheduled occurrence that carries a typed workflow request, read on the workflow Source's real runs and started through its
// own tool, as the plugin entry starts it: one run of the three-node fixture, which runs to its end. Replayed after a restart,
// the record starts no second run, even when its script was edited in between.
import { appendFileSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { key } from '@factory-floor/core'
import { Config, OCCURRENCE_RUN, readInbox, scheduledKind, workflowStarter } from '../../src/sources/scheduled.ts'
import { newDirectory } from '../fixture.ts'
import { FIXTURE, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

const directories: string[] = [], hosts: WorkflowHost[] = [], lifetimes: AbortController[] = []
afterEach(async () => {
  for (const lifetime of lifetimes.splice(0)) lifetime.abort()
  for (const host of hosts.splice(0)) await host.stop().catch(() => {})
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const NAME = 'agency+communications~nightly-flow@20261129T0200Z.json'
const request = (cwd: string) => ({ v: 1, kind: 'schedule', namespace: 'agency/communications', item: 'nightly-flow', name: 'Nightly flow', cwd,
  due: '2026-11-29T02:00:00.000Z', missed: 0, revision: '5a1c7e9b3d20', workflow: { script: 'flows/fixture-3.workflow.js', args: { tag: 't' } },
  by: 'scheduled-heartbeat', at: '2026-11-29T02:00:04.000Z' })

describe('a scheduled workflow occurrence on the workflow Source', () => {
  it('runs the three-node workflow to its end, and starts no second run when the record is replayed after a restart', async () => {
    const directory = newDirectory(); directories.push(directory)
    const work = join(directory, 'agency'), inbox = join(directory, 'inbox', 'scheduled'), script = join(work, 'flows', 'fixture-3.workflow.js')
    mkdirSync(join(work, 'flows'), { recursive: true }); mkdirSync(inbox, { recursive: true, mode: 0o700 })
    copyFileSync(FIXTURE, script)
    const occurrence = key('scheduled', 'agency/communications', work, 'nightly-flow', '2026-11-29T02:00:00.000Z')
    const kind = scheduledKind(Config({}))
    const boot = async () => {
      const h = workflowHost(directory); hosts.push(h)
      await h.started
      h.sources.register(kind)
      const lifetime = new AbortController(); lifetimes.push(lifetime)
      // The round reads through a Source context whose health entries are the workflow kind's; a round reports none.
      const read = () => readInbox(h.context, inbox, { startWorkflow: workflowStarter(h.sources, lifetime.signal) })
      return { h, read, replay: () => { writeFileSync(join(inbox, NAME), JSON.stringify(request(work))); return read() } }
    }
    const first = await boot()
    expect(await first.replay()).toMatchObject({ read: 1, started: 1, unstarted: 0 })
    const [run] = first.h.runs.status()
    expect(run).toMatchObject({ name: 'fixture-3', state: 'running' })
    expect(first.h.run(run!.run_id)).toMatchObject({ requestedBy: occurrence, args: { tag: 't' }, cwd: work })
    expect(first.h.store.get(OCCURRENCE_RUN(occurrence))).toMatchObject({ run: run!.run_id })
    // Each wave's nodes become Tickets of the run and end by their workers' reports.
    await first.h.report('a1', 'alpha'); await first.h.report('a2', 'beta')
    await first.h.report('b1', '{"a1":"alpha","a2":"beta"}')
    await until(() => first.h.runs.status(run!.run_id)[0]!.state === 'completed')
    expect(first.h.runs.status(run!.run_id)[0]!.nodes).toHaveLength(3)
    // The run's three nodes are the only Tickets: the occurrence itself is no request for a worker.
    expect(first.h.store.tickets.list()).toHaveLength(3)
    await first.h.stop()

    // The restart, with the script edited in between: the run's identity would change with it, so it is the Source's note of
    // the occurrence's run that starts nothing.
    appendFileSync(script, '// edited after the run\n')
    const second = await boot()
    expect(await second.replay()).toMatchObject({ read: 1, started: 0, unstarted: 0 })
    expect(second.h.runs.status()).toHaveLength(1)
    // A crash after the run was stored and before the note: the script as it was, the run's own identity returns the first run.
    copyFileSync(FIXTURE, script)
    second.h.store.delete(OCCURRENCE_RUN(occurrence))
    expect(await second.replay()).toMatchObject({ read: 1, started: 0, unstarted: 0 })
    expect(second.h.runs.status()).toHaveLength(1)
    expect(second.h.store.get(OCCURRENCE_RUN(occurrence))).toMatchObject({ run: run!.run_id })
  })
})
