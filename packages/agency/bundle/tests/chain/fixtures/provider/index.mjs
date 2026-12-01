// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (the shared-lib fixture's value, here a service) and packages/boot/hmr/tests/package-manifest-dispatch.spec.ts.
export const name = 'chain-provider'

export const VERSION = 'p1'

export function apply(ctx) {
  ctx.provide('chainService', { version: VERSION })
}
