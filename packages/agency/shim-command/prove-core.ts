// SHIM proof, not a product file. A throwaway core: a plain Cordis context with the command table and the socket plugin,
// two commands, no lifted launcher. Run by prove.sh under runtime-test. Remove with the rest of this folder.
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency-agency/commands'
import * as CommandsSocket from '@agency-agency/commands-socket'

const ctx = new Context()
ctx.provide('profileContext', { name: process.env.PROVE_PROFILE ?? 'prove' } as never)
await ctx.plugin(Commands)
ctx.plugin({
  name: 'prove-verbs',
  inject: ['commands'],
  apply(inner: Context) {
    inner.commands.register({
      name: 'prove.echo',
      summary: 'Echo the text.',
      params: { text: { type: 'string', description: 'Text.', required: true } },
      handler: params => ({ echoed: params.text }),
    })
    inner.commands.register({
      name: 'prove.count',
      summary: 'Notify three numbers, then answer.',
      handler: async (_params, call) => {
        for (const n of [1, 2, 3]) {
          call.notify({ n })
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        return { counted: 3 }
      },
    })
  },
})
await ctx.plugin(CommandsSocket, {})
process.stdout.write(`listening ${process.env.AGENCY_CORE_SOCKET ?? '(default path)'}\n`)
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => { void ctx.fiber.dispose().then(() => process.exit(0)) })
}
setInterval(() => {}, 1 << 30)
