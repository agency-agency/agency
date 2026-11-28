import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { CommandError, type CommandCall, type Caller } from '@agency/commands'
import Agencies from '../src/service.ts'
import * as agenciesCommands from '../src/commands.ts'

function createTempDir(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'agencies-svc-test-')))
}

function makeAgency(root: string): string {
  const dir = join(root, '.agency')
  mkdirSync(dir, { recursive: true })
  return dir
}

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

describe('Agencies service', () => {
  let testHome: string

  afterEach(() => {
    if (testHome) rmSync(testHome, { recursive: true, force: true })
  })

  it('list returns discovered agencies', async () => {
    testHome = createTempDir()
    makeAgency(testHome)
    makeAgency(join(testHome, 'project-a'))

    const ctx = new Context()
    const fiber = ctx.plugin(Agencies, { home: testHome })
    await fiber

    const agencies = await ctx.agencies.list()
    const ids = agencies.map((a) => a.id)
    expect(ids).toContain('master')
    expect(ids).toContain('project-a')
    await fiber.dispose()
  })

  it('get returns a matching agency by id', async () => {
    testHome = createTempDir()
    makeAgency(testHome)
    makeAgency(join(testHome, 'work'))

    const ctx = new Context()
    const fiber = ctx.plugin(Agencies, { home: testHome })
    await fiber

    const agency = await ctx.agencies.get('work')
    expect(agency).toBeDefined()
    expect(agency!.id).toBe('work')
    expect(agency!.root).toBe(join(testHome, 'work'))

    const missing = await ctx.agencies.get('nonexistent')
    expect(missing).toBeUndefined()
    await fiber.dispose()
  })

  it('of returns the agency containing a target path', async () => {
    testHome = createTempDir()
    makeAgency(testHome)
    const projectRoot = join(testHome, 'projects', 'widget')
    makeAgency(projectRoot)

    const ctx = new Context()
    const fiber = ctx.plugin(Agencies, { home: testHome })
    await fiber

    const agency = await ctx.agencies.of(join(projectRoot, 'src', 'index.ts'))
    expect(agency).toBeDefined()
    expect(agency!.id).toBe('projects/widget')

    const outside = await ctx.agencies.of('/tmp/elsewhere')
    expect(outside).toBeUndefined()
    await fiber.dispose()
  })

  it('of finds the agency of a path spelled through a symlinked home, even a path not yet created', async () => {
    testHome = createTempDir()
    const realHome = join(testHome, 'real')
    makeAgency(realHome)
    makeAgency(join(realHome, 'projects', 'widget'))
    const linkedHome = join(testHome, 'linked')
    symlinkSync(realHome, linkedHome)

    const ctx = new Context()
    const fiber = ctx.plugin(Agencies, { home: linkedHome })
    await fiber

    // Discovery walks the real home, so the roots it returns are real paths.
    expect((await ctx.agencies.list()).map(a => a.root)).toContain(join(realHome, 'projects', 'widget'))
    // A caller naturally spells paths the way the home was configured.
    expect((await ctx.agencies.of(join(linkedHome, 'projects', 'widget', 'src', 'new.ts')))?.id).toBe('projects/widget')
    expect((await ctx.agencies.of(linkedHome))?.id).toBe('master')
    await fiber.dispose()
  })

  it('of answers for where a path physically is: a symlink into another agency leads there', async () => {
    testHome = createTempDir()
    makeAgency(testHome)
    const notes = join(testHome, 'notes')
    makeAgency(notes)
    mkdirSync(join(notes, 'journal'), { recursive: true })
    symlinkSync(join(notes, 'journal'), join(testHome, 'today'))

    const ctx = new Context()
    const fiber = ctx.plugin(Agencies, { home: testHome })
    await fiber

    expect((await ctx.agencies.of(join(testHome, 'today', 'draft.md')))?.id).toBe('notes')
    await fiber.dispose()
  })

  it('discover returns the full result with problems and unreadable', async () => {
    testHome = createTempDir()
    makeAgency(testHome)

    const ctx = new Context()
    const fiber = ctx.plugin(Agencies, { home: testHome })
    await fiber

    const result = await ctx.agencies.discover()
    expect(result).toHaveProperty('agencies')
    expect(result).toHaveProperty('problems')
    expect(result).toHaveProperty('unreadable')
    expect(result.agencies.length).toBeGreaterThanOrEqual(1)
    await fiber.dispose()
  })

  it('walks fresh each call (no cache)', async () => {
    testHome = createTempDir()
    makeAgency(testHome)

    const ctx = new Context()
    const fiber = ctx.plugin(Agencies, { home: testHome })
    await fiber

    const before = await ctx.agencies.list()
    expect(before.map((a) => a.id)).toEqual(['master'])

    makeAgency(join(testHome, 'new-project'))
    const after = await ctx.agencies.list()
    expect(after.map((a) => a.id)).toContain('new-project')
    await fiber.dispose()
  })
})

describe('agencies-commands plugin', () => {
  let testHome: string

  afterEach(() => {
    if (testHome) rmSync(testHome, { recursive: true, force: true })
  })

  it('agencies.ls returns a table of agencies', async () => {
    testHome = createTempDir()
    makeAgency(testHome)
    makeAgency(join(testHome, 'alpha'))

    const ctx = new Context()
    await ctx.plugin(Commands)
    await ctx.plugin(Agencies, { home: testHome })
    const fiber = ctx.plugin(agenciesCommands)
    await fiber

    const result = (await ctx.commands.dispatch('agencies.ls', {}, makeCall())) as {
      columns: string[]
      rows: unknown[][]
    }
    expect(result.columns).toEqual(['id', 'root'])
    const ids = result.rows.map((r) => r[0])
    expect(ids).toContain('master')
    expect(ids).toContain('alpha')
    await fiber.dispose()
  })

  it('agencies.show returns agency details with folders', async () => {
    testHome = createTempDir()
    const agencyDir = makeAgency(testHome)
    mkdirSync(join(agencyDir, 'journals'))
    mkdirSync(join(agencyDir, 'config'))
    writeFileSync(join(agencyDir, 'state.json'), '{}')

    const ctx = new Context()
    await ctx.plugin(Commands)
    await ctx.plugin(Agencies, { home: testHome })
    const fiber = ctx.plugin(agenciesCommands)
    await fiber

    const result = (await ctx.commands.dispatch('agencies.show', { id: 'master' }, makeCall())) as {
      id: string
      root: string
      dir: string
      folders: string[]
    }
    expect(result.id).toBe('master')
    expect(result.root).toBe(testHome)
    expect(result.dir).toBe(agencyDir)
    expect(result.folders).toEqual(['config', 'journals'])
  })

  it('agencies.show says not_found for an agency whose directory has gone, and unavailable for one it cannot read', async () => {
    testHome = createTempDir()
    const gone = join(testHome, 'gone')
    const locked = join(testHome, 'locked')
    mkdirSync(locked)
    const agencies = { list: async () => [], get: async (id: string) => ({ id, root: testHome, dir: id === 'gone' ? gone : locked }) }
    const ctx = new Context()
    await ctx.plugin(Commands)
    ctx.provide('agencies', agencies as never)
    const fiber = ctx.plugin(agenciesCommands)
    await fiber
    const failure = async (id: string) => ctx.commands.dispatch('agencies.show', { id }, makeCall()).catch((error: unknown) => error as CommandError)
    expect(await failure('gone')).toMatchObject({ kind: 'not_found', message: expect.stringContaining('gone') })
    chmodSync(locked, 0o000)
    try {
      // A process that may read anyway (root) cannot show the failure.
      if (process.getuid?.() !== 0) expect(await failure('locked')).toMatchObject({ kind: 'unavailable' })
    } finally { chmodSync(locked, 0o700) }
    await fiber.dispose()
  })

  it('agencies.show throws CommandError not_found for unknown id', async () => {
    testHome = createTempDir()
    makeAgency(testHome)

    const ctx = new Context()
    await ctx.plugin(Commands)
    await ctx.plugin(Agencies, { home: testHome })
    const fiber = ctx.plugin(agenciesCommands)
    await fiber

    try {
      await ctx.commands.dispatch('agencies.show', { id: 'no-such' }, makeCall())
      expect.unreachable('should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(CommandError)
      expect((error as CommandError).kind).toBe('not_found')
    }
    await fiber.dispose()
  })

  it('refuses a worker on both rows: it has no business listing the agencies of the person\'s home, and the person may', async () => {
    testHome = createTempDir()
    makeAgency(testHome)

    const ctx = new Context()
    await ctx.plugin(Commands)
    await ctx.plugin(Agencies, { home: testHome })
    const fiber = ctx.plugin(agenciesCommands)
    await fiber

    for (const [name, params] of [['agencies.ls', {}], ['agencies.show', { id: 'master' }]] as const) {
      const refused = await ctx.commands.dispatch(name, params, makeCall('worker')).then(() => undefined, (error: unknown) => error)
      expect(refused, name).toBeInstanceOf(CommandError)
      expect((refused as CommandError).kind).toBe('forbidden')
      await expect(ctx.commands.dispatch(name, params, makeCall('person'))).resolves.toBeDefined()
    }
    await fiber.dispose()
  })

  it('commands are disposed when agencies-commands fiber disposes', async () => {
    testHome = createTempDir()
    makeAgency(testHome)

    const ctx = new Context()
    await ctx.plugin(Commands)
    await ctx.plugin(Agencies, { home: testHome })
    const fiber = ctx.plugin(agenciesCommands)
    await fiber

    expect(ctx.commands.has('agencies.ls')).toBe(true)
    expect(ctx.commands.has('agencies.show')).toBe(true)

    await fiber.dispose()

    expect(ctx.commands.has('agencies.ls')).toBe(false)
    expect(ctx.commands.has('agencies.show')).toBe(false)
  })
})
