// Donors: packages/agency/cli/tests/run.spec.ts ("a verb from a plugin outside these packages": a core with the Loader, an entry created with `ctx.loader.create`, removed with `ctx.loader.remove`); deepseek-ai/deepseek-harness@841f76d3 packages/boot/app-boot/src/config-schema/native.ts (`isNativeConfigSchema`, the test of a native Schemastery Config) and @deepseek-ai/cordis 4.2.0-alpha.2 lib/index.js `resolveConfig` (a Config is read through `~standard.validate`).
// Changed: new file. It answers whether the donor's zod `Config` is accepted by Cordis 4.2.0-alpha.2 and DSH's Loader, and shows that the Schemastery `Config` this plugin exports is, through a real Loader entry. The zod Config's default heartbeat is an hour.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Authorization from '@agency-agency/authorization'
import Commands, { type TableResult } from '@agency-agency/commands'
import * as Inventory from '@agency-agency/inventory'
import LocalCredentialProvider from '@agency-agency/credentials-local'
import { isNativeConfigSchema } from '../../../boot/app-boot/src/config-schema/native.ts'
import * as Account from '../src/index.ts'
import { HostPluginConfig } from '../src/index.ts'
import { fakeService, removeHomes, tmpHome, type FakeService } from './helpers.ts'

const contexts: Context[] = []
const services: FakeService[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx[Context.root].fiber.dispose()
  for (const svc of services.splice(0)) await svc.close()
  removeHomes()
})

/** A core with the Loader, whose entry named `module` is this plugin (the Loader's `import` is pointed at the module, which a test cannot resolve by name). */
async function loaderCore(modules: Record<string, unknown>): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Loader)
  const real = ctx.loader.import.bind(ctx.loader)
  ctx.loader.import = ((name: string, ...rest: unknown[]) => Object.hasOwn(modules, name) ? Promise.resolve(modules[name]) : (real as (...args: unknown[]) => unknown)(name, ...rest)) as typeof ctx.loader.import
  await ctx.plugin(Commands)
  await ctx.plugin(Inventory)
  await ctx.plugin(LocalCredentialProvider, { agencyHome: tmpHome(), watch: false })
  await ctx.plugin(Authorization)
  return ctx
}

/** The tree's row of a module: its phase and diagnostic, as `agency tree` shows them. */
async function rowOf(ctx: Context, moduleName: string): Promise<{ phase: unknown; diagnostic: unknown }> {
  const result = await ctx.commands.dispatch('tree', {}, { signal: AbortSignal.timeout(5000), notify: () => false }) as TableResult
  const row = result.rows.find((candidate) => candidate[1] === moduleName)
  if (row === undefined) throw new Error(`no row for ${moduleName}`)
  return { phase: row[3], diagnostic: row[4] }
}

describe("the plugin's Config in the Loader", () => {
  it('a row of the profile loads the plugin: defaults are filled by Config, the verbs register, and removing the row takes them off', async () => {
    const svc = await fakeService()
    services.push(svc)
    let host: Account.AccountHost | undefined
    const ctx = await loaderCore({ 'cordis-accounts': { ...Account, apply: Account.createPlugin({ serviceUrl: `${svc.url}/`, agencyHome: tmpHome(), onHost: (h) => { host = h } }) } })
    const id = await ctx.loader.create({ name: 'cordis-accounts', config: { heartbeatMs: 0 } })
    await vi.waitFor(() => expect(ctx.commands.has('status')).toBe(true))
    expect(ctx.commands.has('login')).toBe(true)
    expect(ctx.commands.has('logout')).toBe(true)
    expect((await rowOf(ctx, 'cordis-accounts')).phase).toBe('active')
    expect(host?.opts.config).toMatchObject({ serviceUrl: svc.url, clientId: 'cordis-host', heartbeatMs: 0, requestTimeoutMs: 10_000 })
    ctx.loader.remove(id)
    await vi.waitFor(() => expect(ctx.commands.has('status')).toBe(false))
    expect(ctx.commands.has('login')).toBe(false)
  })

  it('a row cannot name the service address or the home (a plugin\'s patch could): the plugin is misconfigured, and nothing is asked of that address', async () => {
    const svc = await fakeService()
    services.push(svc)
    for (const config of [{ serviceUrl: svc.url }, { agencyHome: tmpHome() }]) {
      let host: Account.AccountHost | undefined
      const ctx = await loaderCore({ 'cordis-accounts': { ...Account, apply: Account.createPlugin({ agencyHome: tmpHome(), onHost: (h) => { host = h } }) } })
      await ctx.loader.create({ name: 'cordis-accounts', config: { ...config, heartbeatMs: 0 } })
      await vi.waitFor(() => expect(ctx.commands.has('login')).toBe(true))
      expect(host?.opts.misconfigured).toBe('config.invalid')
      expect(host?.opts.config.serviceUrl).toBe('https://account.agency.agency')
      await expect(ctx.commands.dispatch('login', {}, { signal: AbortSignal.timeout(5000), notify: () => false })).rejects.toMatchObject({ message: 'The accounts plugin is misconfigured on this host.' })
    }
    expect(svc.log).toEqual([])
  })

  it('a config that Config refuses fails the row with the validation message, and the core keeps running', async () => {
    const ctx = await loaderCore({ 'cordis-accounts': Account })
    await ctx.loader.create({ name: 'cordis-accounts', config: { heartbeatMs: -1 } })
    await vi.waitFor(async () => expect((await rowOf(ctx, 'cordis-accounts')).phase).toBe('failed'))
    expect(ctx.commands.has('status')).toBe(false)
    expect(String((await rowOf(ctx, 'cordis-accounts')).diagnostic)).toMatch(/heartbeatMs/)
    expect(ctx.commands.has('commands.ls')).toBe(true)
  })

  it('Config is a native Schemastery schema, as DSH\'s config-schema tool needs; the zod object is not', () => {
    expect(isNativeConfigSchema(Account.Config)).toBe(true)
    expect(isNativeConfigSchema(HostPluginConfig)).toBe(false)
  })

  it('the donor\'s zod Config as a plugin\'s Config is accepted by Cordis and the Loader at run time: it validates, defaults and rejects', async () => {
    let seen: unknown
    const zodPlugin = { name: 'zod-config', Config: HostPluginConfig, apply: (_ctx: Context, config: unknown) => { seen = config } }
    const ctx = await loaderCore({ 'zod-config': zodPlugin })
    const valid = await ctx.loader.create({ name: 'zod-config', config: { serviceUrl: 'http://127.0.0.1:1/' } })
    await vi.waitFor(() => expect(seen).toBeDefined())
    expect(seen).toEqual({ serviceUrl: 'http://127.0.0.1:1', clientId: 'cordis-host', heartbeatMs: 3_600_000, requestTimeoutMs: 10_000 })
    seen = undefined
    const refused = await ctx.loader.create({ name: 'zod-config', config: { nonsense: 1 } })
    // Rows are found by the entry id `create` returned, not by position: the tree lists entries in the Loader's
    // store order, and an all-digit random id (about one in fifty) is an integer key, which an object lists first.
    const rows = async () => (await ctx.commands.dispatch('tree', {}, { signal: AbortSignal.timeout(5000), notify: () => false }) as TableResult).rows.filter((row) => row[1] === 'zod-config')
    await vi.waitFor(async () => expect(Object.fromEntries((await rows()).map((row) => [row[0], row[3]]))).toEqual({ [valid]: 'active', [refused]: 'failed' }))
    expect(seen).toBeUndefined()
    expect(String((await rows()).find((row) => row[0] === refused)![4])).toMatch(/invalid config/)
  })
})
