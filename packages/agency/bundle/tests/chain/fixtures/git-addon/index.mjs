// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/tests/manager.spec.ts:344 (the Git repository fixture: a package with agency.bundle.patch and a patch, committed in a scratch repository) and packages/boot/hmr/tests/package-reload.spec.ts (the addon fixture).
export const name = 'chain-addon'
export const inject = ['commands']

export const VERSION = '1.0.0'

export function apply(ctx) {
  ctx.commands.register({
    name: 'chain.addon',
    summary: 'The version of the chain addon.',
    handler: () => ({ version: VERSION }),
  })
}
