// Donors: packages/agency/account/tests/loader.spec.ts (a core with the Loader whose `import` is pointed at
// in-memory modules) and packages/agency/commands-socket/tests/socket.spec.ts (error messages taken from a
// logger exporter); deepseek-ai/deepseek-harness@841f76d3 vendor/README.md P13 (Loader specs live in scripts/).
// Changed: new. Covers VENDORED.md P71: one group update that disables or removes the row providing a service
// and adds a row providing the same service leaves the new provider active, and a row removed, dropped by a
// later update or stopped while that update waits for the leaving rows is not started. Covers P72 too: a row
// whose cleanup never finishes is named in an error and holds nothing up for longer than the limit. Covers P74:
// a row that names another module under the same id runs that module. The last
// describe holds the known limit P71 leaves: rows of different groups are not ordered.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { boot, reconcileProfilePatches } from '@agency-agency/app-boot'
import { Context, FiberState, Logger, Service, type Exporter } from '@deepseek-ai/cordis'
import Loader, { Group, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx[Context.root].fiber.dispose()
})

class OldProvider extends Service {
  readonly who: string = 'old'
  constructor(ctx: Context) {
    super(ctx, 'credentials')
  }
}

class NewProvider extends Service {
  readonly who: string = 'new'
  constructor(ctx: Context) {
    super(ctx, 'credentials')
  }
}

/**
 * A consumer of `credentials` whose cleanup takes a while (a watcher or a flush). A provider's fiber
 * keeps its service registered until every dependent has unloaded, so this holds the old provision.
 */
const Consumer = {
  inject: ['credentials'],
  apply(ctx: Context) {
    ctx.effect(() => () => new Promise<void>((resolve) => setTimeout(resolve, 50)))
  },
}

/** The error messages `ctx` logs from now on. */
function errorsOf(ctx: Context) {
  const errors: string[] = []
  const exporter: Exporter = { export: (message) => { if (message.type === 'error') errors.push(Logger.format(exporter, message)) } }
  ctx.logger.exporter(exporter)
  return errors
}

/** A core with the Loader, whose modules are the given objects, and the error messages it logs. */
async function loaderCore(modules: Record<string, unknown>) {
  const ctx = new Context()
  contexts.push(ctx)
  const errors = errorsOf(ctx)
  await ctx.plugin(Loader)
  ctx.loader.import = ((name: string) => {
    if (!Object.hasOwn(modules, name)) throw new Error(`no module ${name}`)
    return Promise.resolve(modules[name])
  }) as typeof ctx.loader.import
  return { ctx, errors }
}

const provider = (ctx: Context) => (ctx.get('credentials') as { who?: string } | undefined)?.who

describe('EntryGroup.update: a row that replaces a provider', () => {
  const modules = { old: OldProvider, replacement: NewProvider, consumer: Consumer }

  for (const [name, leave] of [
    ['disables', (row: EntryOptions) => [{ ...row, disabled: true }]],
    ['removes', () => []],
  ] as const) {
    it(`${name} the old provider's row and adds the new one in one update: the new provider is active`, async () => {
      const { ctx, errors } = await loaderCore(modules)
      const old: EntryOptions = { id: 'credentials', name: 'old' }
      const consumer: EntryOptions = { id: 'consumer', name: 'consumer' }
      await ctx.loader.root.update([old, consumer])
      await ctx.loader.await()
      expect(provider(ctx)).toBe('old')
      expect(ctx.loader.store.consumer?.fiber?.state).toBe(FiberState.ACTIVE)

      await ctx.loader.root.update([...leave(old), { id: 'keys', name: 'replacement' }, consumer])
      await ctx.loader.await()

      expect(errors.filter((line) => line.includes('has been registered'))).toEqual([])
      expect(ctx.loader.store.credentials?.fiber?.state ?? FiberState.DISPOSED).not.toBe(FiberState.ACTIVE)
      expect(ctx.loader.store.keys?.fiber?.state).toBe(FiberState.ACTIVE)
      expect(provider(ctx)).toBe('new')
      expect(ctx.loader.store.consumer?.fiber?.state).toBe(FiberState.ACTIVE)
    })
  }
})

describe('EntryGroup.update: a row that names another module under the same id (P74)', () => {
  const modules = { old: OldProvider, replacement: NewProvider, consumer: Consumer, group: Group, quiet: { apply() {} } }
  const consumer: EntryOptions = { id: 'consumer', name: 'consumer' }
  const group = (id: string, config: EntryOptions[]): EntryOptions => ({ id, name: 'group', group: true, config })

  for (const [name, before, after] of [
    ['its new module runs in its place', [{ id: 'p', name: 'old' }], [{ id: 'p', name: 'replacement' }]],
    ['a new row may take over what its old module provided', [{ id: 'p', name: 'old' }], [{ id: 'p', name: 'quiet' }, { id: 'k', name: 'replacement' }]],
    ['in a nested group', [group('g', [{ id: 'p', name: 'old' }])], [group('g', [{ id: 'p', name: 'replacement' }])]],
    ['moved out of its group', [group('g', [{ id: 'p', name: 'old' }])], [group('g', []), { id: 'p', name: 'replacement' }]],
  ] as [string, EntryOptions[], EntryOptions[]][]) {
    it(name, async () => {
      const { ctx, errors } = await loaderCore(modules)
      await ctx.loader.root.update([...before, consumer])
      await ctx.loader.await()
      expect(provider(ctx)).toBe('old')

      await ctx.loader.root.update([...after, consumer])
      await ctx.loader.await()
      expect(errors).toEqual([])
      expect(provider(ctx)).toBe('new')
      expect(ctx.loader.store.p?.fiber?.state).toBe(FiberState.ACTIVE)
      expect(ctx.loader.store.consumer?.fiber?.state).toBe(FiberState.ACTIVE)
      expect(ctx.loader.root.data.map((row) => row.id)).toEqual([...after, consumer].map((row) => row.id))
    })
  }

  it('the old module never sees the new row\'s config, and the list keeps the row enabled', async () => {
    const seen: unknown[] = []
    const says = (who: string) => ({ apply(ctx: Context, config: unknown) { seen.push([who, config]); ctx.effect(() => () => { seen.push([who, 'stopped']) }) } })
    const { ctx, errors } = await loaderCore({ a: says('a'), b: says('b') })
    await ctx.loader.root.update([{ id: 'x', name: 'a', config: { n: 1 } }])
    await ctx.loader.await()
    await ctx.loader.root.update([{ id: 'x', name: 'b', config: { n: 2 } }])
    await ctx.loader.await()
    expect(seen).toEqual([['a', { n: 1 }], ['a', 'stopped'], ['b', { n: 2 }]])
    expect(ctx.loader.root.data).toEqual([{ id: 'x', name: 'b', config: { n: 2 } }])
    expect(errors).toEqual([])
  })

  it('a profile reload of a booted core runs the module the row names now', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agency-loader-module-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    const file = (name: string, text: string) => { writeFileSync(join(dir, name), text); return join(dir, name) }
    const module = (who: string) => file(`${who}.mjs`, `export function apply(ctx) { ctx.provide("whoRuns", ${JSON.stringify(who)}) }\n`)
    const [one, two] = [module('one'), module('two')]
    const ctx = await boot('agency-test', file('cordis.yml', '[]\n'), [{ insert: [{ id: 'row', name: one }] }])
    contexts.push(ctx)
    const errors = errorsOf(ctx)
    expect(ctx.get('whoRuns')).toBe('one')
    await reconcileProfilePatches(ctx, [{ insert: [{ id: 'row', name: two }] }], 'agency-test')
    expect(ctx.get('whoRuns')).toBe('two')
    expect(errors).toEqual([])
  })
})

describe('EntryGroup.update: the group changes while the leaving rows are disposed', () => {
  /** The old provider and its consumer running, and a module `other` that counts its running instances. */
  async function swapping(extra: EntryOptions[] = []) {
    let running = 0
    const Other = { apply(ctx: Context) { running++; ctx.effect(() => () => { running-- }) } }
    const { ctx, errors } = await loaderCore({ old: OldProvider, replacement: NewProvider, consumer: Consumer, other: Other })
    const old: EntryOptions = { id: 'credentials', name: 'old' }
    const swapped = (): EntryOptions[] => [{ ...old, disabled: true }, { id: 'keys', name: 'replacement' }, { id: 'consumer', name: 'consumer' }]
    await ctx.loader.root.update([old, { id: 'consumer', name: 'consumer' }, ...extra])
    await ctx.loader.await()
    return { ctx, errors, swapped, running: () => running }
  }
  // The consumer's cleanup holds the first step for 50 ms; this lands inside it.
  const whileDisposing = () => new Promise<void>((resolve) => setTimeout(resolve, 10))

  it('a row removed meanwhile stays removed', async () => {
    const { ctx, swapped, running } = await swapping([{ id: 'other', name: 'other' }])
    expect(running()).toBe(1)
    const update = ctx.loader.root.update([...swapped(), { id: 'other', name: 'other' }])
    await whileDisposing()
    ctx.loader.remove('other')
    await update
    await ctx.loader.await()
    expect(ctx.loader.store.other).toBeUndefined()
    expect(ctx.loader.root.data.map((row) => row.id)).toEqual(['credentials', 'keys', 'consumer'])
    expect(running()).toBe(0)
    expect(provider(ctx)).toBe('new')
  })

  it('of two overlapping updates the later list wins', async () => {
    const { ctx, errors, swapped, running } = await swapping()
    const first = ctx.loader.root.update([...swapped(), { id: 'other', name: 'other' }])
    await whileDisposing()
    const second = ctx.loader.root.update(swapped())
    await Promise.all([first, second])
    await ctx.loader.await()
    expect(ctx.loader.store.other).toBeUndefined()
    expect(running()).toBe(0)
    expect(errors.filter((line) => line.includes('has been registered'))).toEqual([])
    expect(provider(ctx)).toBe('new')
    expect(ctx.loader.store.consumer?.fiber?.state).toBe(FiberState.ACTIVE)
  })

  it('a group stopped meanwhile starts nothing', async () => {
    const { ctx, swapped, running } = await swapping()
    const update = ctx.loader.root.update([...swapped(), { id: 'other', name: 'other' }])
    await whileDisposing()
    ctx.loader.root.stop()
    await update
    await ctx.loader.await()
    expect(Object.keys(ctx.loader.store)).toEqual([])
    expect(running()).toBe(0)
  })
})

describe('a row whose cleanup never finishes', () => {
  const realTimeout = setTimeout
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(async () => {
    for (const ctx of contexts.splice(0).reverse()) await settles(ctx[Context.root].fiber.dispose())
    vi.useRealTimers()
  })

  /** Whether `task` settles within `seconds` of the fake clock. Files are read in real time between the steps. */
  async function settles(task: Promise<unknown>, seconds = 100) {
    let settled = false
    void task.catch(() => {}).then(() => { settled = true })
    for (let second = 0; second < seconds && !settled; second++) {
      await new Promise((resolve) => realTimeout(resolve, 2))
      if (!settled) await vi.advanceTimersByTimeAsync(1000)
    }
    return settled
  }

  const cleanup = (run: () => unknown) => ({ apply(ctx: Context) { ctx.effect(() => run, 'test: flush') } })
  const hanging = cleanup(() => new Promise(() => {}))
  const quiet = { apply() {} }
  const hangs = (errors: string[]) => errors.filter((line) => line.includes('has not finished'))
  const row = (id: string, name = id): EntryOptions => ({ id, name })
  const group = (id: string, config: EntryOptions[]): EntryOptions => ({ id, name: 'group', group: true, config })

  for (const [name, leave] of [
    ['disabled', [{ ...row('stuck', 'nameless'), disabled: true }]],
    ['removed', []],
  ] as const) {
    it(`${name}: the other rows start, later updates do not wait again, and the error names the row and its plugin`, async () => {
      // The module exports no name, so its fiber has its parent's; the error takes the row's.
      const { ctx, errors } = await loaderCore({ nameless: hanging, quiet })
      await ctx.loader.root.update([row('stuck', 'nameless')])
      await ctx.loader.await()

      expect(await settles(ctx.loader.root.update([...leave, row('first', 'quiet')]))).toBe(true)
      expect(ctx.loader.store.first?.fiber?.state).toBe(FiberState.ACTIVE)
      expect(hangs(errors)).toEqual([expect.stringMatching(/row "stuck" \(plugin nameless\).*test: flush/)])

      expect(await settles(ctx.loader.root.update([...leave, row('first', 'quiet'), row('second', 'quiet')]), 1)).toBe(true)
      // The profile reload waits for this after each update.
      expect(await settles(ctx.loader.await(), 1)).toBe(true)
      expect(ctx.loader.store.second?.fiber?.state).toBe(FiberState.ACTIVE)
      expect(hangs(errors)).toHaveLength(1)
    })
  }

  it('that consumes a replaced provider: the error names the consumer, and the new provider becomes active', async () => {
    const { ctx, errors } = await loaderCore({ old: OldProvider, replacement: NewProvider, consumer: { ...hanging, inject: ['credentials'] } })
    await ctx.loader.root.update([row('credentials', 'old'), row('consumer')])
    await ctx.loader.await()
    expect(await settles(ctx.loader.root.update([row('keys', 'replacement'), row('consumer')]))).toBe(true)
    await ctx.loader.await()
    expect(hangs(errors)).toEqual([expect.stringContaining('"consumer"')])
    expect(errors).toHaveLength(1)
    expect(provider(ctx)).toBe('new')
    expect(ctx.loader.store.consumer?.fiber?.state).toBe(FiberState.ACTIVE)
  })

  for (const [name, next] of [['a group that stays', [group('outer', [])]], ['a group that leaves', []]] as const) {
    it(`in ${name}: the error names the row and not its group`, async () => {
      const { ctx, errors } = await loaderCore({ group: Group, stuck: hanging, quiet })
      await ctx.loader.root.update([group('outer', [row('stuck')])])
      await ctx.loader.await()
      expect(await settles(ctx.loader.root.update([...next, row('other', 'quiet')]))).toBe(true)
      expect(ctx.loader.store.other?.fiber?.state).toBe(FiberState.ACTIVE)
      expect(hangs(errors)).toEqual([expect.stringContaining('"stuck"')])
    })
  }

  it('and whose config changed starts again with the new config', async () => {
    const seen: unknown[] = []
    const { ctx, errors } = await loaderCore({ stuck: { apply(ctx: Context, config: unknown) { seen.push(config); hanging.apply(ctx) } } })
    await ctx.loader.root.update([{ ...row('stuck'), config: { n: 1 } }])
    await ctx.loader.await()
    expect(await settles(ctx.loader.root.update([{ ...row('stuck'), config: { n: 2 } }]))).toBe(true)
    expect(seen).toEqual([{ n: 1 }, { n: 2 }])
    expect(hangs(errors)).toHaveLength(1)
  })

  it('is told from one that is slow, which is waited for, and one that fails late, whose error is logged', async () => {
    const after = (seconds: number, end: () => void) => cleanup(() => new Promise<void>((resolve, reject) => {
      setTimeout(() => { try { resolve(end()) } catch (error) { reject(error as Error) } }, seconds * 1000)
    }))
    let finished = false
    const { ctx, errors } = await loaderCore({
      slow: after(20, () => { finished = true }), late: after(40, () => { throw new Error('flush failed') }), quiet,
    })
    await ctx.loader.root.update([row('slow'), row('late')])
    await ctx.loader.await()
    expect(await settles(ctx.loader.root.update([row('late')]))).toBe(true)
    expect(finished).toBe(true)
    expect(errors).toEqual([])
    expect(await settles(ctx.loader.root.update([]))).toBe(true)
    expect(errors).toEqual([expect.stringContaining('"late"')])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(errors).toHaveLength(2)
    expect(errors[1]).toContain('flush failed')
  })

  it('does not hold up a profile reload of a booted core', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agency-loader-hang-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    const file = (name: string, text: string) => { writeFileSync(join(dir, name), text); return join(dir, name) }
    const stuck = file('stuck.mjs', 'export function apply(ctx) { ctx.effect(() => () => new Promise(() => {})) }\n')
    const other = file('other.mjs', 'export function apply(ctx) { ctx.provide("otherStarted", true) }\n')
    const ctx = await boot('agency-test', file('cordis.yml', '[]\n'), [{ insert: [{ id: 'stuck', name: stuck }] }])
    contexts.push(ctx)
    const errors = errorsOf(ctx)
    const reload = (patches: Parameters<typeof reconcileProfilePatches>[1]) => reconcileProfilePatches(ctx, patches, 'agency-test')

    expect(await settles(reload([{ insert: [{ id: 'other', name: other }] }]))).toBe(true)
    expect(ctx.get('otherStarted')).toBe(true)
    expect(hangs(errors)).toEqual([expect.stringContaining(`stuck" (plugin ${stuck})`)])
    expect(await settles(reload([]))).toBe(true)
    expect(ctx.get('otherStarted')).toBeUndefined()
    expect(hangs(errors)).toHaveLength(1)
  })
})

// A known limit, not a wish (VENDORED.md P71): only the rows of one group are ordered. When a change orders rows
// across groups, these fail; then expect no such error and the provider 'new'.
describe('EntryGroup.update: a provider replaced by a row of another group', () => {
  const group = (id: string, config: EntryOptions[]): EntryOptions => ({ id, name: 'group', group: true, config })
  const old: EntryOptions = { id: 'credentials', name: 'old' }
  const keys: EntryOptions = { id: 'keys', name: 'replacement' }
  for (const [name, before, after] of [
    ['a sibling group', [group('a', [old]), group('b', [])], [group('a', []), group('b', [keys])]],
    ['the group around it', [group('a', [old])], [group('a', []), keys]],
  ] as const) {
    it(`${name}: the new provider still fails while the old one is unloading`, async () => {
      const { ctx, errors } = await loaderCore({ group: Group, old: OldProvider, replacement: NewProvider, consumer: Consumer })
      const consumer: EntryOptions = { id: 'consumer', name: 'consumer' }
      await ctx.loader.root.update([...before, consumer])
      await ctx.loader.await()
      expect(provider(ctx)).toBe('old')
      expect(ctx.loader.store.consumer?.fiber?.state).toBe(FiberState.ACTIVE)

      await ctx.loader.root.update([...after, consumer])
      await ctx.loader.await()
      expect(errors).toEqual([expect.stringContaining('service "credentials" has been registered')])
      expect(ctx.loader.store.keys?.fiber?.state).toBe(FiberState.FAILED)
      expect(provider(ctx)).toBeUndefined()
      expect(ctx.loader.store.consumer?.fiber?.state).toBe(FiberState.PENDING)
    })
  }
})
