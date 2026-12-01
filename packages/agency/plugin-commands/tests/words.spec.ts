// Donors: none for a test of the verbs from the command line: DSH has the verbs only as a model tool (cut). The words are DSH's own action and parameter names, as src/index.ts registers them.
// Changed: new. The client (runCli) and the socket plugin are the real ones, the plugin manager is the stand-in of verbs.spec.ts: it checks that each line of words reaches the manager as the arguments src/index.ts passes, and the exit code.
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency-agency/commands'
import * as CommandsSocket from '@agency-agency/commands-socket'
import { runCli } from '@agency-agency/cli'
import * as PluginCommands from '../src/index.ts'
import { pluginFolder } from './stand-in.ts'

const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx[Context.root].fiber.dispose()
  for (const directory of directories.splice(0)) { chmodSync(directory, 0o700); rmSync(directory, { recursive: true, force: true }) }
})

const applied = (target: string, application = 'applied') => ({ changed: true, application, stage: 'enable', target })

async function start() {
  const manager = {
    installBundle: vi.fn(async (spec: string) => applied(spec)),
    setPluginEnabled: vi.fn(async (id: string) => applied(id)),
    setBundleEnabled: vi.fn(async (name: string) => applied(name, 'failed')),
    removeBundle: vi.fn(async (name: string) => applied(name)),
    listVersions: vi.fn(),
    updateBundle: vi.fn(),
    listPlugins: vi.fn(async () => []),
    listBundles: vi.fn(async () => []),
  }
  const settings = { update: vi.fn(async () => {}) }
  const directory = mkdtempSync('/tmp/agency-words-')
  directories.push(directory)
  const path = join(directory, 'core.sock')
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  ctx.provide('pluginManager', manager as never)
  ctx.provide('settings', settings as never)
  await ctx.plugin(PluginCommands)
  await ctx.plugin(CommandsSocket, { path })
  const run = async (...words: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(['--socket', path, ...words], { env: {}, out: t => { out.push(t) }, err: t => { err.push(t) } })
    return { code, out: out.join(''), err: err.join('') }
  }
  return { manager, settings, run }
}

describe('the plugin verbs from the command line', () => {
  it('set_plugin <target> --no-enabled switches off, --enabled switches on', async () => {
    const { manager, run } = await start()
    expect((await run('set_plugin', 'row-1', '--no-enabled')).code).toBe(0)
    expect(manager.setPluginEnabled).toHaveBeenLastCalledWith('row-1', false)
    expect((await run('set_plugin', 'row-1', '--enabled')).code).toBe(0)
    expect(manager.setPluginEnabled).toHaveBeenLastCalledWith('row-1', true)
    const missing = await run('set_plugin', 'row-1')
    expect(missing.code).toBe(1)
    expect(missing.err).toMatch(/missing required parameter "enabled"/)
  })

  it('set_bundle that comes back failed exits 1 with the result printed', async () => {
    const { run } = await start()
    const result = await run('set_bundle', '@scope/b', '--no-enabled')
    expect(result.code).toBe(1)
    expect(JSON.parse(result.out)).toMatchObject({ application: 'failed', target: '@scope/b' })
  })

  it('install_bundle <path> with --registry, --approvedBuilds twice and --expected', async () => {
    const { manager, run } = await start()
    const checkout = pluginFolder()
    const result = await run('install_bundle', checkout, '--registry', 'https://registry.example/', '--approvedBuilds', 'a', '--approvedBuilds', 'b', '--expected', '{"name":"pkg","version":"1.0.0"}')
    expect(result.code).toBe(0)
    expect(manager.installBundle).toHaveBeenCalledWith(checkout, {
      registry: 'https://registry.example/', approvedBuilds: ['a', 'b'], expected: { name: 'pkg', version: '1.0.0' },
    })
    expect((await run('install_bundle', checkout, '--expected', '{bad')).code).toBe(1)
    expect(manager.installBundle).toHaveBeenCalledOnce()
  })

  it('remove_bundle, and settings update with a patch', async () => {
    const { manager, settings, run } = await start()
    expect((await run('remove_bundle', 'pkg')).code).toBe(0)
    expect(manager.removeBundle).toHaveBeenCalledWith('pkg')
    const set = await run('settings', 'update', 'row-1', '--patch', '{"level":"debug"}')
    expect(set).toEqual({ code: 0, out: '', err: '' })
    expect(settings.update).toHaveBeenCalledWith('row-1', { level: 'debug' })
  })
})
