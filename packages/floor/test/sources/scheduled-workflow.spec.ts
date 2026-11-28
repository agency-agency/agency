// A scheduled occurrence that carries a typed workflow request, read on the workflow Source's real runs: it starts one run of
// the three-node fixture, which runs to its end, and the same record replayed after a restart starts no second run.
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { key } from '@factory-floor/core'
import { Config, readInbox, scheduledKind, STARTED, type StartWorkflow } from '../../src/sources/scheduled.ts'
import { newDirectory } from '../fixture.ts'
import { FIXTURE, until, workflowHost, type WorkflowHost } from './workflow-host.ts'

const directories: string[] = [], hosts: WorkflowHost[] = []
afterEach(async () => {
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
    const work = join(directory, 'agency'), inbox = join(directory, 'inbox', 'scheduled')
    mkdirSync(join(work, 'flows'), { recursive: true }); mkdirSync(inbox, { recursive: true, mode: 0o700 })
    copyFileSync(FIXTURE, join(work, 'flows', 'fixture-3.workflow.js'))
    const kind = scheduledKind(Config({}))
    const boot = async () => {
      const h = workflowHost(directory); hosts.push(h)
      await h.started
      h.sources.register(kind)
      // The plugin's starter calls the Source's tool; the run's `startRun` is that tool's body.
      const start: StartWorkflow = async args => h.runs.startRun(args)
      return { h, read: () => readInbox(h.context, inbox, undefined, start) }
    }
    const first = await boot()
    writeFileSync(join(inbox, NAME), JSON.stringify(request(work)))
    expect(await first.read()).toMatchObject({ read: 1, started: 1, unstarted: 0 })
    const [run] = first.h.runs.status()
    expect(run).toMatchObject({ name: 'fixture-3', state: 'running' })
    expect(first.h.store.get(STARTED(key('scheduled', 'agency/communications', work, 'nightly-flow', '2026-11-29T02:00:00.000Z'))))
      .toMatchObject({ run: run!.run_id })
    // Each wave's nodes become Tickets of the run and end by their workers' reports.
    await first.h.report('a1', 'alpha'); await first.h.report('a2', 'beta')
    await first.h.report('b1', '{"a1":"alpha","a2":"beta"}')
    await until(() => first.h.runs.status(run!.run_id)[0]!.state === 'completed')
    expect(first.h.runs.status(run!.run_id)[0]!.nodes).toHaveLength(3)
    expect(first.h.store.tickets.list().map(ticket => ticket.title)).not.toContain('agency/communications:nightly-flow')
    await first.h.stop()

    // The restart: a new host on the same Store; the same bytes arrive again.
    const second = await boot()
    writeFileSync(join(inbox, NAME), JSON.stringify(request(work)))
    const tally = await second.read()
    expect(tally.read).toBe(1)
    expect([tally.started ?? 0, tally.unstarted ?? 0]).toEqual([0, 0])
    expect(second.h.runs.status()).toHaveLength(1)
  })
})
