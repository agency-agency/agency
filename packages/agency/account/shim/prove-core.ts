// SHIM proof, not a product file. A throwaway core for the account proof: the command table, the real credentials provider and authorization service over $AGENCY_HOME, the account plugin (the real sleep between polls, the service address and a heartbeat of one second as its config, one clock seam for the expiry case), and the socket. Run by prove.sh under runtime-test.
import { Context } from '@deepseek-ai/cordis'
import Authorization from '@agency-agency/authorization'
import Commands from '@agency-agency/commands'
import * as CommandsSocket from '@agency-agency/commands-socket'
import LocalCredentialProvider from '@agency-agency/credentials-local'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as Account from '../src/index.ts'

const ctx = new Context()
await ctx.plugin(Commands)
await ctx.plugin(LocalCredentialProvider, { watch: false })
await ctx.plugin(Authorization)
// The plugin as the Loader would load it, with one proof-only seam: the clock jumps past the code's lifetime while $PROVE_SCRATCH/skew exists (a real code lives 30 minutes).
const skew = join(process.env.PROVE_SCRATCH!, 'skew')
await ctx.plugin({ name: Account.name, inject: Account.inject, Config: Account.Config, apply: Account.createPlugin({ now: () => new Date(Date.now() + (existsSync(skew) ? 1_801_000 : 0)) }) }, { serviceUrl: process.env.PROVE_SERVICE!, heartbeatMs: 1000 })
await ctx.plugin(CommandsSocket, { path: process.env.AGENCY_CORE_SOCKET! })
console.log('core listening')
process.on('SIGTERM', () => { void ctx[Context.root].fiber.dispose().then(() => process.exit(0)) })
