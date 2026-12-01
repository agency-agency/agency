// Donors: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/test/cli.spec.ts (runCli over a real server with a mock CliIo: a call and its output, an unknown command, a usage error, no core running; 169-431) and deepseek-ai/deepseek-harness@841f76d3 packages/sdk/protocol/tests/transport.spec.ts (notifications before a reply, abort); tailscale v1.98.10 cmd/tailscale/cli/up.go (a call that ends on its reply with exit 0, and Ctrl-C with exit 1).
// Changed: the server is a Cordis core with the command table and the socket plugin, not the prototype's createControlServer; every error exits 1 (the prototype's kinds are gone); the not-running text is tailscale's; new: a notification goes to stderr before the reply is printed, the reply ends the call, an interrupt closes the connection and the handler's signal aborts, a ChangeResult that did not apply exits 1, a connect error that is not "no core" is printed as Node gave it, no default profile, a socket path with spaces at both ends, a verb registered by a plugin file outside these packages.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Commands, { CommandError, type CommandSpec } from '@agency-agency/commands'
import * as CommandsSocket from '@agency-agency/commands-socket'
import { didNotApply, NOT_RUNNING, runCli, splitGlobals, type CliIo } from '../src/run.ts'

const contexts: Context[] = []
const directories: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const ctx of contexts.splice(0).reverse()) await ctx[Context.root].fiber.dispose()
  for (const directory of directories.splice(0)) {
    try { chmodSync(directory, 0o700) } catch { /* already gone */ }
    rmSync(directory, { recursive: true, force: true })
  }
})

function directory(): string {
  const path = mkdtempSync('/tmp/agency-cli-')
  directories.push(path)
  return path
}

/** A running core with the command table, the socket plugin and these verbs. Returns its socket path. */
async function core(verbs: CommandSpec[]): Promise<string> {
  const path = join(directory(), 'core.sock')
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Commands)
  ctx.plugin({
    name: 'test-verbs',
    inject: ['commands'],
    apply(inner: Context) { for (const verb of verbs) inner.commands.register(verb) },
  })
  await ctx.plugin(CommandsSocket, { path })
  return path
}

function mockIo(signal?: AbortSignal, env: Record<string, string | undefined> = {}): { io: CliIo; out: string[]; err: string[]; order: string[] } {
  const out: string[] = []
  const err: string[] = []
  const order: string[] = []
  const io: CliIo = {
    env,
    out: (text) => { out.push(text); order.push(`out:${text.trim()}`) },
    err: (text) => { err.push(text); order.push(`err:${text.trim()}`) },
    ...signal === undefined ? {} : { signal },
  }
  return { io, out, err, order }
}

const echo: CommandSpec = {
  name: 'echo',
  summary: 'Echo the text.',
  params: { text: { type: 'string', description: 'Text.', required: true, positional: true } },
  handler: params => ({ echoed: params.text }),
}

const table: CommandSpec = {
  name: 'rows',
  summary: 'Two rows.',
  handler: () => ({ columns: ['name', 'lives'], rows: [['Mia', 7], ['Tama', 9]] }),
}

describe('runCli, a call', () => {
  it('calls a command by its words and prints the answer, exit 0', async () => {
    const path = await core([echo, table])
    const first = mockIo()
    expect(await runCli(['--socket', path, 'echo', 'hello'], first.io)).toBe(0)
    expect(first.out.join('')).toBe('{\n  "echoed": "hello"\n}\n')
    expect(first.err).toEqual([])
    const second = mockIo()
    expect(await runCli(['rows', '--socket', path], second.io)).toBe(0)
    expect(second.out.join('')).toBe('name  lives\nMia   7\nTama  9\n')
  })

  it('takes the socket from $AGENCY_CORE_SOCKET, and --json prints JSON for a table', async () => {
    const path = await core([table])
    const { io, out } = mockIo(undefined, { AGENCY_CORE_SOCKET: path })
    expect(await runCli(['--json', 'rows'], io)).toBe(0)
    expect(JSON.parse(out.join(''))).toEqual({ columns: ['name', 'lives'], rows: [['Mia', 7], ['Tama', 9]] })
  })

  it('prints nothing for a command that answers nothing', async () => {
    const path = await core([{ name: 'quiet', summary: 'Nothing.', handler: () => undefined }])
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'quiet'], io)).toBe(0)
    expect([out, err]).toEqual([[], []])
  })

  it('a dotted command is reached by its words with a dot or with spaces', async () => {
    const path = await core([{ name: 'settings.update', summary: 'Set.', handler: () => ({ ok: true }) }])
    for (const words of [['settings.update'], ['settings', 'update']]) {
      const { io, out } = mockIo()
      expect(await runCli(['--socket', path, ...words], io)).toBe(0)
      expect(out.join('')).toBe('{\n  "ok": true\n}\n')
    }
  })

  it('a handler that throws is printed on stderr, exit 1', async () => {
    const path = await core([{ name: 'refuse', summary: 'Refuses.', handler: () => { throw new CommandError('conflict', 'the answer is no') } }])
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'refuse'], io)).toBe(1)
    expect(out).toEqual([])
    expect(err.join('')).toBe('agency: the answer is no\n')
  })

  it('--help and no words print the commands the core has, exit 0', async () => {
    const path = await core([echo])
    for (const words of [['--help'], []]) {
      const { io, out } = mockIo()
      expect(await runCli(['--socket', path, ...words], io)).toBe(0)
      expect(out.join('')).toMatch(/Usage: agency[^\n]*\n[\s\S]*Commands:\n[\s\S]*echo +Echo the text\./)
    }
  })

  it('<command> --help prints that command\'s usage, summary, arguments and flags, exit 0; an unknown command\'s, the list', async () => {
    const install: CommandSpec = {
      name: 'install_bundle', summary: 'Install a bundle.', handler: () => undefined,
      params: {
        target: { type: 'string', description: 'What to install.', required: true, positional: true },
        enabled: { type: 'boolean', description: 'On or off.' },
        approve: { type: 'string', description: 'The token the first answer gave.' },
        expected: { type: 'json', description: 'The package it must be.' },
      },
    }
    const path = await core([echo, install])
    const { io, out } = mockIo()
    expect(await runCli(['--socket', path, 'install_bundle', '--help'], io)).toBe(0)
    expect(out.join('')).toBe([
      'Usage: agency install_bundle <target> [--enabled / --no-enabled] [--approve <value>] [--expected <json>] [--json]', '', 'Install a bundle.', '',
      'Arguments and flags:', '  <target> (required)    What to install.', '  --enabled / --no-enabled    On or off.', '  --approve <value>    The token the first answer gave.',
      '  --expected <json>    The package it must be.', '',
    ].join('\n'))
    const other = mockIo()
    expect(await runCli(['--socket', path, 'nothing', '--help'], other.io)).toBe(0)
    expect(other.out.join('')).toMatch(/Commands:\n[\s\S]*echo +Echo the text\./)
  })

  it('the usage line puts the command first, as the launcher hands a line to the client only when its first word is not a flag', async () => {
    const path = await core([echo])
    const { io, out } = mockIo()
    expect(await runCli(['--socket', path, '--help'], io)).toBe(0)
    expect(out.join('')).toMatch(/^Usage: agency <command> \[\.\.\.args\] \[--json\] \[--socket <path>\] \[--profile <name>\]\n/)
  })
})

describe('runCli, what goes wrong', () => {
  it('an unknown verb exits 1 and names the verb and the commands there are', async () => {
    const path = await core([echo])
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'no.such'], io)).toBe(1)
    expect(out).toEqual([])
    expect(err.join('')).toMatch(/^agency: no command no\.such\nUsage:[\s\S]*\n  echo    Echo the text\.\n$/)
  })

  it('a dotted word whose tail names no command is an unknown verb, not the command its head names', async () => {
    let called = 0
    const path = await core([{ name: 'tree', summary: 'Rows.', handler: () => { called++; return { ok: true } } }])
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'tree.bogus'], io)).toBe(1)
    expect(out).toEqual([])
    expect(err.join('')).toMatch(/^agency: no command tree\.bogus\n/)
    expect(called).toBe(0)
  })

  it('a usage error names the command, exit 1, and nothing is called', async () => {
    let called = 0
    const path = await core([{ ...echo, handler: () => { called++ } }])
    const { io, err } = mockIo()
    expect(await runCli(['--socket', path, 'echo'], io)).toBe(1)
    expect(err.join('')).toBe('echo: missing required parameter "text"\n')
    const bogus = mockIo()
    expect(await runCli(['--socket', path, 'echo', 'x', '--bogus'], bogus.io)).toBe(1)
    expect(called).toBe(0)
  })

  it('with no core it prints the one sentence on stderr, exit 1, and makes no socket', async () => {
    const path = join(directory(), 'none.sock')
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'tree'], io)).toBe(1)
    expect(out).toEqual([])
    expect(err).toEqual([`${NOT_RUNNING}\n`])
    expect(NOT_RUNNING).toBe("failed to connect to local agency core; it doesn't appear to be running")
    expect(existsSync(path)).toBe(false)
  })

  it('a stale file at the path is also "not running"', async () => {
    const path = join(directory(), 'file.sock')
    writeFileSync(path, '')
    const { io, err } = mockIo()
    expect(await runCli(['--socket', path, 'tree'], io)).toBe(1)
    expect(err).toEqual([`${NOT_RUNNING}\n`])
  })

  it('any other connect error is printed as Node gave it after the program name, exit 1', async () => {
    const locked = directory()
    mkdirSync(join(locked, 'inner'))
    chmodSync(locked, 0)
    const { io, err } = mockIo()
    expect(await runCli(['--socket', join(locked, 'inner', 'core.sock'), 'tree'], io)).toBe(1)
    expect(err.join('')).toMatch(/^agency: connect EACCES /)
    expect(err.join('')).not.toContain(NOT_RUNNING)
  })

  it('a --socket path over the system limit is refused with the sentence the profile socket gets, exit 1', async () => {
    const { io, err } = mockIo()
    expect(await runCli(['--socket', `/tmp/${'x'.repeat(200)}.sock`, 'tree'], io)).toBe(1)
    expect(err.join('')).toMatch(/^agency: agency core socket path is 210 bytes, not under the \d+-byte sun_path of \w+: \/tmp\/x+\.sock\n$/)
  })

  it('no profile and no socket is an error that says so, exit 1', async () => {
    const { io, err } = mockIo()
    expect(await runCli(['tree'], io)).toBe(1)
    expect(err.join('')).toMatch(/^agency: .*profile/)
  })

  it('a flag that ends the line without its value is an error', async () => {
    const { io, err } = mockIo()
    expect(await runCli(['tree', '--socket'], io)).toBe(1)
    expect(err.join('')).toBe('agency: --socket takes a value\n')
  })

  it('the core going away during a call is an error, exit 1', async () => {
    const path = join(directory(), 'core.sock')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(Commands)
    ctx.plugin({
      name: 'slow',
      inject: ['commands'],
      apply(inner: Context) {
        inner.commands.register({ name: 'slow', summary: 'Waits.', handler: () => { setTimeout(() => { void ctx[Context.root].fiber.dispose() }, 20); return new Promise(() => {}) } })
      },
    })
    await ctx.plugin(CommandsSocket, { path })
    const { io, err } = mockIo()
    expect(await runCli(['--socket', path, 'slow'], io)).toBe(1)
    expect(err.join('')).toBe('agency: the agency core stopped before it answered\n')
  })
})

describe('runCli, a call that streams', () => {
  const count: CommandSpec = {
    name: 'count',
    summary: 'Notifies three states, then answers.',
    handler: async (_params, call) => {
      for (const n of [1, 2, 3]) {
        call.notify({ state: `step ${n}` })
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      return { state: 'final' }
    },
  }

  it('prints each notification on stderr as it arrives, then the final state on stdout, exit 0', async () => {
    const path = await core([count])
    const { io, order } = mockIo()
    expect(await runCli(['--socket', path, 'count'], io)).toBe(0)
    expect(order).toEqual([
      'err:{"state":"step 1"}', 'err:{"state":"step 2"}', 'err:{"state":"step 3"}',
      'out:{\n  "state": "final"\n}',
    ])
  })

  it('a reply that is an error ends it with exit 1, after the notifications', async () => {
    const path = await core([{ name: 'fails', summary: 'Notifies, then fails.', handler: (_p, call) => { call.notify({ state: 'waiting' }); throw new CommandError('timeout', 'gave up') } }])
    const { io, order } = mockIo()
    expect(await runCli(['--socket', path, 'fails'], io)).toBe(1)
    expect(order).toEqual(['err:{"state":"waiting"}', 'err:agency: gave up'])
  })

  it('an interrupt closes the connection: the handler sees its signal abort, exit 1, nothing more is printed', async () => {
    let seen: AbortSignal | undefined
    let aborted!: () => void
    const handlerSawAbort = new Promise<void>((resolve) => { aborted = resolve })
    let started!: () => void
    const handlerStarted = new Promise<void>((resolve) => { started = resolve })
    const path = await core([{
      name: 'wait',
      summary: 'Waits for the caller to go.',
      handler: (_params, call) => {
        seen = call.signal
        call.notify({ state: 'waiting' })
        call.signal.addEventListener('abort', aborted, { once: true })
        started()
        return new Promise(() => {})
      },
    }])
    const interrupt = new AbortController()
    const { io, out, err } = mockIo(interrupt.signal)
    const running = runCli(['--socket', path, 'wait'], io)
    await handlerStarted
    expect(seen?.aborted).toBe(false)
    while (err.length === 0) await new Promise(resolve => setTimeout(resolve, 5))
    interrupt.abort()
    expect(await running).toBe(1)
    await handlerSawAbort
    expect(seen?.aborted).toBe(true)
    expect(out).toEqual([])
    expect(err).toEqual(['{"state":"waiting"}\n'])
  })
})

describe('runCli, a change that did not apply', () => {
  const answer = (value: unknown): CommandSpec => ({ name: 'change', summary: 'Answers as the plugin manager does.', handler: () => value })

  it.each([
    ['applied', { changed: true, application: 'applied', stage: 'install', target: 't' }, 0],
    ['restart-required', { changed: true, application: 'restart-required', stage: 'install', target: 't' }, 1],
    ['an update that installed', { from: '1', to: '2', step: 'install', result: { application: 'applied' } }, 0],
    ['an update that failed to install', { from: '1', to: '2', step: 'install', result: { application: 'failed' } }, 1],
    ['an update that stopped at the check', { from: '1', to: '2', step: 'check', result: { application: 'applied' } }, 1],
    ['a list', [{ application: 'failed' }], 0],
    ['a string', 'failed', 0],
  ])('%s, with no error: printed, then the exit code the rule gives', async (_label, value, code) => {
    const path = await core([answer(value)])
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'change'], io)).toBe(code)
    expect(JSON.parse(out.join(''))).toEqual(value)
    expect(err).toEqual([])
  })

  const asked = { changed: false, application: 'failed', stage: 'install', target: 'acme/addon', error: { code: 'approval-required', diagnostic: 'acme-addon@1.0.0 is third-party.\nTo go ahead, run: agency install_bundle x --approve ap1-0', approval: { token: 'ap1-0' } } }

  it.each([
    ['a refusal with its words', asked, 'agency: acme-addon@1.0.0 is third-party.\nTo go ahead, run: agency install_bundle x --approve ap1-0\n'],
    ['a refusal with a code only', { changed: false, application: 'failed', stage: 'enable', target: 't', error: { code: 'management-required' } }, 'agency: t: management-required\n'],
    ['an update refused at its check', { from: '1', to: '2', step: 'check', result: { changed: false, application: 'failed', stage: 'install', target: 'p', error: { code: 'stale-approval', diagnostic: 'The approval is stale.' } } }, 'agency: The approval is stale.\n'],
    ['words that already name the program', { changed: true, application: 'failed', stage: 'enable', target: 'p', error: { code: 'operation-error', diagnostic: 'agency: warning: 1 entry did not activate\np: it throws' } }, 'agency: warning: 1 entry did not activate\np: it throws\n'],
    ['words with a terminal escape and a bidi override', { changed: false, application: 'failed', stage: 'install', target: 'p', error: { code: 'x', diagnostic: 'a\u001b[2Jb\u202ec\td' } }, 'agency: a\\u001b[2Jb\\u202ec\td\n'],
  ])('%s: said in words on stderr, exit 1, nothing on stdout', async (_label, value, said) => {
    const path = await core([answer(value)])
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'change'], io)).toBe(1)
    expect(out).toEqual([])
    expect(err.join('')).toBe(said)
  })

  it('--json prints the whole answer of a refusal instead, the approval\'s data with it, exit 1', async () => {
    const path = await core([answer(asked)])
    const { io, out, err } = mockIo()
    expect(await runCli(['--socket', path, 'change', '--json'], io)).toBe(1)
    expect(JSON.parse(out.join(''))).toEqual(asked)
    expect(err).toEqual([])
  })

  it('didNotApply is the one place the rule lives', () => {
    expect(didNotApply({ application: 'overridden' })).toBe(true)
    expect(didNotApply({ application: 'applied' })).toBe(false)
    expect(didNotApply(undefined)).toBe(false)
  })
})

describe('splitGlobals', () => {
  it('takes the globals from anywhere before a --, and leaves the rest as written', () => {
    expect(splitGlobals(['set_plugin', 'row', '--profile', 'work', '--no-enabled', '--json', '--socket=/x', '--', '--json'])).toEqual({
      json: true, socket: '/x', profile: 'work', help: false, rest: ['set_plugin', 'row', '--no-enabled', '--', '--json'],
    })
  })

  it('has no default profile of its own', () => {
    expect(splitGlobals(['tree']).profile).toBeUndefined()
  })
})

describe('a socket path with spaces', () => {
  it('reaches a core listening on it, by --socket and by $AGENCY_CORE_SOCKET on both ends', async () => {
    const path = join(directory(), 'a folder', 'core one.sock')
    vi.stubEnv('AGENCY_CORE_SOCKET', path)
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide('profileContext', { name: 'spaced' } as never)
    await ctx.plugin(Commands)
    await ctx.plugin(CommandsSocket, {})
    expect(existsSync(path)).toBe(true)
    const byFlag = mockIo()
    expect(await runCli(['--socket', path, 'commands.ls'], byFlag.io)).toBe(0)
    expect(byFlag.out.join('')).toMatch(/^name +summary\n/)
    const byEnv = mockIo(undefined, { AGENCY_CORE_SOCKET: path })
    expect(await runCli(['commands', 'ls'], byEnv.io)).toBe(0)
    expect(byEnv.out.join('')).toBe(byFlag.out.join(''))
  })
})

describe('a verb from a plugin outside these packages', () => {
  it('is registered by a plugin file the Loader loads, called by its words, and gone once the plugin is removed', async () => {
    const dir = directory()
    // Shaped as a store or account plugin would ship it: a file of its own that imports nothing of agency and injects `commands`.
    writeFileSync(join(dir, 'greeter.mjs'), [
      "export const name = 'greeter'",
      "export const inject = ['commands']",
      'export function apply(ctx) {',
      '  ctx.commands.register({',
      "    name: 'greet',",
      "    summary: 'Greet someone.',",
      "    params: { who: { type: 'string', description: 'Whom to greet.', required: true, positional: true } },",
      "    handler: async (params, call) => { call.notify({ state: 'greeting' }); return { greeted: params.who } },",
      '  })',
      '}',
      '',
    ].join('\n'))
    const path = join(dir, 'core.sock')
    const ctx = new Context()
    contexts.push(ctx)
    ctx.baseUrl = pathToFileURL(join(dir, 'entry.mjs')).href
    await ctx.plugin(Loader)
    await ctx.plugin(Commands)
    await ctx.plugin(CommandsSocket, { path })
    const id = await ctx.loader.create({ name: './greeter.mjs' })
    await vi.waitFor(() => expect(ctx.commands.has('greet')).toBe(true))
    const first = mockIo()
    expect(await runCli(['--socket', path, 'greet', 'Mia'], first.io)).toBe(0)
    expect(first.out.join('')).toBe('{\n  "greeted": "Mia"\n}\n')
    expect(first.err).toEqual(['{"state":"greeting"}\n'])
    ctx.loader.remove(id)
    await vi.waitFor(() => expect(ctx.commands.has('greet')).toBe(false))
    const after = mockIo()
    expect(await runCli(['--socket', path, 'greet', 'Mia'], after.io)).toBe(1)
    expect(after.err.join('')).toMatch(/^agency: no command greet Mia\n/)
  })
})
