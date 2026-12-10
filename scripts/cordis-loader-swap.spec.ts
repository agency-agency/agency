// Donors: packages/agency/account/tests/loader.spec.ts (a core with the Loader whose `import` is pointed at
// in-memory modules) and packages/agency/commands-socket/tests/socket.spec.ts (error messages taken from a
// logger exporter); deepseek-ai/deepseek-harness@841f76d3 vendor/README.md P13 (Loader specs live in scripts/).
// Changed: new. Covers VENDORED.md P71: one group update that disables or removes the row providing a service
// and adds a row providing the same service leaves the new provider active.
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
