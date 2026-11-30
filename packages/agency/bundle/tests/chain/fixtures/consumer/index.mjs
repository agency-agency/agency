// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (a plugin that reads what another provides) and packages/boot/hmr/tests/package-reload.spec.ts:286 (an entry left waiting for a service); the 30 Nov harness plugins pprov and pcons (N1 case 4e).
export const name = 'chain-consumer'
export const inject = ['commands', 'chainService']

export function apply(ctx) {
  ctx.commands.register({
    name: 'chain.consumer',
    summary: 'The version of the chain service the consumer sees.',
    handler: () => ({ service: ctx.chainService.version }),
  })
}
