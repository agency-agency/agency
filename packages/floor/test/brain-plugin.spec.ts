// The `brain` plugin on a bare Cordis Context over the real composition (testFloor) and stand-in `hc` and `control`
// services: it attaches brain delivery, registers `up`, `down` and `worker.adopt`, and its fiber's end undoes both.
import { Context } from '@deepseek-ai/cordis'
import { FakeHc } from '@factory-floor/hc/fake'
import { afterEach, expect, it } from 'vitest'
import * as brain from '../src/brain-plugin.ts'
import { testFloor } from './composition-fixture.ts'

let floor: Awaited<ReturnType<typeof testFloor>> | undefined
afterEach(async () => { await floor?.remove(); floor = undefined })

it('attaches brain delivery and the standing methods, and takes both away when its fiber ends', async () => {
  floor = await testFloor()
  const fake = new FakeHc()
  const methods = new Map<string, readonly string[]>()
  const ctx = new Context()
  await ctx.plugin({ name: 'stand-ins', apply: (child: Context) => {
    child.provide('orchestrator', floor!.floor)
    child.provide('hc', { portAs: () => fake, state: { connected: true, core: { id: fake.coreId, version: fake.version } } })
    child.provide('control', { path: '/tmp/ff-brain-plugin.sock', methods: () => [],
      register: (method: string, _handler: unknown, options: { roles: readonly string[] }) => {
        methods.set(method, options.roles)
        return () => { methods.delete(method) }
      } })
  } })
  const fiber = ctx.plugin(brain, {})
  await fiber
  expect(floor.floor.assessor.attached()).toBe(true)
  expect(Object.fromEntries(methods)).toEqual({ up: ['person'], down: ['person'], 'worker.adopt': ['person', 'brain'] })
  await fiber.dispose()
  expect(floor.floor.assessor.attached()).toBe(false)
  expect(methods.size).toBe(0)
  // A second load on the same floor attaches again: the relay and notice handlers stay registered once.
  const again = ctx.plugin(brain, {})
  await again
  expect(floor.floor.assessor.attached()).toBe(true)
  await again.dispose()
})
