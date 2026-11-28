import { describe, expect, it, beforeEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '../src/registry.ts'
import { AgencyError } from '@agency/error'
import { CommandError, COMMAND_NAME, type CommandCall, type Caller, type CommandSpec, type ParamSpec } from '../src/types.ts'

function makeCaller(role = 'person'): Caller {
  return { role }
}

function makeCall(role = 'person'): CommandCall {
  return {
    caller: makeCaller(role),
    signal: AbortSignal.timeout(5000),
    notify: () => false,
  }
}

function makeSpec(overrides: Partial<CommandSpec> & { name: string }): CommandSpec {
  return {
    summary: `Test command ${overrides.name}`,
    handler: () => 'ok',
    ...overrides,
  }
}

describe('Commands', () => {
  let ctx: Context
  let commands: Commands

  beforeEach(() => {
    ctx = new Context()
    commands = new Commands(ctx)
  })

  it('registers and dispatches a simple command', async () => {
    commands.register(makeSpec({ name: 'greet', handler: () => 'hello' }))
    const result = await commands.dispatch('greet', {}, makeCall())
    expect(result).toBe('hello')
  })

  it('rejects duplicate command names', () => {
    commands.register(makeSpec({ name: 'dup' }))
    expect(() => commands.register(makeSpec({ name: 'dup' }))).toThrow(CommandError)
    try {
      commands.register(makeSpec({ name: 'dup' }))
    } catch (e) {
      expect((e as CommandError).kind).toBe('conflict')
    }
  })

  it('disposer is idempotent and stale disposer is safe', () => {
    const dispose = commands.register(makeSpec({ name: 'tmp' }))
    expect(commands.has('tmp')).toBe(true)
    dispose()
    expect(commands.has('tmp')).toBe(false)
    // Second call does nothing
    dispose()
    expect(commands.has('tmp')).toBe(false)

    // Re-register, then call stale disposer — must not remove new registration
    commands.register(makeSpec({ name: 'tmp' }))
    dispose()
    expect(commands.has('tmp')).toBe(true)
  })

  it('refuses a call when caller role is not in roles', async () => {
    commands.register(makeSpec({ name: 'admin-only', roles: ['admin'] }))
    await expect(commands.dispatch('admin-only', {}, makeCall('person')))
      .rejects.toThrow(CommandError)
    try {
      await commands.dispatch('admin-only', {}, makeCall('person'))
    } catch (e) {
      expect((e as CommandError).kind).toBe('forbidden')
    }
  })

  it('allows any role when roles includes *', async () => {
    commands.register(makeSpec({ name: 'open', roles: ['*'], handler: () => 'pass' }))
    const result = await commands.dispatch('open', {}, makeCall('anything'))
    expect(result).toBe('pass')
  })

  it('throws not_found for unknown command', async () => {
    await expect(commands.dispatch('no.such', {}, makeCall()))
      .rejects.toThrow(CommandError)
    try {
      await commands.dispatch('no.such', {}, makeCall())
    } catch (e) {
      expect((e as CommandError).kind).toBe('not_found')
    }
  })

  it('rejects missing required param', async () => {
    commands.register(makeSpec({
      name: 'req',
      params: { id: { type: 'string', description: 'The ID', required: true } },
    }))
    await expect(commands.dispatch('req', {}, makeCall()))
      .rejects.toThrow(CommandError)
    try {
      await commands.dispatch('req', {}, makeCall())
    } catch (e) {
      expect((e as CommandError).kind).toBe('invalid_params')
    }
  })

  it('rejects wrong string param type', async () => {
    commands.register(makeSpec({
      name: 'str',
      params: { val: { type: 'string', description: 'A string' } },
    }))
    await expect(commands.dispatch('str', { val: 42 }, makeCall()))
      .rejects.toThrow(CommandError)
  })

  it('rejects wrong number param type (NaN)', async () => {
    commands.register(makeSpec({
      name: 'num',
      params: { val: { type: 'number', description: 'A number' } },
    }))
    await expect(commands.dispatch('num', { val: NaN }, makeCall()))
      .rejects.toThrow(CommandError)
    await expect(commands.dispatch('num', { val: Infinity }, makeCall()))
      .rejects.toThrow(CommandError)
  })

  it('rejects wrong boolean param type', async () => {
    commands.register(makeSpec({
      name: 'bool',
      params: { val: { type: 'boolean', description: 'A boolean' } },
    }))
    await expect(commands.dispatch('bool', { val: 'true' }, makeCall()))
      .rejects.toThrow(CommandError)
  })

  it('accepts json param type (any non-undefined)', async () => {
    commands.register(makeSpec({
      name: 'js',
      params: { val: { type: 'json', description: 'JSON value' } },
      handler: (p) => p.val,
    }))
    expect(await commands.dispatch('js', { val: { nested: true } }, makeCall())).toEqual({ nested: true })
    expect(await commands.dispatch('js', { val: 42 }, makeCall())).toBe(42)
    expect(await commands.dispatch('js', { val: null }, makeCall())).toBeNull()
  })

  it('validates many param as array', async () => {
    commands.register(makeSpec({
      name: 'multi',
      params: { ids: { type: 'string', description: 'IDs', many: true } },
      handler: (p) => p.ids,
    }))
    // Valid
    expect(await commands.dispatch('multi', { ids: ['a', 'b'] }, makeCall())).toEqual(['a', 'b'])
    // Not an array
    await expect(commands.dispatch('multi', { ids: 'one' }, makeCall()))
      .rejects.toThrow(CommandError)
    // Array with wrong element type
    await expect(commands.dispatch('multi', { ids: ['a', 42] }, makeCall()))
      .rejects.toThrow(CommandError)
  })

  it('rejects unknown param key', async () => {
    commands.register(makeSpec({
      name: 'known',
      params: { a: { type: 'string', description: 'A' } },
    }))
    await expect(commands.dispatch('known', { a: 'ok', b: 'extra' }, makeCall()))
      .rejects.toThrow(CommandError)
    try {
      await commands.dispatch('known', { a: 'ok', b: 'extra' }, makeCall())
    } catch (e) {
      expect((e as CommandError).kind).toBe('invalid_params')
    }
  })

  it('error mapper is applied in registration order', async () => {
    commands.register(makeSpec({
      name: 'fail',
      handler: () => { throw new Error('oops') },
    }))
    const dispose1 = commands.mapError((err) => {
      if (err instanceof Error && err.message === 'oops') {
        return new CommandError('unavailable', 'mapped first')
      }
      return undefined
    })
    // Second mapper should not be reached
    commands.mapError(() => new CommandError('internal', 'mapped second'))

    try {
      await commands.dispatch('fail', {}, makeCall())
    } catch (e) {
      expect(e).toBeInstanceOf(CommandError)
      expect((e as CommandError).kind).toBe('unavailable')
      expect((e as CommandError).message).toBe('mapped first')
    }

    // Dispose first mapper, now second should take effect
    dispose1()
    try {
      await commands.dispatch('fail', {}, makeCall())
    } catch (e) {
      expect((e as CommandError).kind).toBe('internal')
    }
  })

  it('unclaimed error passes through unchanged', async () => {
    const original = new TypeError('raw')
    commands.register(makeSpec({
      name: 'raw-err',
      handler: () => { throw original },
    }))
    commands.mapError(() => undefined)
    await expect(commands.dispatch('raw-err', {}, makeCall()))
      .rejects.toBe(original)
  })

  it('descriptor is deep-frozen and has no handler key', () => {
    commands.register(makeSpec({ name: 'frozen' }))
    const list = commands.list()
    const desc = list.find(d => d.name === 'frozen')!
    expect(desc).toBeDefined()
    expect(Object.isFrozen(desc)).toBe(true)
    expect(Object.isFrozen(desc.params)).toBe(true)
    expect(Object.isFrozen(desc.roles)).toBe(true)
    expect('handler' in desc).toBe(false)
  })

  it('list is sorted by name', () => {
    commands.register(makeSpec({ name: 'z.last' }))
    commands.register(makeSpec({ name: 'a.first' }))
    const names = commands.list().map(d => d.name)
    const sorted = [...names].sort()
    expect(names).toEqual(sorted)
  })

  it('list filters by caller role', () => {
    commands.register(makeSpec({ name: 'admin.cmd', roles: ['admin'] }))
    commands.register(makeSpec({ name: 'person.cmd', roles: ['person'] }))
    const personList = commands.list(makeCaller('person'))
    expect(personList.some(d => d.name === 'person.cmd')).toBe(true)
    expect(personList.some(d => d.name === 'admin.cmd')).toBe(false)
    // Built-ins with roles: ['*'] are visible to all
    expect(personList.some(d => d.name === 'commands.ls')).toBe(true)
  })

  it('built-in commands.ls returns a table filtered by caller role', async () => {
    commands.register(makeSpec({ name: 'secret', roles: ['admin'] }))
    const result = await commands.dispatch('commands.ls', {}, makeCall('person')) as { columns: string[]; rows: unknown[][] }
    expect(result.columns).toEqual(['name', 'summary', 'roles'])
    // 'secret' should not be visible
    const names = result.rows.map(r => r[0])
    expect(names).not.toContain('secret')
    // built-ins should be visible
    expect(names).toContain('commands.ls')
    expect(names).toContain('commands.schema')
  })

  it('built-in commands.schema returns versioned command list', async () => {
    const result = await commands.dispatch('commands.schema', {}, makeCall()) as { version: number; commands: unknown[] }
    expect(result.version).toBe(1)
    expect(Array.isArray(result.commands)).toBe(true)
    expect(result.commands.length).toBeGreaterThan(0)
  })

  it('COMMAND_NAME regex validates dotted lowercase names', () => {
    expect(COMMAND_NAME.test('agencies.ls')).toBe(true)
    expect(COMMAND_NAME.test('a')).toBe(true)
    expect(COMMAND_NAME.test('a-b')).toBe(true)
    expect(COMMAND_NAME.test('a_b.c-d')).toBe(true)
    expect(COMMAND_NAME.test('1abc')).toBe(false)
    expect(COMMAND_NAME.test('.abc')).toBe(false)
    expect(COMMAND_NAME.test('ABC')).toBe(false)
    expect(COMMAND_NAME.test('')).toBe(false)
    expect(COMMAND_NAME.test('a.')).toBe(false)
    expect(COMMAND_NAME.test('a..b')).toBe(false)
  })

  it('defaults roles to person when not specified', () => {
    commands.register(makeSpec({ name: 'default.roles' }))
    const desc = commands.list().find(d => d.name === 'default.roles')!
    expect(desc.roles).toEqual(['person'])
  })

  it('rejects invalid command name on register', () => {
    expect(() => commands.register(makeSpec({ name: 'BAD' }))).toThrow(CommandError)
    expect(() => commands.register(makeSpec({ name: '' }))).toThrow(CommandError)
  })

  it('treats undefined params as empty object', async () => {
    commands.register(makeSpec({ name: 'nop', handler: (p) => Object.keys(p).length }))
    const result = await commands.dispatch('nop', undefined, makeCall())
    expect(result).toBe(0)
  })

  it('CommandError rethrown from handler passes through without mapping', async () => {
    const original = new CommandError('unavailable', 'service down')
    commands.register(makeSpec({
      name: 'cmd-err',
      handler: () => { throw original },
    }))
    commands.mapError(() => new CommandError('internal', 'should not reach'))
    await expect(commands.dispatch('cmd-err', {}, makeCall()))
      .rejects.toBe(original)
  })

  it('rejects non-JSON-compatible json params (NaN) and accepts null', async () => {
    commands.register(makeSpec({
      name: 'json.val',
      params: { val: { type: 'json', description: 'A JSON value' } },
      handler: (p) => p.val,
    }))
    for (const val of [NaN, Infinity, { a: NaN }, [1, () => 1], new Map(), new Date(0), 1n]) {
      await expect(commands.dispatch('json.val', { val }, makeCall()))
        .rejects.toMatchObject({ kind: 'invalid_params' })
    }
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    await expect(commands.dispatch('json.val', { val: cyclic }, makeCall()))
      .rejects.toMatchObject({ kind: 'invalid_params' })
    expect(await commands.dispatch('json.val', { val: null }, makeCall())).toBeNull()
    const nested = { a: [1, 'x', null, { b: true }], c: Object.create(null) as Record<string, unknown> }
    expect(await commands.dispatch('json.val', { val: nested }, makeCall())).toBe(nested)
  })

  it('refuses null params', async () => {
    commands.register(makeSpec({ name: 'nop.null' }))
    await expect(commands.dispatch('nop.null', null as unknown as Record<string, unknown>, makeCall()))
      .rejects.toMatchObject({ kind: 'invalid_params' })
    expect(await commands.dispatch('nop.null', undefined, makeCall())).toBe('ok')
  })

  it('requires params to be a plain object', async () => {
    commands.register(makeSpec({ name: 'plain' }))
    for (const bad of [new Date(), new Map(), ['not', 'a plain object']]) {
      await expect(commands.dispatch('plain', bad as unknown as Record<string, unknown>, makeCall()))
        .rejects.toMatchObject({ kind: 'invalid_params' })
    }
  })

  it('rejects a null or non-object param spec entry on register', () => {
    expect(() => commands.register(makeSpec({
      name: 'bad.entry.null',
      params: { a: null } as unknown as Record<string, ParamSpec>,
    }))).toThrow(CommandError)
    expect(() => commands.register(makeSpec({
      name: 'bad.entry.str',
      params: { b: 'not an object' } as unknown as Record<string, ParamSpec>,
    }))).toThrow(expect.objectContaining({ kind: 'invalid_params' }))
  })

  it('commands.schema lists an admin command only to admin callers', async () => {
    commands.register(makeSpec({ name: 'admin.tool', roles: ['admin'], summary: 'An admin tool' }))
    const person = await commands.dispatch('commands.schema', {}, makeCall('person'))
    const personSchema = person as { version: number; commands: { name: string }[] }
    expect(personSchema.commands.map(c => c.name)).not.toContain('admin.tool')
    const admin = await commands.dispatch('commands.schema', {}, makeCall('admin'))
    const adminSchema = admin as { version: number; commands: { name: string }[] }
    expect(adminSchema.commands.map(c => c.name)).toContain('admin.tool')
  })
})

describe("a plugin's commands", () => {
  it('leave the table with the plugin that registered them, and its error mappers go too', async () => {
    const ctx = new Context()
    new Commands(ctx)
    const plugin = {
      name: 'tenant',
      inject: ['commands'],
      apply(inner: Context) {
        inner.commands.register(makeSpec({ name: 'tenant.row' }))
        inner.commands.mapError(() => new CommandError('internal', 'mapped'))
      },
    }
    const fiber = ctx.plugin(plugin)
    await fiber
    expect(ctx.commands.has('tenant.row')).toBe(true)
    await fiber.dispose()
    expect(ctx.commands.has('tenant.row')).toBe(false)
    ctx.commands.register(makeSpec({ name: 'boom', handler: () => { throw new Error('plain') } }))
    await expect(ctx.commands.dispatch('boom', {}, makeCall())).rejects.toThrow('plain')
  })

  it('may be disposed early, and twice, without disturbing a row registered after it', () => {
    const ctx = new Context()
    const commands = new Commands(ctx)
    const first = commands.register(makeSpec({ name: 'twice' }))
    first()
    const second = commands.register(makeSpec({ name: 'twice' }))
    first()
    expect(commands.has('twice')).toBe(true)
    second()
    expect(commands.has('twice')).toBe(false)
  })
})

describe('a nullable parameter', () => {
  it('takes null where it says so, still refuses null elsewhere, and still type-checks a value', async () => {
    const commands = new Commands(new Context())
    commands.register(makeSpec({
      name: 'maybe',
      params: { count: { type: 'number', description: 'A count.', nullable: true }, other: { type: 'number', description: 'Not nullable.' } },
      handler: (params) => params,
    }))
    expect(await commands.dispatch('maybe', { count: null }, makeCall())).toEqual({ count: null })
    await expect(commands.dispatch('maybe', { other: null }, makeCall())).rejects.toThrow(/parameter "other" must be of type number/)
    await expect(commands.dispatch('maybe', { count: 'x' }, makeCall())).rejects.toThrow(/parameter "count" must be of type number/)
  })
})

describe('CommandError', () => {
  it('carries its data and the uncertain flag, which default to none and false', () => {
    const plain = new CommandError('conflict', 'taken')
    expect(plain.data).toBeUndefined()
    expect(plain.uncertain).toBe(false)
    const full = new CommandError('unavailable', 'no answer', { hint: 'look first', data: { hc: 'uncertain' }, uncertain: true })
    expect(full).toMatchObject({ kind: 'unavailable', hint: 'look first', data: { hc: 'uncertain' }, uncertain: true })
  })
})

describe('CommandError', () => {
  it('is an AgencyError whose code is its kind, and keeps its cause and its wire code', () => {
    const cause = new Error('root')
    const error = new CommandError('unavailable', 'later', { rpcCode: -32001, cause })
    expect(error).toBeInstanceOf(AgencyError)
    expect(error).toMatchObject({ name: 'CommandError', code: 'unavailable', kind: 'unavailable', rpcCode: -32001, uncertain: false })
    expect(error.cause).toBe(cause)
  })
})
