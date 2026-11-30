// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (the `addon` fixture: a package with `agency.bundle.patch`, one row, a plugin with name and apply whose source holds its version) and packages/boot/plugin-manager/tests/manager.spec.ts (a bundle fixture); the 30 Nov harness plugin devplug (the check that a plugin's Context is the launcher's).
import { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import manifest from './package.json' with { type: 'json' }

export const name = 'chain-probe'
export const inject = ['commands']
export const Config = Schema.object({ greeting: Schema.string().default('hello').volatile() })

export const VERSION = 'v1'

export function apply(ctx, config) {
  ctx.commands.register({
    name: 'chain.probe',
    summary: 'What the chain probe plugin is running: its version, its greeting, the core process and whether its Context is the launcher\'s.',
    handler: () => ({
      version: VERSION,
      manifestVersion: manifest.version,
      greeting: config.greeting.get(),
      pid: process.pid,
      launcherContext: ctx instanceof Context && ctx.get('pluginManager') !== undefined,
    }),
  })
}
