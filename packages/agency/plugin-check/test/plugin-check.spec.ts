import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPlugin, type CheckId, type CheckOptions, type PluginReport, type Reason, REASONS } from '../src/index.ts'

let work: string
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'agency-plugin-check-'))
  // Fixtures live outside the repository; this link lets them import the real Cordis and Schemastery when activated.
  await symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), join(work, 'node_modules'), 'dir')
})
afterAll(async () => { await rm(work, { recursive: true, force: true }) })

const manifest = (over: Record<string, unknown> = {}): string => JSON.stringify({
  name: '@fixture/plugin', version: '0.1.0', private: true, type: 'module', exports: { '.': './src/index.ts' }, ...over,
})

/** The scaffold's function plugin. */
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

/** The scaffold's service plugin. */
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

  constructor(ctx: Context, config: Config) {
    super(ctx, 'fixtureStore')
    void config
  }
}
`

/** `text` with `from` replaced; throws when `from` is not there, so a fixture cannot silently stay well-formed. */
function edit(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`fixture edit: ${JSON.stringify(from)} not found`)
  return text.replace(from, to)
}

type Files = Record<string, string>

let made = 0
async function make(files: Files): Promise<string> {
  const dir = join(work, `p${String(made++)}`)
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  return dir
}

const withEntry = (entry: string, extra: Files = {}): Files => ({ 'package.json': manifest(), 'src/index.ts': entry, ...extra })
const check = async (files: Files, options: CheckOptions = {}): Promise<PluginReport> => checkPlugin(await make(files), options)
const statusOf = (report: PluginReport, id: CheckId) => report.checks.find(c => c.id === id)

interface Negative {
  readonly check: CheckId
  readonly reason: Reason
  readonly files: Files
  readonly options?: CheckOptions
}

/** One package for each reason: the check that fails, and nothing else about the package is wrong. */
const NEGATIVE: Record<string, Negative> = {
  'manifest-missing': { check: 'manifest', reason: 'manifest-missing', files: { 'src/index.ts': FUNCTION_PLUGIN } },
  'manifest-unparsable': { check: 'manifest', reason: 'manifest-unparsable', files: { 'package.json': '{ not json', 'src/index.ts': FUNCTION_PLUGIN } },
  'package-name-invalid': { check: 'manifest', reason: 'package-name-invalid', files: withEntry(FUNCTION_PLUGIN, { 'package.json': manifest({ name: 'Not A Name' }) }) },
  'package-not-module': { check: 'manifest', reason: 'package-not-module', files: withEntry(FUNCTION_PLUGIN, { 'package.json': manifest({ type: undefined }) }) },
  'no-entry-declared': { check: 'entry', reason: 'no-entry-declared', files: withEntry(FUNCTION_PLUGIN, { 'package.json': manifest({ exports: undefined }) }) },
  'entry-missing': { check: 'entry', reason: 'entry-missing', files: { 'package.json': manifest() } },
  'entry-missing: outside the package': {
    check: 'entry', reason: 'entry-missing', files: withEntry(FUNCTION_PLUGIN, { 'package.json': manifest({ exports: { '.': '../outside/src/index.ts' } }) }),
  },
  'no-plugin-shape': { check: 'entry', reason: 'no-plugin-shape', files: withEntry('export const answer = 42\n') },
  // The loader takes the default export, so the module's own `inject` and `Config` would be ignored.
  'no-plugin-shape: a default function': {
    check: 'entry', reason: 'no-plugin-shape', files: withEntry(edit(FUNCTION_PLUGIN, 'export function apply', 'export default function apply')),
  },
  'name-missing': { check: 'name', reason: 'name-missing', files: withEntry(edit(FUNCTION_PLUGIN, "export const name = 'fixture'\n", '')) },
  'name-not-literal': { check: 'name', reason: 'name-not-literal', files: withEntry(edit(FUNCTION_PLUGIN, "'fixture'", "String('fix')")) },
  'service-key-missing': { check: 'name', reason: 'service-key-missing', files: withEntry(edit(SERVICE_PLUGIN, "super(ctx, 'fixtureStore')", 'super(ctx, undefined as never)')) },
  'service-key-undeclared': { check: 'name', reason: 'service-key-undeclared', files: withEntry(edit(SERVICE_PLUGIN, 'fixtureStore: FixtureStore', 'other: FixtureStore')) },
  'config-missing': { check: 'config', reason: 'config-missing', files: withEntry(edit(FUNCTION_PLUGIN, 'export const Config: Schema<Config> = Schema.object({})\n', '')) },
  'config-missing: a service whose constructor takes a config': { check: 'config', reason: 'config-missing', files: withEntry(edit(SERVICE_PLUGIN, '  static Config = config\n', '')) },
  'config-untyped': { check: 'config', reason: 'config-untyped', files: withEntry(edit(FUNCTION_PLUGIN, 'Schema<Config> = Schema.object({})', '= {}')) },
  'config-untyped: a global type': { check: 'config', reason: 'config-untyped', files: withEntry(edit(FUNCTION_PLUGIN, 'Schema<Config> = Schema.object({})', 'Record<string, never> = {}')) },
  'inject-undeclared': { check: 'wiring', reason: 'inject-undeclared', files: withEntry(edit(FUNCTION_PLUGIN, 'export const inject: string[] = []\n', '')) },
  'inject-unreadable': { check: 'wiring', reason: 'inject-unreadable', files: withEntry(edit(FUNCTION_PLUGIN, '= []', "= ['a', 'b'].map(s => s)")) },
  // Cordis 4.1 waits for services named `required` and `optional`, which nothing provides.
  'inject-legacy-form': { check: 'wiring', reason: 'inject-legacy-form', files: withEntry(edit(SERVICE_PLUGIN, '  static Config = config\n', '  static Config = config\n  static inject = { required: [] as string[] }\n')) },
  'inject-duplicate': { check: 'wiring', reason: 'inject-duplicate', files: withEntry(edit(FUNCTION_PLUGIN, 'string[] = []', "string[] = ['commands', 'commands']")) },
  'inject-self': { check: 'wiring', reason: 'inject-self', files: withEntry(edit(SERVICE_PLUGIN, '  static Config = config\n', "  static Config = config\n  static inject = ['fixtureStore']\n")) },
  'inject-missing-service': {
    check: 'wiring', reason: 'inject-missing-service', options: { knownServices: new Set(['commands']) },
    files: withEntry(edit(FUNCTION_PLUGIN, 'void ctx\n', "ctx.commands.register({ name: 'x' })\n")),
  },
  'inject-missing-service: a service reading this.ctx': {
    check: 'wiring', reason: 'inject-missing-service', options: { knownServices: new Set(['commands']) },
    files: withEntry(edit(SERVICE_PLUGIN, '    void config\n', '    void config\n  }\n\n  list(): unknown {\n    return this.ctx.commands\n')),
  },
  'duplicate-command': {
    check: 'wiring', reason: 'duplicate-command',
    files: withEntry(edit(FUNCTION_PLUGIN, 'void ctx\n', "ctx.commands.register({ name: 'x' })\n  ctx.commands.register({ name: 'x' })\n")),
  },
  'unowned-resource': { check: 'disposal', reason: 'unowned-resource', files: withEntry(edit(FUNCTION_PLUGIN, 'void ctx\n', 'setInterval(() => {}, 1000)\n')) },
  'dispose-listener': { check: 'disposal', reason: 'dispose-listener', files: withEntry(edit(FUNCTION_PLUGIN, 'void ctx\n', "ctx.on('dispose', () => {})\n")) },
  'forbidden-import': { check: 'boundary', reason: 'forbidden-import', files: withEntry(`import { spawn } from 'node-pty'\n${FUNCTION_PLUGIN}\nexport const run = spawn\n`) },
  'forbidden-import: in a helper': {
    check: 'boundary', reason: 'forbidden-import',
    files: withEntry(FUNCTION_PLUGIN, { 'src/helper.ts': "export const load = () => import('@agentclientprotocol/sdk')\n" }),
  },
  'forbidden-import: a DSH runtime family member': {
    check: 'boundary', reason: 'forbidden-import', files: withEntry(`import '@deepseek-ai/dsh-agent-loop'\n${FUNCTION_PLUGIN}`),
  },
  'forbidden-service': { check: 'boundary', reason: 'forbidden-service', files: withEntry(edit(FUNCTION_PLUGIN, 'void ctx\n', 'void ctx.sessions\n')) },
  'forbidden-service: injected': { check: 'boundary', reason: 'forbidden-service', files: withEntry(edit(FUNCTION_PLUGIN, 'string[] = []', "string[] = ['llm']")) },
  'activation-threw': {
    check: 'activation', reason: 'activation-threw', options: { activate: true },
    files: withEntry(edit(FUNCTION_PLUGIN, 'void ctx\n', "throw new Error('boom')\n")),
  },
  // The static reading sees `[]`; at run time the plugin waits for a service nothing provides.
  'activation-pending': {
    check: 'activation', reason: 'activation-pending', options: { activate: true },
    files: withEntry(edit(FUNCTION_PLUGIN, 'export const inject: string[] = []\n', "export const inject: string[] = []\ninject.push('elsewhere')\n")),
  },
  // A start that never ends is a verdict, not a hang; the handle keeps the process alive, as a pending socket would.
  'activation-pending: a start that never settles': {
    check: 'activation', reason: 'activation-pending', options: { activate: true, settleMs: 100 },
    files: withEntry(edit(edit(FUNCTION_PLUGIN, '): void {', '): Promise<void> {'), 'export function apply', 'export async function apply')
      .replace('void ctx\n', 'const keep = setInterval(() => {}, 1000)\n  ctx.effect(() => () => clearInterval(keep))\n  await new Promise<void>(() => {})\n')),
  },
  'dispose-pending': {
    check: 'activation', reason: 'dispose-pending', options: { activate: true, settleMs: 100 },
    files: withEntry(edit(FUNCTION_PLUGIN, 'void ctx\n', 'const keep = setInterval(() => {}, 1000)\n  ctx.effect(() => () => new Promise<void>(() => { clearInterval(keep) }))\n')),
  },
  'service-not-provided': {
    check: 'activation', reason: 'service-not-provided', options: { activate: true },
    files: withEntry(edit(SERVICE_PLUGIN, "super(ctx, 'fixtureStore')", "super(ctx.isolate('fixtureStore'), 'fixtureStore')")),
  },
  'service-not-released': {
    check: 'activation', reason: 'service-not-released', options: { activate: true },
    files: withEntry(edit(SERVICE_PLUGIN, "super(ctx, 'fixtureStore')", "super(ctx.root, 'fixtureStore')")),
  },
}

describe('a well-formed plugin', () => {
  it('passes a function plugin on every static check and says activation did not run', async () => {
    const report = await check(withEntry(FUNCTION_PLUGIN))
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
    expect(report.shape).toBe('function')
    expect(statusOf(report, 'activation')).toMatchObject({ status: 'not-run' })
    expect(report.status).toBe('partial')
  })

  it('passes a service plugin on every static check', async () => {
    const report = await check(withEntry(SERVICE_PLUGIN))
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
    expect(report.shape).toBe('service')
  })

  it('passes a service whose constructor takes no config and that declares none, as most DSH services are', async () => {
    const report = await check(withEntry(edit(edit(SERVICE_PLUGIN, '  static Config = config\n', ''), 'constructor(ctx: Context, config: Config) {', 'constructor(ctx: Context) {')))
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
    expect(statusOf(report, 'config')).toMatchObject({ status: 'pass', note: expect.stringContaining('takes no config') })
  })

  it('loads and disposes a function plugin when asked to activate', async () => {
    const report = await check(withEntry(FUNCTION_PLUGIN), { activate: true })
    expect(statusOf(report, 'activation')?.status).toBe('pass')
    expect(report.status).toBe('pass')
  })

  it('loads a service plugin as the loader does, sees its service, and sees it released on dispose', async () => {
    const report = await check(withEntry(SERVICE_PLUGIN), { activate: true })
    expect(statusOf(report, 'activation')).toMatchObject({ status: 'pass', findings: [] })
    expect(report.status).toBe('pass')
  })

  it('reads inject as Cordis 4.1 does: a map keyed by service name', async () => {
    const report = await check(withEntry(edit(FUNCTION_PLUGIN, 'export const inject: string[] = []', 'export const inject = { commands: {} }')), { activate: true })
    expect(statusOf(report, 'wiring')?.status).toBe('pass')
    expect(statusOf(report, 'activation')).toMatchObject({ status: 'not-run', note: expect.stringContaining('needs commands injected') })
  })

  it('follows inject through a constant, an import and a spread', async () => {
    const report = await check(withEntry(edit(FUNCTION_PLUGIN, "export const inject: string[] = []\n", "import { BASE } from './inject.ts'\nexport const inject = [...BASE, 'loader']\n"), {
      'src/inject.ts': "export const BASE = ['commands'] as const\n",
    }), { activate: true })
    expect(statusOf(report, 'wiring')?.status).toBe('pass')
    expect(statusOf(report, 'activation')?.note).toContain('needs commands, loader injected')
  })

  it('follows a default export re-exported from another module', async () => {
    const report = await check(withEntry("export { default } from './registry.ts'\nexport const VERSION = 1\n", { 'src/registry.ts': SERVICE_PLUGIN }), { activate: true })
    expect(report.shape).toBe('service')
    expect(report.status).toBe('pass')
  })

  it('judges the plugin behind an export subpath, as a profile row names it', async () => {
    const files = withEntry('export const answer = 42\n', {
      'package.json': manifest({ exports: { '.': './src/index.ts', './plugin': './src/plugin.ts' } }),
      'src/plugin.ts': FUNCTION_PLUGIN,
    })
    const dir = await make(files)
    expect((await checkPlugin(dir)).checks.find(c => c.id === 'entry')?.findings.map(f => f.reason)).toEqual(['no-plugin-shape'])
    const report = await checkPlugin(dir, { entry: './plugin' })
    expect(report.shape).toBe('function')
    expect(report.evidence.entry).toBe('./plugin')
    expect(report.checks.filter(c => c.status === 'fail')).toEqual([])
  })

  it('matches inject against the plugin\'s own context, not another object named ctx', async () => {
    const helper = `${FUNCTION_PLUGIN}\nexport function describe(ctx: { commands: string }): string {\n  return ctx.commands\n}\n`
    const report = await check(withEntry(helper), { knownServices: new Set(['commands']) })
    expect(statusOf(report, 'wiring')?.status).toBe('pass')
  })

  it('accepts a resource released through ctx.effect', async () => {
    const owned = edit(FUNCTION_PLUGIN, 'void ctx\n', 'ctx.effect(() => { const t = setInterval(() => {}, 1000); return () => clearInterval(t) })\n')
    expect(statusOf(await check(withEntry(owned)), 'disposal')?.status).toBe('pass')
  })

  it('accepts a resource released by the function apply returns, which Cordis 4.1 runs on dispose', async () => {
    const owned = edit(edit(FUNCTION_PLUGIN, '): void {', ') {'), 'void ctx\n', 'const t = setInterval(() => {}, 1000)\n  return () => clearInterval(t)\n')
    const report = await check(withEntry(owned), { activate: true })
    expect(statusOf(report, 'disposal')?.status).toBe('pass')
    expect(statusOf(report, 'activation')?.status).toBe('pass')
  })

  it('refuses the DSH runtime by family, not DSH utilities', async () => {
    const report = await check(withEntry(`import { parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'\n${FUNCTION_PLUGIN}\nexport const parse = parseMarketIndex\n`))
    expect(statusOf(report, 'boundary')?.status).toBe('pass')
  })

  it('records the path and digest of every file it read', async () => {
    const report = await check(withEntry(FUNCTION_PLUGIN))
    expect(report.evidence.files.map(f => f.path)).toEqual(['package.json', 'src/index.ts'])
    expect(report.evidence.files.every(f => /^[0-9a-f]{64}$/u.test(f.sha256))).toBe(true)
  })
})

describe('a malformed plugin fails for one named reason', () => {
  it('has a package for every reason', () => {
    expect(new Set(Object.values(NEGATIVE).map(n => n.reason))).toEqual(new Set(REASONS))
  })

  for (const [label, fixture] of Object.entries(NEGATIVE)) {
    it(label, async () => {
      const report = await check(fixture.files, fixture.options)
      const failing = report.checks.filter(c => c.status === 'fail')
      expect(failing.map(c => c.id)).toEqual([fixture.check])
      expect([...new Set(failing[0]?.findings.map(f => f.reason))]).toEqual([fixture.reason])
      expect(report.status).toBe('fail')
    })
  }

  it('does not run the checks that need what is missing', async () => {
    const report = await check({ 'package.json': manifest() })
    expect(report.checks.filter(c => c.status === 'not-run').map(c => c.id)).toEqual(['name', 'config', 'wiring', 'disposal', 'boundary', 'activation'])
  })

  it('does not activate a plugin whose inject Cordis 4.1 would misread', async () => {
    const report = await check(NEGATIVE['inject-legacy-form']!.files, { activate: true })
    expect(statusOf(report, 'activation')).toMatchObject({ status: 'not-run', note: expect.stringContaining('Cordis 4.1') })
  })
})
