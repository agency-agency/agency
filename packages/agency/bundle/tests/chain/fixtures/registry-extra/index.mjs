// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (the `addon` fixture: a package with `agency.bundle.patch`, one row, a plugin with name and apply); the verb is the one registered by ../registry-addon/index.mjs, with this package's name.
export const name = '@cordis-accounts/chain-extra'
export const inject = ['commands']

export function apply(ctx) {
  ctx.commands.register({
    name: 'chain.extra',
    summary: 'What the second registry plugin says, and the process it runs in.',
    handler: () => ({ greeting: 'hello from the extra', pid: process.pid }),
  })
}
