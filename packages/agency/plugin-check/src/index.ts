// Concept from Anmulzhao/DSH-AGINT@ed0add8 bin/verify-manifests.mjs, bin/check-wiring.mjs, bin/check-boundary.mjs, bin/plugin-check.sh (declared against used, forbidden boundary, a verdict per check); no code taken, LINEAGE.md row mode concept
// Judges one plugin of a package: a verdict per check and one reason per failure. A check that cannot run says so,
// and nothing is a warning that reads as a pass.
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isPackageName } from '@agency/plugin-market-index'
import type ts from 'typescript'
import { type EntryFacts, type FileFacts, type Line, type ModuleLoader, parseSource, readEntry, readFile as readFacts } from './analyze.ts'

export type { EntryFacts, FileFacts, InjectFacts } from './analyze.ts'

export type CheckId = 'manifest' | 'entry' | 'name' | 'config' | 'wiring' | 'disposal' | 'boundary' | 'activation'
export type CheckStatus = 'pass' | 'fail' | 'not-run'

/** Every reason a check can fail. test/plugin-check.spec.ts holds a package that fails for each one alone. */
export const REASONS = [
  'manifest-missing', 'manifest-unparsable', 'package-name-invalid', 'package-not-module',
  'no-entry-declared', 'entry-missing', 'no-plugin-shape',
  'name-missing', 'name-not-literal', 'service-key-missing', 'service-key-undeclared',
  'config-missing', 'config-untyped',
  'inject-undeclared', 'inject-unreadable', 'inject-legacy-form', 'inject-duplicate', 'inject-self',
  'inject-missing-service', 'duplicate-command',
  'unowned-resource', 'dispose-listener',
  'forbidden-import', 'forbidden-service',
  'activation-threw', 'activation-pending', 'service-not-provided', 'dispose-pending', 'service-not-released',
] as const

export type Reason = typeof REASONS[number]

export interface Finding {
  readonly check: CheckId
  readonly reason: Reason
  readonly message: string
  readonly file?: string
  readonly line?: number
}

export interface CheckResult {
  readonly id: CheckId
  readonly status: CheckStatus
  /** Why a check did not run, or what a passing check cannot prove. */
  readonly note?: string
  readonly findings: readonly Finding[]
}

/** The plugin and the files the verdict is about, by path and digest, so it cannot be read as covering another build. */
export interface Evidence {
  readonly dir: string
  /** The export subpath judged, as in {@link CheckOptions.entry}. */
  readonly entry: string
  readonly files: readonly { readonly path: string; readonly sha256: string }[]
}

export interface PluginReport {
  readonly evidence: Evidence
  readonly shape: EntryFacts['shape'] | 'unread'
  readonly checks: readonly CheckResult[]
  /** `fail` if any check failed, `pass` only if every check ran and passed, otherwise `partial`. */
  readonly status: 'pass' | 'fail' | 'partial'
}

export interface CheckOptions {
  /** The export subpath that names the plugin, as a profile row does: `'.'` (the default), `'./plugin'`, `'./sources/github'`. */
  readonly entry?: string
  /** Service keys of the whole program, from {@link workspaceServices}. Without them `ctx.<service>` uses cannot be matched to `inject`. */
  readonly knownServices?: ReadonlySet<string>
  /** Packages refused, in the form of {@link FORBIDDEN_IMPORTS}, which is the default. */
  readonly forbiddenImports?: readonly string[]
  /** Services a plugin may not inject or read. Defaults to {@link FORBIDDEN_SERVICES}. */
  readonly forbiddenServices?: readonly string[]
  /**
   * Import the entry, then load and dispose it in a fresh Cordis context. This runs the package's code in this process:
   * it is not a sandbox. Off by default, and the report then says the activation check did not run.
   */
  readonly activate?: boolean
  /**
   * How long activation waits for the import, then for the plugin to settle, then for its dispose, before it reports the step
   * that did not end. Defaults to {@link SETTLE_MS}.
   */
  readonly settleMs?: number
}

/** How long each activation step may take by default, in ms: a step that never ends is a verdict, never a hang. */
export const SETTLE_MS = 10_000

/**
 * Packages a plugin may not import. An entry ending in `/` or `-` is a prefix. Any other entry names a package, its
 * subpaths and its `-` family: `@deepseek-ai/dsh-agent` also refuses `@deepseek-ai/dsh-agent-loop`.
 * Terminals belong to herdr-core, agency speaks no ACP, and it runs no agent loop, session, tool or model of its own.
 */
export const FORBIDDEN_IMPORTS: readonly string[] = [
  'node-pty', '@homebridge/node-pty-prebuilt-multiarch', '@lydell/node-pty', '@deepseek-ai/dsh-terminal',
  '@agentclientprotocol/', '@zed-industries/', 'acp-', '@deepseek-ai/dsh-acp',
  '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-subagent', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-system-prompt',
  '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-tool', '@deepseek-ai/dsh-llm',
]

/** DSH's agent runtime services. */
export const FORBIDDEN_SERVICES: readonly string[] = ['sessions', 'sessionProjections', 'agents', 'tools', 'systemPrompt', 'llm']

const SOURCE_FILE = /\.(?:ts|mts|js|mjs)$/u
const NOT_SOURCE = /\.(?:d|spec|test)\.[mc]?[jt]s$/u
const CORDIS_MERGE = /declare module ['"]@deepseek-ai\/cordis['"]/u
/** Cordis 4.1 `FiberState.ACTIVE`. The enum is `const`, so it has no value at run time; inventory's read.ts maps states the same way. */
const ACTIVE = 2

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finding(check: CheckId, reason: Reason, message: string, at: Partial<Line> = {}): Finding {
  return { check, reason, message, ...at.file === undefined ? {} : { file: at.file }, ...at.line === undefined ? {} : { line: at.line } }
}

function result(id: CheckId, findings: readonly Finding[], note?: string): CheckResult {
  return { id, status: findings.length === 0 ? 'pass' : 'fail', findings, ...note === undefined ? {} : { note } }
}

function notRun(id: CheckId, note: string): CheckResult {
  return { id, status: 'not-run', note, findings: [] }
}

/** Source files under `dir` of the package, relative to its root with `/`, sorted; tests and declarations left out. */
async function sourceFiles(root: string, dir = ''): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
    if (entry.name === 'node_modules' || entry.name === 'test' || entry.name.startsWith('.')) continue
    const path = dir === '' ? entry.name : `${dir}/${entry.name}`
    if (entry.isDirectory()) found.push(...await sourceFiles(root, path))
    else if (SOURCE_FILE.test(entry.name) && !NOT_SOURCE.test(entry.name)) found.push(path)
  }
  return found.sort()
}

/** The package's files as the checks read them: each read and parsed once, and each recorded as evidence. */
class PackageFiles {
  readonly evidence: { path: string; sha256: string }[] = []
  private readonly modules = new Map<string, ts.SourceFile>()

  constructor(private readonly root: string) {}

  /** A file of the package by its `/` path from the root; `undefined` when absent or outside the package. */
  async text(path: string): Promise<string | undefined> {
    if (posix.isAbsolute(path) || path === '..' || path.startsWith('../')) return undefined
    let text: string
    try {
      text = await readFile(join(this.root, path), 'utf8')
    } catch {
      // Absent or unreadable: the caller reports what it needed it for.
      return undefined
    }
    this.evidence.push({ path, sha256: sha256(text) })
    return text
  }

  async module(path: string): Promise<ts.SourceFile | undefined> {
    const known = this.modules.get(path)
    if (known !== undefined) return known
    const text = await this.text(path)
    if (text === undefined) return undefined
    const sf = parseSource(path, text)
    this.modules.set(path, sf)
    return sf
  }

  get all(): ts.SourceFile[] {
    return [...this.modules.values()]
  }

  /** `./x.ts`, or `./x.js` written for it, against the importing module, among the modules already read. */
  readonly load: ModuleLoader = (from, specifier) => {
    if (!specifier.startsWith('.')) return undefined
    const path = posix.normalize(posix.join(posix.dirname(from.fileName), specifier))
    return this.modules.get(path) ?? this.modules.get(path.replace(/\.js$/u, '.ts'))
  }
}

async function readManifest(files: PackageFiles): Promise<{ result: CheckResult; value?: Record<string, unknown> }> {
  const at = { file: 'package.json' }
  const text = await files.text('package.json')
  if (text === undefined) return { result: result('manifest', [finding('manifest', 'manifest-missing', 'package.json is missing', at)]) }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    // Not JSON: reported as unparsable below.
  }
  if (!isRecord(value)) return { result: result('manifest', [finding('manifest', 'manifest-unparsable', 'package.json is not a JSON object', at)]) }
  const findings: Finding[] = []
  if (typeof value.name !== 'string' || !isPackageName(value.name)) findings.push(finding('manifest', 'package-name-invalid', 'name must be a valid npm package name', at))
  if (value.type !== 'module') findings.push(finding('manifest', 'package-not-module', 'type must be "module"', at))
  return { result: result('manifest', findings), value }
}

/** The module package.json names for an export subpath: `exports[subpath]`, a path or an import condition, or `main` for `'.'`. */
function entryPath(manifest: Record<string, unknown>, subpath: string): string | undefined {
  const { exports, main } = manifest
  // `exports` is a path or a map of conditions, both meaning '.', or a map of subpaths.
  const subpaths = isRecord(exports) && Object.keys(exports).some(key => key.startsWith('.')) ? exports : undefined
  const target = subpaths !== undefined ? subpaths[subpath] : subpath === '.' ? exports : undefined
  let path: string | undefined
  if (typeof target === 'string') path = target
  else if (isRecord(target)) path = [target.import, target.node, target.default].find((value): value is string => typeof value === 'string')
  else if (exports === undefined && subpath === '.' && typeof main === 'string') path = main
  return path === undefined ? undefined : posix.normalize(path.replace(/^\.\//u, ''))
}

function checkName(entry: EntryFacts, files: readonly FileFacts[]): CheckResult {
  const at = { file: entry.file }
  const key = entry.serviceKey
  const findings: Finding[] = []
  if (entry.shape === 'function') {
    if (entry.name === undefined) findings.push(finding('name', 'name-missing', 'a function plugin exports `name`', at))
    else if (entry.name === null || entry.name.trim() === '') findings.push(finding('name', 'name-not-literal', '`name` must be a non-empty string', at))
  } else if (key === undefined || key === null) {
    findings.push(finding('name', 'service-key-missing', 'the constructor must call super(ctx, "<key>") with a string', at))
  } else if (!files.some(file => file.contextKeys.includes(key))) {
    findings.push(finding('name', 'service-key-undeclared', `service key "${key}" is not declared on Context in declare module '@deepseek-ai/cordis'`, at))
  }
  return result('name', findings)
}

/** A function plugin exports `Config` (the house form); a service declares one when its constructor takes a config. */
function checkConfig(entry: EntryFacts): CheckResult {
  const at = { file: entry.file }
  if (entry.config === 'not-taken') return result('config', [], 'the service takes no config: its constructor has no config parameter')
  if (entry.config === 'absent') {
    const message = entry.shape === 'service' ? 'the constructor takes a config, but the service declares no static `Config`' : 'the plugin declares no `Config`'
    return result('config', [finding('config', 'config-missing', message, at)])
  }
  if (entry.config === 'untyped') return result('config', [finding('config', 'config-untyped', '`Config` is not built from, or annotated with, an imported schema such as Schema.object(…)', at)])
  return result('config', [])
}

function checkWiring(entry: EntryFacts, files: readonly FileFacts[], options: CheckOptions): CheckResult {
  const at = { file: entry.file }
  const { state, services } = entry.inject
  const own = entry.serviceKey ?? undefined
  const findings: Finding[] = []
  // A service class may leave `inject` out (the scaffold's service does); a function plugin states it, even when empty.
  if (state === 'absent' && entry.shape === 'function') findings.push(finding('wiring', 'inject-undeclared', 'the plugin declares no `inject`; write `inject = []` when it needs nothing', at))
  if (state === 'unreadable') findings.push(finding('wiring', 'inject-unreadable', '`inject` is neither a list of service names nor a map keyed by them', at))
  if (state === 'legacy') findings.push(finding('wiring', 'inject-legacy-form', '`inject` is the Cordis 3 { required, optional } form; Cordis 4.1 reads its keys as services named "required" and "optional"', at))
  if (new Set(services).size !== services.length) findings.push(finding('wiring', 'inject-duplicate', 'a service is injected twice', at))
  if (own !== undefined && services.includes(own)) findings.push(finding('wiring', 'inject-self', `the plugin injects the service it provides ("${own}")`, at))
  if (options.knownServices !== undefined && (state === 'listed' || state === 'absent')) {
    const provided = new Set(files.flatMap(file => file.provided))
    const reported = new Set<string>()
    // The plugin's own context only: a helper handed the context, or another object named `ctx`, is not followed.
    for (const use of entry.ctxUses) {
      if (!options.knownServices.has(use.name) || services.includes(use.name) || provided.has(use.name) || use.name === own || reported.has(use.name)) continue
      reported.add(use.name)
      findings.push(finding('wiring', 'inject-missing-service', `ctx.${use.name} is used but "${use.name}" is not in inject`, use))
    }
  }
  const seen = new Map<string, Line>()
  for (const command of files.flatMap(file => file.commands)) {
    const first = seen.get(command.name)
    if (first === undefined) seen.set(command.name, command)
    else findings.push(finding('wiring', 'duplicate-command', `command "${command.name}" is registered twice (first at ${first.file}:${String(first.line)})`, command))
  }
  return result('wiring', findings)
}

function checkDisposal(files: readonly FileFacts[]): CheckResult {
  const findings: Finding[] = files.flatMap(file => file.disposeListeners.map(at =>
    finding('disposal', 'dispose-listener', "ctx.on('dispose') never runs on Cordis 4.1: return the release from ctx.effect, apply or [Service.init]", at)))
  if (!files.some(file => file.owns)) {
    for (const resource of files.flatMap(file => file.resources)) {
      findings.push(finding('disposal', 'unowned-resource', `${resource.call}() acquires a resource and nothing in the package hands its release to ctx.effect, apply or [Service.init]`, resource))
    }
  }
  return result('disposal', findings, 'static: a resource and an owner in the same package; only the activation check proves a release')
}

function isForbidden(specifier: string, refused: readonly string[]): boolean {
  const bare = specifier.replace(/^node:/u, '')
  return refused.some(entry => entry.endsWith('/') || entry.endsWith('-')
    ? bare.startsWith(entry)
    : bare === entry || bare.startsWith(`${entry}/`) || bare.startsWith(`${entry}-`))
}

function checkBoundary(entry: EntryFacts, files: readonly FileFacts[], options: CheckOptions): CheckResult {
  const refused = options.forbiddenImports ?? FORBIDDEN_IMPORTS
  const services = new Set(options.forbiddenServices ?? FORBIDDEN_SERVICES)
  const findings: Finding[] = []
  for (const file of files) {
    for (const use of file.imports) {
      if (isForbidden(use.specifier, refused)) findings.push(finding('boundary', 'forbidden-import', `imports ${use.specifier}`, use))
    }
    for (const use of file.ctxUses) {
      if (services.has(use.name)) findings.push(finding('boundary', 'forbidden-service', `reads ctx.${use.name}, a DSH agent-runtime service`, use))
    }
  }
  for (const service of entry.inject.services) {
    if (services.has(service)) findings.push(finding('boundary', 'forbidden-service', `injects "${service}", a DSH agent-runtime service`, { file: entry.file }))
  }
  return result('boundary', findings)
}

async function checkActivation(path: string, entry: EntryFacts, options: CheckOptions): Promise<CheckResult> {
  const { state, services } = entry.inject
  if (options.activate !== true) return notRun('activation', 'not requested: loading and disposing runs the package, so it is opt-in')
  if (state === 'unreadable' || state === 'legacy') return notRun('activation', '`inject` cannot be read the way Cordis 4.1 reads it')
  if (services.length > 0) return notRun('activation', `needs ${services.join(', ')} injected; a bare context cannot activate it`)
  return activate(path, entry.serviceKey ?? undefined, options.settleMs ?? SETTLE_MS)
}

const LATE = Symbol('late')

/** What `work` settles to, or {@link LATE} once `ms` have passed first; a rejection of `work` rejects. */
async function within<T>(work: PromiseLike<T>, ms: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof LATE>(resolve => { timer = setTimeout(resolve, ms, LATE) })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Load the plugin as the Cordis loader would, wait for it to settle, dispose it, and see that its service came and went.
 * Each of the three waits is bounded by `settleMs`.
 */
async function activate(path: string, serviceKey: string | undefined, settleMs: number): Promise<CheckResult> {
  const failed = (reason: Reason, message: string): CheckResult => result('activation', [finding('activation', reason, message)])
  const { Context } = await import('@deepseek-ai/cordis')
  const ctx = new Context()
  let fiber: ReturnType<typeof ctx.plugin> | undefined
  let disposing = false
  let started = true
  try {
    const module = await within(import(pathToFileURL(path).href) as Promise<Record<string, unknown>>, settleMs)
    if (module === LATE) return failed('activation-pending', `importing the entry did not end within ${String(settleMs)} ms`)
    // The loader's unwrapExports: a module's plugin is its default export, or the module itself.
    fiber = ctx.plugin((module.default ?? module) as never, {} as never)
    if (await within(fiber, settleMs) === LATE) {
      started = false
      return failed('activation-pending', `the plugin did not settle within ${String(settleMs)} ms: its start is still running`)
    }
    const state: number = fiber.state
    if (state !== ACTIVE) return failed('activation-pending', `the plugin did not start: its fiber is in state ${String(state)}, waiting for a service`)
    if (serviceKey !== undefined && ctx.get(serviceKey as never) === undefined) return failed('service-not-provided', `ctx.${serviceKey} is not visible after the plugin loaded`)
    disposing = true
    if (await within(Promise.resolve(fiber.dispose()), settleMs) === LATE) return failed('dispose-pending', `dispose did not end within ${String(settleMs)} ms`)
    if (serviceKey !== undefined && ctx.get(serviceKey as never) !== undefined) return failed('service-not-released', `ctx.${serviceKey} is still provided after dispose`)
    return result('activation', [])
  } catch (error) {
    return failed('activation-threw', error instanceof Error ? error.message : String(error))
  } finally {
    // An early verdict leaves the fiber loaded; unload it so the check leaves nothing behind. Its errors cannot change the
    // verdict. Cordis holds the dispose of a start still running until that start ends, so that one is not waited for.
    if (fiber !== undefined && !disposing) {
      const loaded = fiber
      const unloaded = (async () => { await loaded.dispose() })().catch(() => undefined)
      if (started) await within(unloaded, settleMs)
    }
  }
}

/**
 * Service keys declared on Context, in `declare module '@deepseek-ai/cordis'`, by every package under `root`.
 * @param root - a directory of packages, such as the repository's `packages/`.
 * @returns the keys, for {@link CheckOptions.knownServices}.
 */
export async function workspaceServices(root: string): Promise<Set<string>> {
  const base = resolve(root)
  const keys = new Set<string>()
  for (const path of await sourceFiles(base)) {
    const text = await readFile(join(base, path), 'utf8').catch(() => '')
    if (!CORDIS_MERGE.test(text)) continue
    for (const key of readFacts(parseSource(path, text)).contextKeys) keys.add(key)
  }
  return keys
}

/**
 * Judge one plugin of a package against the plugin form: a name, its injections, a typed config, owned disposal and
 * no forbidden runtime. Reads the package's files; never runs them unless `activate` is set.
 * @param dir - the package directory (the one holding package.json).
 * @param options - which plugin of the package, what the program provides, and whether to activate it.
 * @returns a verdict per check, the files read with their digests, and the overall status; it never throws for a bad package.
 */
export async function checkPlugin(dir: string, options: CheckOptions = {}): Promise<PluginReport> {
  const root = resolve(dir)
  const subpath = options.entry ?? '.'
  const files = new PackageFiles(root)
  const checks: CheckResult[] = []
  const report = (shape: PluginReport['shape']): PluginReport => {
    const status = checks.some(c => c.status === 'fail') ? 'fail' : checks.every(c => c.status === 'pass') ? 'pass' : 'partial'
    return { evidence: { dir: root, entry: subpath, files: files.evidence }, shape, checks, status }
  }
  const skip = (ids: readonly CheckId[], note: string): void => {
    for (const id of ids) checks.push(notRun(id, note))
  }

  const manifest = await readManifest(files)
  checks.push(manifest.result)
  if (manifest.value === undefined) {
    skip(['entry', 'name', 'config', 'wiring', 'disposal', 'boundary', 'activation'], 'no readable package.json')
    return report('unread')
  }

  const declared = entryPath(manifest.value, subpath)
  const module = declared === undefined ? undefined : await files.module(declared)
  if (declared === undefined || module === undefined) {
    checks.push(result('entry', [declared === undefined
      ? finding('entry', 'no-entry-declared', `package.json declares no exports["${subpath}"]${subpath === '.' ? ' and no main' : ''}`, { file: 'package.json' })
      : finding('entry', 'entry-missing', `${declared} is declared but is not a file in the package`, { file: 'package.json' })]))
    skip(['name', 'config', 'wiring', 'disposal', 'boundary', 'activation'], 'no readable entry module')
    return report('unread')
  }
  // Read the entry's whole source tree (`src/` for `src/sources/github.ts`), so imports and re-exports can be followed.
  for (const path of await sourceFiles(root, declared.includes('/') ? declared.slice(0, declared.indexOf('/')) : '')) await files.module(path)
  const entry = readEntry(module, files.load)
  const facts = files.all.map(readFacts)
  if (entry.shape === 'unknown') {
    checks.push(result('entry', [finding('entry', 'no-plugin-shape', `${declared} neither exports \`apply\` without a default export nor default-exports a class extending Service`, { file: declared })]))
    skip(['name', 'config', 'wiring', 'disposal'], 'no plugin shape')
    checks.push(checkBoundary(entry, facts, options), notRun('activation', 'no plugin shape'))
    return report('unknown')
  }
  checks.push(result('entry', []), checkName(entry, facts), checkConfig(entry), checkWiring(entry, facts, options), checkDisposal(facts), checkBoundary(entry, facts, options))
  checks.push(await checkActivation(join(root, declared), entry, options))
  return report(entry.shape)
}
