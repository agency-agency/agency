import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ControlError, createControlServer } from '@agency/rpc'
import type { CommandDescriptor, ParamSpec } from '@agency/commands'
import { findCommand, argvToParams, UsageError } from '../src/args.ts'
import { render } from '../src/render.ts'
import { runCli, splitGlobals, type CliIo } from '../src/run.ts'

function cmd(name: string, params: Record<string, ParamSpec> = {}, stream = false): CommandDescriptor {
  return { name, summary: `summary of ${name}`, params, roles: ['person'], stream }
}

function mockIo(): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  const io: CliIo = {
    env: {},
    cwd: '/tmp',
    out: text => { out.push(text) },
    err: text => { err.push(text) },
  }
  return { io, out, err }
}

async function withServer(options: { commands: CommandDescriptor[]; dispatch: (method: string, params: unknown) => unknown }, body: (path: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'cli-spec-XXXXXX'))
  const path = join(dir, 'core.sock')
  const server = await createControlServer({
    path,
    onHello: () => ({ identity: {}, result: {} }),
    dispatch: (method, params, _call) => {
      if (method === 'commands.schema') return { version: 1, commands: options.commands }
      const outcome = options.dispatch(method, params)
      if (outcome instanceof ControlError) throw outcome
      return outcome
    },
  })
  try {
    await body(path)
  } finally {
    await server.close()
  }
}

describe('findCommand', () => {
  const commands = [cmd('agencies.ls'), cmd('agencies.ls.close'), cmd('cats.show')]

  it('matches a dotted name and reports the words it used', () => {
    const found = findCommand(commands, ['agencies', 'ls', 'x'])
    expect(found).toMatchObject({ used: 2 })
    expect(found?.descriptor.name).toBe('agencies.ls')
  })

  it('lets the longest dotted match win', () => {
    const found = findCommand(commands, ['agencies', 'ls', 'close'])
    expect(found?.used).toBe(3)
    expect(found?.descriptor.name).toBe('agencies.ls.close')
  })

  it('matches a single-word command', () => {
    const found = findCommand([cmd('ls')], ['ls', '-l'])
    expect(found).toMatchObject({ used: 1 })
  })

  it('returns undefined when the words are a partial name', () => {
    expect(findCommand(commands, ['agencies'])).toBeUndefined()
  })

  it('returns undefined when nothing matches', () => {
    expect(findCommand(commands, ['no.such'])).toBeUndefined()
    expect(findCommand(commands, [])).toBeUndefined()
  })
})

describe('argvToParams', () => {
  const base = cmd('t.v')

  it('reads a string flag', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n' } }), ['--name', 'Mia'])).toEqual({ name: 'Mia' })
  })

  it('reads a short flag', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', short: 'n' } }), ['-n', 'Mia'])).toEqual({ name: 'Mia' })
  })

  it('reads a boolean flag', () => {
    expect(argvToParams(cmd('t.v', { dry: { type: 'boolean', description: 'd' } }), ['--dry'])).toEqual({ dry: true })
  })

  it('parses a number flag', () => {
    expect(argvToParams(cmd('t.v', { count: { type: 'number', description: 'c' } }), ['--count', '3'])).toEqual({ count: 3 })
  })

  it('throws UsageError for an empty number', () => {
    expect(() => argvToParams(cmd('t.v', { count: { type: 'number', description: 'c' } }), ['--count', ''])).toThrow(UsageError)
  })

  it('throws UsageError for a non-number', () => {
    expect(() => argvToParams(cmd('t.v', { count: { type: 'number', description: 'c' } }), ['--count', 'not'])).toThrow(UsageError)
  })

  it('parses a json flag', () => {
    expect(argvToParams(cmd('t.v', { meta: { type: 'json', description: 'm' } }), ['--meta', '{"a":1}'])).toEqual({ meta: { a: 1 } })
  })

  it('throws UsageError for invalid json', () => {
    expect(() => argvToParams(cmd('t.v', { meta: { type: 'json', description: 'm' } }), ['--meta', '{bad'])).toThrow(UsageError)
  })

  it('accumulates a many flag', () => {
    expect(argvToParams(cmd('t.v', { tag: { type: 'string', description: 't', many: true } }), ['--tag', 'a', '--tag', 'b'])).toEqual({ tag: ['a', 'b'] })
  })

  it('parses each element of a many number flag', () => {
    expect(argvToParams(cmd('t.v', { score: { type: 'number', description: 's', many: true } }), ['--score', '2', '--score', '3'])).toEqual({ score: [2, 3] })
  })

  it('fills a single positional', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', positional: true } }), ['Mia'])).toEqual({ name: 'Mia' })
  })

  it('fills two positionals in declaration order', () => {
    expect(argvToParams(cmd('t.v', { first: { type: 'string', description: 'f', positional: true }, second: { type: 'string', description: 's', positional: true } }), ['a', 'b'])).toEqual({ first: 'a', second: 'b' })
  })

  it('lets a many positional swallow the rest', () => {
    expect(argvToParams(cmd('t.v', { rest: { type: 'string', description: 'r', positional: true, many: true } }), ['a', 'b', 'c'])).toEqual({ rest: ['a', 'b', 'c'] })
  })

  it('throws UsageError for excess positionals', () => {
    expect(() => argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', positional: true } }), ['a', 'b'])).toThrow(UsageError)
  })

  it('throws UsageError for a missing required param', () => {
    expect(() => argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', required: true } }), [])).toThrow(UsageError)
  })

  it('accepts a present required param', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', required: true } }), ['--name', 'Mia'])).toEqual({ name: 'Mia' })
  })

  it('throws UsageError for an unknown flag', () => {
    expect(() => argvToParams(base, ['--bogus'])).toThrow(UsageError)
  })
})

describe('render', () => {
  const tableResult = { columns: ['name', 'lives'], rows: [['Mia', 7], ['Tama', 9]] }

  it('renders a TableResult as an aligned table', () => {
    expect(render(tableResult, { json: false })).toBe('name  lives\nMia   7\nTama  9')
  })

  it('renders an empty TableResult as its header', () => {
    expect(render({ columns: ['name'], rows: [] }, { json: false })).toBe('name')
  })

  it('renders anything else as two-space JSON', () => {
    expect(render({ ok: true }, { json: false })).toBe('{\n  "ok": true\n}')
  })

  it('prints JSON for a TableResult when json is set', () => {
    expect(render(tableResult, { json: true })).toBe(JSON.stringify(tableResult, null, 2))
  })
})

describe('splitGlobals: the one splitter of the agency program, which the floor\'s verbs share', () => {
  it('takes the global flags from anywhere and hands back the rest, with the tokens the verb parser needs', () => {
    expect(splitGlobals(['--json', 'ticket', 'ls', '--socket', '/s.sock', '--open', '--profile=work'])).toEqual({
      json: true, socket: '/s.sock', profile: 'work', help: false, version: false, rest: ['ticket', 'ls', '--open'],
      globals: ['--json', '--socket', '/s.sock', '--profile=work'] })
    expect(splitGlobals(['ps', '-h', '-V'])).toMatchObject({ help: true, version: true, rest: ['ps'], globals: [], profile: 'floor' })
  })

  it('names a --socket or --profile that ends the line without its value, and invents none', () => {
    expect(splitGlobals(['tree', '--socket'])).toMatchObject({ socket: undefined, missing: '--socket', rest: ['tree'], globals: ['--socket'] })
    expect(splitGlobals(['tree', '--profile'])).toMatchObject({ profile: 'floor', missing: '--profile', rest: ['tree'], globals: ['--profile'] })
    expect(splitGlobals(['tree', '--socket', '/s.sock'])).not.toHaveProperty('missing')
  })

  it('takes no flag after `--`: those words are the verb\'s, as written', () => {
    expect(splitGlobals(['say', '--json', '--', '--help', 'is', 'broken', '--json'])).toMatchObject({ json: true, help: false,
      rest: ['say', '--', '--help', 'is', 'broken', '--json'], globals: ['--json'] })
  })
})

describe('runCli', () => {
  const options = { binName: 'agency', version: '1.0.0' }

  it('refuses a --socket or --profile without its value as usage, and never falls back to the default floor', async () => {
    const calls: string[] = []
    await withServer({ commands: [cmd('tree')], dispatch: method => { calls.push(method); return {} } }, async path => {
      for (const flag of ['--socket', '--profile']) {
        const { io, err } = mockIo()
        expect(await runCli(['tree', flag], { ...io, env: { AGENCY_FLOOR_SOCKET: path } }, options)).toBe(2)
        expect(err.join('')).toBe(`agency: ${flag} takes a value\n`)
      }
    })
    expect(calls).toEqual([])
  })

  it('prints version and returns 0 without connecting', async () => {
    const { io, out, err } = mockIo()
    const code = await runCli(['--version'], io, options)
    expect(code).toBe(0)
    expect(out.join('')).toBe('agency 1.0.0\n')
    expect(err.join('')).toBe('')
  })

  /** A socket as the floor's worker-only one is: it takes only a `hello` that names a terminal with its launch token. */
  async function withWorkerSocket(body: (path: string, hellos: unknown[]) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'cli-spec-XXXXXX'))
    const path = join(dir, 'core.worker.sock')
    const hellos: unknown[] = []
    const server = await createControlServer({
      path,
      onHello: params => {
        hellos.push(params)
        const hello = params as { terminal?: string; token?: string }
        if (hello.terminal !== 't7' || hello.token !== 'secret') throw new ControlError('forbidden', 'a hello without its terminal and launch token is refused here')
        return { identity: { role: 'worker' }, result: { role: 'worker' } }
      },
      dispatch: method => {
        if (method === 'commands.schema') return { version: 1, commands: [cmd('report')] }
        return { done: true }
      },
    })
    try { await body(path, hellos) } finally { await server.close() }
  }

  it('says its worker hello first on a worker-only socket, from its terminal and its token file', async () => {
    await withWorkerSocket(async (path, hellos) => {
      const tokenFile = join(path, '..', 'token')
      await writeFile(tokenFile, 'secret\n')
      const { io, out, err } = mockIo()
      const code = await runCli(['report', '--socket', path], { ...io, env: { HC_TERMINAL_ID: 't7', AGENCY_FLOOR_TOKEN_FILE: tokenFile } }, options)
      expect({ code, err: err.join('') }).toEqual({ code: 0, err: '' })
      expect(hellos).toEqual([{ terminal: 't7', token: 'secret' }])
      expect(out.join('')).toContain('done')
    })
  })

  it('says what a worker-only socket answers a caller outside any worker, instead of that the core is not running', async () => {
    await withWorkerSocket(async path => {
      const { io, err } = mockIo()
      const code = await runCli(['report', '--socket', path], io, options)
      expect(code).toBe(13)
      expect(err.join('')).toContain('forbidden: ')
      expect(err.join('')).not.toContain('not running')
    })
  })

  it('prints help and returns 0 when the core is running', async () => {
    const commands = [cmd('cats.show'), cmd('cats.feed')]
    await withServer({ commands, dispatch: () => ({}) }, async path => {
      const { io, out } = mockIo()
      const code = await runCli(['--help', '--socket', path], io, options)
      expect(code).toBe(0)
      expect(out.join('')).toContain('cats.show')
      expect(out.join('')).toContain('cats.feed')
    })
  })

  it('prints help and returns 0 with no verb when the core is running', async () => {
    const commands = [cmd('cats.show')]
    await withServer({ commands, dispatch: () => ({}) }, async path => {
      const { io, out } = mockIo()
      const code = await runCli(['--socket', path], io, options)
      expect(code).toBe(0)
      expect(out.join('')).toContain('cats.show')
    })
  })

  it('prints the globals and that the core is not running, returning 0, for --help without a core', async () => {
    const { io, out } = mockIo()
    const code = await runCli(['--help', '--socket', join(tmpdir(), 'no-such-core.sock')], io, options)
    expect(code).toBe(0)
    expect(out.join('')).toContain('core is not running')
  })

  it('returns 2 with the reason, and no stack, when there is no place for the socket or the profile name is refused', async () => {
    for (const [argv, reason] of [[['cats.show'], /neither AGENCY_FLOOR_SOCKET nor XDG_RUNTIME_DIR/], [['--profile', '../x', 'cats.show'], /profile name/]] as const) {
      const { io, err } = mockIo()
      expect(await runCli([...argv], { ...io, env: argv[0] === '--profile' ? { XDG_RUNTIME_DIR: tmpdir() } : {} }, options)).toBe(2)
      expect(err.join('')).toMatch(reason)
    }
  })

  it('returns 5 for a verb when nothing listens on the socket', async () => {
    const { io } = mockIo()
    const code = await runCli(['--socket', join(tmpdir(), 'no-such-core.sock'), 'cats.show'], io, options)
    expect(code).toBe(5)
  })

  it('calls a command and prints its result', async () => {
    const commands = [cmd('cats.show', { name: { type: 'string', description: 'n', positional: true } })]
    await withServer({ commands, dispatch: (method: string, params: unknown) => { const p = params as Record<string, unknown> | undefined; return method === 'cats.show' ? { cat: p?.name, lives: 7 } : {} } }, async path => {
      const { io, out } = mockIo()
      const code = await runCli(['--socket', path, 'cats.show', 'Mia'], io, options)
      expect(code).toBe(0)
      expect(out.join('')).toContain('"cat": "Mia"')
      expect(out.join('')).toContain('"lives": 7')
    })
  })

  it('prints JSON with --json, even for a table', async () => {
    const commands = [cmd('cats.ls', {}, false)]
    await withServer({ commands, dispatch: () => ({ columns: ['name'], rows: [['Mia']] }) }, async path => {
      const { io, out } = mockIo()
      const code = await runCli(['--json', '--socket', path, 'cats.ls'], io, options)
      expect(code).toBe(0)
      expect(out.join('')).toBe(JSON.stringify({ columns: ['name'], rows: [['Mia']] }, null, 2) + '\n')
    })
  })

  it('returns 2 for an unknown flag', async () => {
    const commands = [cmd('cats.show', { name: { type: 'string', description: 'n' } })]
    await withServer({ commands, dispatch: () => ({}) }, async path => {
      const { io, err } = mockIo()
      const code = await runCli(['--socket', path, 'cats.show', '--bogus'], io, options)
      expect(code).toBe(2)
      expect(err.join('')).toContain('cats.show')
    })
  })

  it('returns 2 for a missing required param', async () => {
    const commands = [cmd('cats.feed', { food: { type: 'string', description: 'f', required: true } })]
    await withServer({ commands, dispatch: () => ({}) }, async path => {
      const { io, err } = mockIo()
      const code = await runCli(['--socket', path, 'cats.feed'], io, options)
      expect(code).toBe(2)
      expect(err.join('')).toContain('cats.feed')
    })
  })

  it('returns 3 for not_found', async () => {
    const commands = [cmd('cats.lost')]
    await withServer({ commands, dispatch: () => { throw new ControlError('not_found', 'no such cat') } }, async path => {
      const { io, err } = mockIo()
      const code = await runCli(['--socket', path, 'cats.lost'], io, options)
      expect(code).toBe(3)
      expect(err.join('')).toContain('not_found')
    })
  })

  it('returns 6 for invalid_params', async () => {
    const commands = [cmd('cats.feed', { food: { type: 'string', description: 'f', required: true } })]
    await withServer({ commands, dispatch: (method: string, params: unknown) => { const p = params as Record<string, unknown> | undefined; if (p?.food === '') throw new ControlError('invalid_params', 'empty food'); return { fed: p?.food } } }, async path => {
      const { io, err } = mockIo()
      const code = await runCli(['--socket', path, 'cats.feed', '--food', ''], io, options)
      expect(code).toBe(6)
      expect(err.join('')).toContain('invalid_params')
    })
  })

  it('returns 13 for forbidden', async () => {
    const commands = [cmd('cats.hide')]
    await withServer({ commands, dispatch: () => { throw new ControlError('forbidden', 'the cat is hidden') } }, async path => {
      const { io, err } = mockIo()
      const code = await runCli(['--socket', path, 'cats.hide'], io, options)
      expect(code).toBe(13)
      expect(err.join('')).toContain('forbidden')
    })
  })

  it('opens a stream when the command streams: its answer, then every notification, until the reader goes away (exit 0)', async () => {
    const commands = [cmd('cats.watch', {}, true)]
    const dir = await mkdtemp(join(tmpdir(), 'cli-spec-XXXXXX'))
    const path = join(dir, 'core.sock')
    const server = await createControlServer({
      path,
      onHello: () => ({ identity: {}, result: {} }),
      dispatch: (method, _params, call) => {
        if (method === 'commands.schema') return { version: 1, commands }
        // The answer goes out first; two items follow it as notifications named after the method.
        setTimeout(() => { call.connection.notify('cats.watch', { n: 1 }); call.connection.notify('cats.watch', { n: 2 }) }, 20)
        return { watching: true }
      },
    })
    try {
      const { io, out } = mockIo()
      let leave: (() => void) | undefined
      let stoppedWatching = false
      const watchReader = (onGone: () => void) => { leave = onGone; return () => { stoppedWatching = true } }
      const running = runCli(['--socket', path, 'cats.watch'], { ...io, watchReader }, options)
      await vi.waitFor(() => expect(out.join('')).toContain('{"n":2}'))
      leave!()
      expect(await running).toBe(0)
      expect(stoppedWatching).toBe(true)
      const text = out.join('')
      expect(text).toContain('"watching": true')
      expect(text.indexOf('"watching": true')).toBeLessThan(text.indexOf('{"n":1}'))
      expect(text.indexOf('{"n":1}')).toBeLessThan(text.indexOf('{"n":2}'))
    } finally {
      await server.close()
    }
  })

  it('ends a stream the server closes with unavailable (exit 5) and the hint to run it again', async () => {
    const commands = [cmd('cats.watch', {}, true)]
    const dir = await mkdtemp(join(tmpdir(), 'cli-spec-XXXXXX'))
    const path = join(dir, 'core.sock')
    const server = await createControlServer({
      path,
      onHello: () => ({ identity: {}, result: {} }),
      dispatch: (method, _params, call) => {
        if (method === 'commands.schema') return { version: 1, commands }
        setTimeout(() => { call.connection.close() }, 20)
        return { watching: true }
      },
    })
    try {
      const { io, err } = mockIo()
      expect(await runCli(['--socket', path, 'cats.watch'], io, options)).toBe(5)
      expect(err.join('')).toContain('unavailable: the cats.watch stream closed')
    } finally {
      await server.close()
    }
  })

  it('returns 2 for a command the schema does not know', async () => {
    await withServer({ commands: [cmd('cats.show')], dispatch: () => ({}) }, async path => {
      const { io, err } = mockIo()
      const code = await runCli(['--socket', path, 'no.such'], io, options)
      expect(code).toBe(2)
      expect(err.join('')).toContain('no.such')
    })
  })
})
