// Donors: packages/agency/cli/tests/run.spec.ts (a throwaway core: a Context with the command table and the socket plugin, in a scratch folder) and deepseek-ai/deepseek-harness@841f76d3 packages/credentials/credentials-local/tests/local.spec.ts (`boot`: the provider mounted on a Context with a home).
// Changed: new file. The core has the real credentials provider (credentials-local, over the scratch home), the real authorization service and this plugin, so the credential file is the one a person's core writes.
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Authorization from '@agency-agency/authorization'
import Commands from '@agency-agency/commands'
import * as CommandsSocket from '@agency-agency/commands-socket'
import { runCli, type CliIo } from '@agency-agency/cli'
import LocalCredentialProvider from '@agency-agency/credentials-local'
import * as Account from '../src/index.ts'
import { createPlugin, type ApplyOverrides } from '../src/index.ts'

/** A poll that waits 5 ms, not the service's interval, so a test does not wait for seconds. */
const fastSleep = (_ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason)
  const timer = setTimeout(resolve, 5)
  signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
})

const contexts: Context[] = []
const directories: string[] = []

export async function stopCores(): Promise<void> {
  for (const ctx of contexts.splice(0).reverse()) await ctx[Context.root].fiber.dispose()
  for (const directory of directories.splice(0)) {
    try { chmodSync(directory, 0o700) } catch { /* already gone */ }
    rmSync(directory, { recursive: true, force: true })
  }
}

export interface Core {
  ctx: Context
  /** Stop this core: its plugins are disposed, its socket removed. */
  stop(): Promise<void>
  /** The scratch home: HOME and AGENCY_HOME of this core. */
  home: string
  socket: string
  host: Account.AccountHost
  credentials: string
  /** One command line against this core, with its streams collected. */
  run(words: string[], signal?: AbortSignal, onErr?: (text: string) => void): Promise<{ code: number; out: string; err: string }>
}

/** A running core: the command table, the real credentials provider and authorization service over a scratch home, this plugin, the socket. `config` is the row's, but for `serviceUrl`, which goes to `createPlugin`. */
export async function startCore(config: Record<string, unknown>, overrides: ApplyOverrides = {}, home?: string): Promise<Core> {
  // The service address is not a field of the row (config.ts): it is passed to the plugin, as a test does.
  const { serviceUrl, ...row } = config as { serviceUrl?: string }
  const directory = mkdtempSync('/tmp/agency-account-')
  directories.push(directory)
  const scratch = home ?? join(directory, 'home')
  const socket = join(directory, 'core.sock')
  const ctx = new Context()
  contexts.push(ctx)
  let host!: Account.AccountHost
  await ctx.plugin(Commands)
  await ctx.plugin(LocalCredentialProvider, { agencyHome: scratch, watch: false })
  await ctx.plugin(Authorization)
  await ctx.plugin({
    name: Account.name,
    inject: Account.inject,
    Config: Account.Config,
    apply: createPlugin({ sleep: fastSleep, ...overrides, agencyHome: scratch, ...(serviceUrl === undefined ? {} : { serviceUrl }), onHost: (h) => { host = h; overrides.onHost?.(h) } }),
  }, { heartbeatMs: 0, hostVersion: '0.1.0', ...row })
  await ctx.plugin(CommandsSocket, { path: socket })
  const run: Core['run'] = async (words, signal, onErr) => {
    const out: string[] = []
    const err: string[] = []
    const io: CliIo = {
      env: {},
      out: (text) => { out.push(text) },
      err: (text) => { err.push(text); onErr?.(text) },
      ...signal === undefined ? {} : { signal },
    }
    const code = await runCli(['--socket', socket, ...words], io)
    return { code, out: out.join(''), err: err.join('') }
  }
  const stop = async () => { await ctx[Context.root].fiber.dispose() }
  return { ctx, stop, home: scratch, socket, host, credentials: join(scratch, '.credentials.yaml'), run }
}
