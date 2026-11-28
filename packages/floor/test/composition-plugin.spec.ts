/**
 * The `orchestrator` plugin (`src/index.ts`) on a bare Cordis Context with the `store` plugin, the timer and a stand-in
 * `hc` service and a stand-in `commandsSocket`: it reads floor.jsonc into the Machine, provides the composition as `ctx.orchestrator`,
 * stops it with its fiber, stays inert with `engine: false`, and exits 78 on a broken or missing host config or a row naming a
 * retired key.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import { FakeHc } from '@factory-floor/hc/fake'
import * as store from '@factory-floor/store/plugin'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as orchestrator from '../src/index.ts'
import { FloorConfigError } from '../src/floor-config.ts'
import { FloorComposition } from '../src/app/composition.ts'
import { HcExecutor } from '../src/executor/hc-executor.ts'

const CONFIG = `{
  // The owner's requests come through the direct Source.
  "owner": { "id": "tom", "name": "Tom" },
  "recipes": { "fake": { "harness": "shell", "argv": ["fake-worker", "{briefFile}"], "use_when": "tests", "caveat": "" } },
  "defaultRecipe": "fake",
  "cwd": "/tmp",
  "executor": { "watchSeconds": 30 },
}`

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'floor-plugin-'))
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }) })

/**
 * A Context with the timer, the store on a temp state directory, an `hc` service that follows no core and the `commandsSocket`
 * service as a path that is computed, never bound; `close` lets the store go.
 */
async function base(socket = join(directory, 'control.sock')): Promise<{ ctx: Context; close: () => Promise<void> }> {
  const ctx = new Context()
  await ctx.plugin({ name: 'commands-socket-stand-in', apply: (child: Context) => { child.provide('commandsSocket', { path: socket } as never) } })
  await ctx.plugin(Timer)
  const opened = ctx.plugin(store, { stateDir: join(directory, 'state'), lockWaitMs: 0 })
  await opened
  // The hc service's surface the floor reads: a FakeHc port per caller, and a shared stream that never says anything.
  const hc = new FakeHc()
  await ctx.plugin({ name: 'hc-stand-in', apply: (child: Context) => {
    child.provide('hc', { state: { core: null }, terminal: () => undefined, portAs: () => hc, subscribe: () => () => {} } as never)
  } })
  return { ctx, close: async () => { await opened.dispose() } }
}
const configAt = (text: string) => { const path = join(directory, 'floor.jsonc'); writeFileSync(path, text); return path }

it('provides the floor as ctx.orchestrator with the Machine from floor.jsonc, and stops it with its fiber', async () => {
  const { ctx, close } = await base()
  const fiber = ctx.plugin(orchestrator, { configPath: configAt(CONFIG), engine: true, passSeconds: 2 })
  await fiber
  const floor = ctx.get('orchestrator')
  expect(floor).toBeInstanceOf(FloorComposition)
  expect(floor!.machine).toMatchObject({ stateDir: join(directory, 'state'), owner: { id: 'tom', name: 'Tom' }, defaultRecipe: 'fake', cwd: '/tmp' })
  expect(floor!.machine.recipes.fake).toEqual({ harness: 'shell', argv: ['fake-worker', '{briefFile}'], env: {}, passEnv: [], reportsStatus: false,
    use_when: 'tests', caveat: '' })
  expect(floor!.masterId).toMatch(/^floor-[0-9a-f]{12}$/)
  expect(floor!.health.runtime?.state).toBe('ready')
  // The hc executor runs the workers: its health is ready once it resumed.
  expect(floor!.executor).toBeInstanceOf(HcExecutor)
  expect(floor!.health.worker).toMatchObject({ state: 'ready' })
  await fiber.dispose()
  expect(floor!.closing()).toBe(true)
  expect(ctx.get('orchestrator')).toBeUndefined()
  await close()
})

it('hands its workers the worker-only socket beside the one the commands-socket row serves, wherever that row put it', async () => {
  const served = join(directory, 'elsewhere', 'floor.sock')
  const { ctx, close } = await base(served)
  const lines: string[] = []
  ctx.logger.exporter({ export: message => { if (message.type === 'info') lines.push(message.args.map(String).join(' ')) } })
  const fiber = ctx.plugin(orchestrator, { configPath: configAt(CONFIG), engine: true, passSeconds: 2 })
  await fiber
  expect(lines.join('\n')).toContain(join(directory, 'elsewhere', 'floor.worker.sock'))
  await fiber.dispose()
  await close()
})

it('refuses a profile whose orchestrator row still names the admission key, and says what to do', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  try {
    // Either value it once took, and a row kept inert with engine false: each names a gate the floor no longer has.
    for (const [admission, engine] of [['queue', true], ['rules', true], ['queue', false]] as const) {
      const { ctx, close } = await base()
      const logged: unknown[][] = []
      ctx.logger.exporter({ export: entry => { if (entry.type === 'error' && entry.args[0] === 'start_failed: %s') logged.push(entry.args) } })
      const error = await Promise.resolve(ctx.plugin(orchestrator, { configPath: configAt(CONFIG), engine, passSeconds: 2, admission } as never)).catch((rejected: unknown) => rejected)
      expect(logged).toEqual([['start_failed: %s',
        expect.stringMatching(/^the orchestrator row names admission, which it no longer takes: no agent and no person gates admission: .*remove the key from the profile$/)]])
      // The refusal is a configuration error (EX_CONFIG, 78): the launcher maps it, the unit does not restart.
      expect(error).toBeInstanceOf(FloorConfigError)
      expect(error).toMatchObject({ exitCode: 78 })
      // Nothing started: no composition, no service.
      expect(ctx.get('orchestrator')).toBeUndefined()
      await close()
    }
    expect(exit).not.toHaveBeenCalled()
  } finally {
    exit.mockRestore()
  }
})

it('reloads the recipes and defaultRecipe from floor.jsonc into the Machine the executor reads; a broken file keeps them', async () => {
  const { ctx, close } = await base()
  const path = configAt(CONFIG)
  const fiber = ctx.plugin(orchestrator, { configPath: path, engine: true, passSeconds: 2 })
  await fiber
  const floor = ctx.get('orchestrator')!
  writeFileSync(path, CONFIG.replace('"defaultRecipe": "fake"', `"defaultRecipe": "fake-two"`)
    .replace('"caveat": "" } }', '"caveat": "" }, "fake-two": { "harness": "shell", "argv": ["fake-worker", "{brief}"] } }')
    .replace('"watchSeconds": 30', '"watchSeconds": 10'))
  expect(floor.reloadRecipes()).toMatchObject({ path, recipes: ['fake', 'fake-two'], defaultRecipe: 'fake-two', previousDefault: 'fake',
    added: ['fake-two'], removed: [], changed: [], notReloaded: ['executor'] })
  expect(floor.machine.defaultRecipe).toBe('fake-two')
  // The executor reads the same Machine: a retry may now name the new recipe.
  expect(() => floor.executor.reroute!('t-any', 'fake-two')).not.toThrow()
  writeFileSync(path, CONFIG.replace('"recipes": {', '"recipes": { "bad": { "harness": "x", "argv": ["x", "{nope}"] },'))
  expect(() => floor.reloadRecipes()).toThrow(expect.objectContaining({ kind: 'invalid_params', message: expect.stringContaining('bad: unknown placeholder {nope}'),
    data: { path, problems: [expect.stringContaining('bad: unknown placeholder {nope}')] } }))
  expect(Object.keys(floor.machine.recipes)).toEqual(['fake', 'fake-two'])
  expect(floor.machine.defaultRecipe).toBe('fake-two')
  await fiber.dispose()
  await close()
})

it('stays inert with engine false: no composition and no orchestrator service', async () => {
  const { ctx, close } = await base()
  const fiber = ctx.plugin(orchestrator, { configPath: join(directory, 'missing.jsonc'), engine: false, passSeconds: 2 })
  await fiber
  expect(ctx.get('orchestrator')).toBeUndefined()
  await fiber.dispose()
  await close()
})

it('logs start_failed and rejects with a config error that names exit code 78, on a broken or missing floor.jsonc, and never exits itself', async () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  try {
    for (const [path, message] of [
      [configAt('{ "owner": { "id": "tom" }, "recipes": {}, "defaultRecipe": "fake" }'), 'recipes: At least one recipe'],
      [join(directory, 'missing.jsonc'), 'No floor config at'],
    ] as const) {
      const { ctx, close } = await base()
      const logged: unknown[][] = []
      ctx.logger.exporter({ export: entry => { if (entry.type === 'error' && entry.args[0] === 'start_failed: %s') logged.push(entry.args) } })
      const error = await Promise.resolve(ctx.plugin(orchestrator, { configPath: path, engine: true, passSeconds: 2 })).catch((rejected: unknown) => rejected)
      // The launcher's audit maps `exitCode` to the process exit: 78 is EX_CONFIG, which the unit does not restart.
      expect(error).toBeInstanceOf(FloorConfigError)
      expect(error).toMatchObject({ exitCode: 78, message: expect.stringContaining(message) })
      expect(logged).toEqual([['start_failed: %s', expect.stringContaining(message)]])
      expect(ctx.get('orchestrator')).toBeUndefined()
      await close()
    }
    expect(exit).not.toHaveBeenCalled()
  } finally {
    exit.mockRestore()
  }
})
