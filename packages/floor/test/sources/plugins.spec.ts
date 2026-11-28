// Each Source is a Cordis function plugin at `@factory-floor/floor/sources/<kind>`: named exports only (a default export
// would make the Loader drop `inject`), injecting `orchestrator` (the workflow Source also the `workflowEngine` it provides
// for); it registers its kind while it lives and lets it go on dispose.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { checkSync } from 'proper-lockfile'
import { WorkflowEngine } from '@factory-floor/workflow-engine'
import * as direct from '../../src/sources/direct.ts'
import Agencies from '@agency/agencies/service'
import * as intent from '../../src/sources/intent.ts'
import * as scheduled from '../../src/sources/scheduled.ts'
import * as workflow from '../../src/sources/workflow.ts'
import { floorHost, newDirectory, type FloorHost } from '../fixture.ts'
import { until } from './workflow-host.ts'

let hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

it('exports name, inject, Config and apply, and no default', () => {
  for (const plugin of [direct, intent, scheduled, workflow]) {
    expect(plugin).not.toHaveProperty('default')
    expect(plugin.inject).toEqual(plugin === workflow ? ['orchestrator', 'workflowEngine'] : plugin === intent ? ['orchestrator', 'agencies'] : ['orchestrator'])
    expect(typeof plugin.apply).toBe('function')
    expect(plugin.Config).toBeDefined()
  }
  expect([direct.name, intent.name, scheduled.name, workflow.name]).toEqual(['source-direct', 'source-intent', 'source-scheduled', 'source-workflow'])
})

it('registers each kind on the orchestrator while plugged in, and lets it go on dispose', async () => {
  const directory = newDirectory(); directories.push(directory)
  const h = floorHost(directory); hosts.push(h)
  const root = join(directory, 'agency')
  mkdirSync(join(root, '.agency', 'intent'), { recursive: true })
  writeFileSync(join(root, '.agency', 'intent', 'hello.md'), '# Hello\n\n## Done means\n\nIt says hello.\n')
  const ctx = new Context()
  ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', { ...h, ready: Promise.resolve() }) } })
  ctx.plugin(WorkflowEngine)
  // The agencies service the intent Source reads: the core's, here finding the one agency under the temporary directory.
  ctx.plugin(Agencies, { home: directory })
  const fibers = [ctx.plugin(direct), ctx.plugin(intent, { pollSeconds: 2 }), ctx.plugin(scheduled, { inbox: join(directory, 'inbox', 'scheduled') }),
    ctx.plugin(workflow, { pollMs: 500 })]
  for (const fiber of fibers) await fiber
  expect(['direct', 'intent', 'scheduled', 'workflow'].map(kind => !!h.sources.kind(kind))).toEqual([true, true, true, true])
  await until(() => h.offered().length === 1)
  expect(h.offered()[0]!.triggers[0]!.source).toBe('intent')
  const inbox = join(directory, 'inbox', 'scheduled')
  await until(() => checkSync(inbox))

  for (const fiber of fibers) await fiber.dispose()
  expect(['direct', 'intent', 'scheduled', 'workflow'].map(kind => !!h.sources.kind(kind))).toEqual([false, false, false, false])
  expect(checkSync(inbox)).toBe(false)
})

it('fails the start on a configuration key a Source does not use: start_failed, a rejected start, never a process exit', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  const ctx = new Context()
  const errors: unknown[] = []
  ctx.logger.exporter({ export: message => { if (message.type === 'error') errors.push(...message.args.map(String)) } })
  const directory = newDirectory(); directories.push(directory)
  const h = floorHost(directory); hosts.push(h)
  ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', h) } })
  await ctx.plugin(scheduled, { inbx: '/tmp/x' })
  expect(h.sources.kind('scheduled')).toBeUndefined()
  expect(exit).not.toHaveBeenCalled()
  expect(errors).toContain('start_failed: %s')
  expect(JSON.stringify(errors)).toContain('inbx')
  exit.mockRestore()
})
