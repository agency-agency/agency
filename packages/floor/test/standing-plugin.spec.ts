// The `standing` plugin on a bare Cordis Context over the real composition (testFloor) and stand-in `hc` and `control`
// services: it registers `up`, `down` and `worker.adopt` for a person, and its fiber's end takes them away.
import { Context } from '@deepseek-ai/cordis'
import { FakeHc } from '@factory-floor/hc/fake'
import { afterEach, expect, it } from 'vitest'
import * as standing from '../src/standing-plugin.ts'
import { testFloor } from './composition-fixture.ts'

let floor: Awaited<ReturnType<typeof testFloor>> | undefined
afterEach(async () => { await floor?.remove(); floor = undefined })

it('registers the standing methods for a person only, and takes them away when its fiber ends', async () => {
  floor = await testFloor()
  const fake = new FakeHc()
  const methods = new Map<string, readonly string[]>()
  const ctx = new Context()
  await ctx.plugin({ name: 'stand-ins', apply: (child: Context) => {
    child.provide('orchestrator', floor!.floor)
    child.provide('hc', { portAs: () => fake, state: { connected: true, core: { id: fake.coreId, version: fake.version } } })
    child.provide('control', { path: '/tmp/ff-standing-plugin.sock', methods: () => [],
      register: (method: string, _handler: unknown, options: { roles: readonly string[] }) => {
        methods.set(method, options.roles)
        return () => { methods.delete(method) }
      } })
  } })
  const fiber = ctx.plugin(standing, {})
  await fiber
  expect(Object.fromEntries(methods)).toEqual({ up: ['person'], down: ['person'], 'worker.adopt': ['person'] })
  await fiber.dispose()
  expect(methods.size).toBe(0)
})
