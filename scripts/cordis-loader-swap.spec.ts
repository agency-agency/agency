// Donors: packages/agency/account/tests/loader.spec.ts (a core with the Loader whose `import` is pointed at
// in-memory modules) and packages/agency/commands-socket/tests/socket.spec.ts (error messages taken from a
// logger exporter); deepseek-ai/deepseek-harness@841f76d3 vendor/README.md P13 (Loader specs live in scripts/).
// Changed: new. Covers VENDORED.md P71: one group update that disables or removes the row providing a service
// and adds a row providing the same service leaves the new provider active, and a row removed, dropped by a
// later update or stopped while that update waits for the leaving rows is not started.
import { afterEach, describe, expect, it } from 'vitest'
import { Context, FiberState, Logger, Service, type Exporter } from '@deepseek-ai/cordis'
import Loader, { type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'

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

/** A core with the Loader, whose modules are the given objects, and the error messages it logs. */
async function loaderCore(modules: Record<string, unknown>) {
  const ctx = new Context()
  contexts.push(ctx)
  const errors: string[] = []
  const exporter: Exporter = { export: (message) => { if (message.type === 'error') errors.push(Logger.format(exporter, message)) } }
  ctx.logger.exporter(exporter)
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
