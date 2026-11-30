// SHIM proof, not a product file. A throwaway core for the client proof: the command table, the socket plugin, the tree
// over a real Loader (loaded rows and rows that fail), the plugin verbs over a stand-in manager, and two commands that
// stream. Run by prove-client.sh under runtime-test. Remove with the rest of this folder.
import { writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Commands from '@agency-agency/commands'
import * as CommandsSocket from '@agency-agency/commands-socket'
import * as Inventory from '@agency-agency/inventory'
import * as PluginCommands from '@agency-agency/plugin-commands'

const scratch = process.env.PROVE_SCRATCH!
const log = (line: string) => appendFileSync(join(scratch, 'core.log'), `${line}\n`)
writeFileSync(join(scratch, 'throws-at-import.mjs'), 'throw new Error("boom at import")\n')

const ctx = new Context()
ctx.baseUrl = pathToFileURL(join(scratch, 'entry.mjs')).href
ctx.provide('profileContext', { name: process.env.PROVE_PROFILE ?? 'prove' } as never)
await ctx.plugin(Loader)
await ctx.plugin(Commands)
ctx.loader.builtins.active = () => {}
ctx.loader.builtins.failing = { apply() { throw new Error('apply threw') } }
await ctx.loader.create({ name: 'cordis:active' })
await ctx.loader.create({ name: 'cordis:failing' })
await ctx.loader.create({ name: './throws-at-import.mjs' })
await ctx.loader.create({ name: 'cordis:off', disabled: true })
await ctx.plugin(Inventory)

const manager = {
  setPluginEnabled: async (id: string, enabled: boolean) => ({ changed: true, application: id === 'protected' ? 'failed' : 'applied', stage: 'enable', target: id, enabled }),
  installBundle: async (spec: string) => ({ changed: true, application: 'applied', stage: 'install', target: spec }),
  listPlugins: async () => [], listBundles: async () => [],
}
ctx.provide('pluginManager', manager as never)
await ctx.plugin(PluginCommands)

ctx.plugin({
  name: 'prove-streams',
  inject: ['commands'],
  apply(inner: Context) {
    inner.commands.register({
      name: 'prove.login',
      summary: 'Notify two states, then answer with the final one.',
      handler: async (_params, call) => {
        call.notify({ state: 'NeedsLogin', url: 'https://login.example/abc' })
        await new Promise(resolve => setTimeout(resolve, 50))
        call.notify({ state: 'Starting' })
        await new Promise(resolve => setTimeout(resolve, 50))
        return { state: 'Running' }
      },
    })
    inner.commands.register({
      name: 'prove.wait',
      summary: 'Wait until the caller goes.',
      handler: (_params, call) => {
        call.notify({ state: 'waiting' })
        log('wait started')
        return new Promise((resolve) => { call.signal.addEventListener('abort', () => { log('wait aborted: the handler saw its signal abort'); resolve(undefined) }, { once: true }) })
      },
    })
  },
})
await ctx.plugin(CommandsSocket, {})
log('core listening')
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => { void ctx.fiber.dispose().then(() => process.exit(0)) })
}
setInterval(() => {}, 1 << 30)
