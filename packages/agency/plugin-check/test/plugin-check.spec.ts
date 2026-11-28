import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPlugin, type CheckId, type Reason } from '../src/index.ts'

let work: string
beforeAll(async () => { work = await mkdtemp(join(tmpdir(), 'agency-plugin-check-')) })
afterAll(async () => { await rm(work, { recursive: true, force: true }) })

const manifest = (over: Record<string, unknown> = {}): string => JSON.stringify({
  name: '@fixture/plugin', version: '0.1.0', private: true, type: 'module', exports: { '.': './src/index.ts' }, ...over,
})

const FUNCTION_PLUGIN = `import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

export const name = 'fixture'
export const inject: string[] = []

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

export function apply(ctx: Context, config: Config): void {
  void ctx
  void config
}
`

/** Imports nothing at run time, so a fixture in a temp directory can be loaded from anywhere. */
const BARE_PLUGIN = `import type { Context } from '@deepseek-ai/cordis'
import type Schema from '@deepseek-ai/schemastery'

export const name = 'bare'
export const inject: string[] = []

export interface Config {}

export const Config: Schema<Config> = { '~standard': { validate: (value: unknown) => ({ value }) } } as unknown as Schema<Config>

export function apply(ctx: Context): void {
  void ctx
}
`

const SERVICE_PLUGIN = `import { type Context, Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fixtureStore: FixtureStore
  }
}

interface Config {}

const config: Schema<Config> = Schema.object({})

export default class FixtureStore extends Service {
  static Config = config
  static inject = { required: [] as string[] }

  constructor(ctx: Context, config: Config) {
    super(ctx, 'fixtureStore')
    void config
  }
}
`

type Files = Record<string, string>

async function make(name: string, files: Files): Promise<string> {
  const dir = join(work, name)
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  return dir
}

const withEntry = (entry: string, extra: Files = {}): Files => ({ 'package.json': manifest(), 'src/index.ts': entry, ...extra })

/** One fixture for each reason: the check that fails and nothing else about the package is wrong. */
const NEGATIVE: Record<string, { check: CheckId; reason: Reason; files: Files; known?: string[] }> = {
  'manifest-missing': { check: 'manifest', reason: 'manifest-missing', files: { 'src/index.ts': FUNCTION_PLUGIN } },
  'manifest-unparsable': { check: 'manifest', reason: 'manifest-unparsable', files: { 'package.json': '{ not json', 'src/index.ts': FUNCTION_PLUGIN } },
  'package-name-invalid': { check: 'manifest', reason: 'package-name-invalid', files: withEntry(FUNCTION_PLUGIN, { 'package.json': manifest({ name: 'Not A Name' }) }) },
  'package-not-module': { check: 'manifest', reason: 'package-not-module', files: withEntry(FUNCTION_PLUGIN, { 'package.json': manifest({ type: undefined }) }) },
  'no-entry-declared': { check: 'entry', reason: 'no-entry-declared', files: withEntry(FUNCTION_PLUGIN, { 'package.json': manifest({ exports: undefined }) }) },
  'entry-missing': { check: 'entry', reason: 'entry-missing', files: { 'package.json': manifest() } },
  'no-plugin-shape': { check: 'entry', reason: 'no-plugin-shape', files: withEntry('export const answer = 42\n') },
  'name-missing': { check: 'name', reason: 'name-missing', files: withEntry(FUNCTION_PLUGIN.replace("export const name = 'fixture'\n", '')) },
  'name-not-literal': { check: 'name', reason: 'name-not-literal', files: withEntry(FUNCTION_PLUGIN.replace("'fixture'", "String('fix')")) },
  'service-key-missing': { check: 'name', reason: 'service-key-missing', files: withEntry(SERVICE_PLUGIN.replace("super(ctx, 'fixtureStore')", 'super(ctx)')) },
  'service-key-undeclared': { check: 'name', reason: 'service-key-undeclared', files: withEntry(SERVICE_PLUGIN.replace('fixtureStore: FixtureStore', 'other: FixtureStore')) },
  'config-missing': { check: 'config', reason: 'config-missing', files: withEntry(FUNCTION_PLUGIN.replace('export const Config: Schema<Config> = Schema.object({})\n', '')) },
  'config-untyped': { check: 'config', reason: 'config-untyped', files: withEntry(FUNCTION_PLUGIN.replace('Schema<Config> = Schema.object({})', '= {}')) },
  'inject-undeclared': { check: 'injections', reason: 'inject-undeclared', files: withEntry(FUNCTION_PLUGIN.replace('export const inject: string[] = []\n', '')) },
  'inject-unreadable': { check: 'injections', reason: 'inject-unreadable', files: withEntry(FUNCTION_PLUGIN.replace('= []', "= ['a', 'b'].map(s => s)")) },
  'inject-duplicate': { check: 'injections', reason: 'inject-duplicate', files: withEntry(FUNCTION_PLUGIN.replace('string[] = []', "string[] = ['commands', 'commands']")) },
  'inject-self': { check: 'injections', reason: 'inject-self', files: withEntry(SERVICE_PLUGIN.replace('required: [] as string[]', "required: ['fixtureStore']")) },
  'inject-missing-service': {
    check: 'injections', reason: 'inject-missing-service', known: ['commands'],
    files: withEntry(FUNCTION_PLUGIN.replace('void ctx\n', "ctx.commands.register({ name: 'x' })\n")),
  },
  'duplicate-command': {
    check: 'injections', reason: 'duplicate-command',
    files: withEntry(FUNCTION_PLUGIN.replace('void ctx\n', "ctx.commands.register({ name: 'x' })\n  ctx.commands.register({ name: 'x' })\n")),
  },
  'unowned-resource': { check: 'disposal', reason: 'unowned-resource', files: withEntry(FUNCTION_PLUGIN.replace('void ctx\n', 'setInterval(() => {}, 1000)\n')) },
  'forbidden-import': { check: 'boundary', reason: 'forbidden-import', files: withEntry(`import { spawn } from 'node-pty'\n${FUNCTION_PLUGIN}\nexport const run = spawn\n`) },
  'forbidden-import-in-helper': {
    check: 'boundary', reason: 'forbidden-import',
    files: withEntry(FUNCTION_PLUGIN, { 'src/helper.ts': "export const load = () => import('@agentclientprotocol/sdk')\n" }),
  },
  'forbidden-service': { check: 'boundary', reason: 'forbidden-service', files: withEntry(FUNCTION_PLUGIN.replace('void ctx\n', 'void ctx.sessions\n')) },
  'forbidden-service-injected': { check: 'boundary', reason: 'forbidden-service', files: withEntry(FUNCTION_PLUGIN.replace('string[] = []', "string[] = ['llm']")) },
}

describe('a well-formed plugin', () => {
  it('passes a function plugin on every static check and says activation did not run', async () => {
    const report = await checkPlugin(await make('good-function', withEntry(FUNCTION_PLUGIN)))
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
    expect(report.shape).toBe('function')
    expect(report.checks.find(c => c.id === 'activation')).toMatchObject({ status: 'not-run' })
    expect(report.status).toBe('partial')
  })

  it('passes a service plugin', async () => {
    const report = await checkPlugin(await make('good-service', withEntry(SERVICE_PLUGIN)))
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
    expect(report.shape).toBe('service')
  })

  it('accepts a resource whose release is owned by ctx.effect', async () => {
    const owned = FUNCTION_PLUGIN.replace('void ctx\n', 'ctx.effect(() => { const t = setInterval(() => {}, 1000); return () => clearInterval(t) })\n')
    const report = await checkPlugin(await make('owned', withEntry(owned)))
    expect(report.checks.find(c => c.id === 'disposal')?.status).toBe('pass')
  })

  it('records the path and digest of every file it read', async () => {
    const report = await checkPlugin(await make('evidence', withEntry(FUNCTION_PLUGIN)))
    expect(report.evidence.files.map(f => f.path)).toEqual(['package.json', 'src/index.ts'])
    expect(report.evidence.files.every(f => /^[0-9a-f]{64}$/u.test(f.sha256))).toBe(true)
  })

  it('loads and disposes a function plugin when asked to activate', async () => {
    const report = await checkPlugin(await make('activate-ok', withEntry(BARE_PLUGIN)), { activate: true })
    expect(report.checks.find(c => c.id === 'activation')?.status).toBe('pass')
    expect(report.status).toBe('pass')
  })
})

describe('a malformed plugin fails for one named reason', () => {
  for (const [label, fixture] of Object.entries(NEGATIVE)) {
    it(label, async () => {
      const report = await checkPlugin(await make(label, fixture.files), fixture.known === undefined ? {} : { knownServices: new Set(fixture.known) })
      const failing = report.checks.filter(c => c.status === 'fail')
      expect(failing.map(c => c.id)).toEqual([fixture.check])
      expect([...new Set(failing[0]?.findings.map(f => f.reason))]).toEqual([fixture.reason])
      expect(report.status).toBe('fail')
    })
  }

  it('does not run the checks that need what is missing', async () => {
    const report = await checkPlugin(await make('no-entry', { 'package.json': manifest() }))
    expect(report.checks.filter(c => c.status === 'not-run').map(c => c.id)).toEqual(['name', 'config', 'injections', 'disposal', 'boundary', 'activation'])
  })

  it('reports an activation that throws', async () => {
    const throwing = BARE_PLUGIN.replace('void ctx\n', "throw new Error('boom')\n")
    const report = await checkPlugin(await make('activate-throws', withEntry(throwing)), { activate: true })
    expect(report.checks.find(c => c.id === 'activation')?.findings[0]).toMatchObject({ reason: 'activation-threw', message: 'boom' })
  })

  it('does not activate a plugin that needs injections, and says so', async () => {
    const report = await checkPlugin(await make('activate-needs', withEntry(FUNCTION_PLUGIN.replace('string[] = []', "string[] = ['commands']"))), { activate: true })
    expect(report.checks.find(c => c.id === 'activation')).toMatchObject({ status: 'not-run', note: expect.stringContaining('commands') })
  })
})
