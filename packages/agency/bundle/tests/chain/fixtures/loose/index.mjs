// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/reconciliation.spec.ts:59 (`export const name = "noop"`, a plugin file named by path in a profile row) and packages/boot/hmr/tests/package-reload.spec.ts (the addon fixture: a version in the source).
// A plugin that is only a file: no package, so no link in the profile and no import. Its only way to be reloaded on an edit is a hot reload root.
export const name = 'chain-loose'
export const inject = ['commands']

export const VERSION = 'l1'

export function apply(ctx) {
  ctx.commands.register({
    name: 'chain.loose',
    summary: 'The version of the loose chain plugin.',
    handler: () => ({ version: VERSION, pid: process.pid }),
  })
}
