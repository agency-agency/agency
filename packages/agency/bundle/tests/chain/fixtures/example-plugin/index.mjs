// Donors: agency-agency/example-plugin@9437b7ea94b0330167e37bca0ae2f855606e00cf index.mjs (one command, `example.hello`, which answers with its version).
export const name = 'agency-example-plugin'
export const inject = ['commands']

export const VERSION = '1.0.0'

export function apply(ctx) {
  ctx.commands.register({
    name: 'example.hello',
    summary: 'Says hello from the example plugin.',
    handler: () => ({ hello: 'agency', version: VERSION }),
  })
}
