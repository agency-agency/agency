// Concept from Anmulzhao/DSH-AGINT@ed0add8 bin/verify-manifests.mjs, bin/check-wiring.mjs, bin/check-boundary.mjs (declared against used, forbidden boundary); no code taken, LINEAGE.md row mode concept
// Changed: a verdict per check with one reason code per failure, never a warning that reads as a pass; a check that did not run says so.
import { createHash } from 'node:crypto'
import { readdir, readFile as readText } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { type EntryFacts, type FileFacts, type Line, readEntry, readFile } from './analyze.ts'

export type { EntryFacts, FileFacts } from './analyze.ts'

export type CheckId = 'manifest' | 'entry' | 'name' | 'config' | 'injections' | 'disposal' | 'boundary' | 'activation'
export type CheckStatus = 'pass' | 'fail' | 'not-run'

/** Every reason a check can fail. One fixture per reason lives in test/fixtures. */
export type Reason =
  | 'manifest-missing' | 'manifest-unparsable' | 'package-name-invalid' | 'package-not-module' | 'no-entry-declared'
  | 'entry-missing' | 'no-plugin-shape'
  | 'name-missing' | 'name-not-literal' | 'service-key-missing' | 'service-key-undeclared'
  | 'config-missing' | 'config-untyped'
  | 'inject-undeclared' | 'inject-unreadable' | 'inject-duplicate' | 'inject-self' | 'inject-missing-service' | 'duplicate-command'
  | 'unowned-resource'
  | 'forbidden-import' | 'forbidden-service'
  | 'activation-threw' | 'service-not-provided' | 'service-not-released'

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
  /** Why a check did not run. */
  readonly note?: string
  readonly findings: readonly Finding[]
}

/** The files the verdict is about, by path and digest, so the verdict cannot be read as covering another build. */
export interface Evidence {
  readonly dir: string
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
  /** Service keys of the whole program, from `workspaceServices`. Without them `ctx.<service>` uses cannot be matched to `inject`. */
  readonly knownServices?: ReadonlySet<string>
  /** Import specifiers refused, by prefix. Defaults to `FORBIDDEN_IMPORTS`. */
  readonly forbiddenImports?: readonly string[]
  /** Services a plugin may not inject or read. Defaults to `FORBIDDEN_SERVICES`. */
  readonly forbiddenServices?: readonly string[]
  /**
   * Import the entry and load and dispose it in a fresh Cordis context. This runs the package's code in this process:
   * it is not a sandbox. Off by default, and the report then says the activation check did not run.
   */
  readonly activate?: boolean
}

/** Terminal, protocol and multiplexer runtimes: terminals belong to herdr-core, and agency runs no agent of its own. */
export const FORBIDDEN_IMPORTS: readonly string[] = [
  'node-pty', '@homebridge/node-pty-prebuilt-multiarch', '@lydell/node-pty',
  '@agentclientprotocol/', '@zed-industries/', 'acp-',
  '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-tool',
]

/** DSH's agent runtime services. */
export const FORBIDDEN_SERVICES: readonly string[] = ['sessions', 'sessionProjections', 'agents', 'tools', 'systemPrompt', 'llm']

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u
const SOURCE_FILE = /\.(?:ts|mts|js|mjs)$/u

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readText(path, 'utf8')
  } catch {
    return undefined
  }
}

async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.name === 'node_modules' || entry.name === 'test' || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...await sourceFiles(path))
    else if (SOURCE_FILE.test(entry.name) && !entry.name.endsWith('.d.ts')) found.push(path)
  }
  return found.sort()
}

function exportsEntry(exportsField: unknown): string | undefined {
  const root = typeof exportsField === 'object' && exportsField !== null && '.' in exportsField ? (exportsField as Record<string, unknown>)['.'] : exportsField
  if (typeof root === 'string') return root
  if (typeof root === 'object' && root !== null) {
    for (const key of ['import', 'default', 'types']) {
      const value = (root as Record<string, unknown>)[key]
      if (typeof value === 'string') return value
    }
  }
  return undefined
}

function result(id: CheckId, findings: Finding[], note?: string): CheckResult {
  return { id, status: findings.length === 0 ? 'pass' : 'fail', findings, ...note === undefined ? {} : { note } }
}

function notRun(id: CheckId, note: string): CheckResult {
  return { id, status: 'not-run', note, findings: [] }
}

/** Service keys declared by `declare module ... interface Context` in every package under `root` (a directory of packages). */
export async function workspaceServices(root: string): Promise<Set<string>> {
  const keys = new Set<string>()
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.name === 'node_modules' || entry.name === 'test' || entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (SOURCE_FILE.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        const text = await readIfPresent(path)
        if (text !== undefined && /interface\s+Context\b/u.test(text)) for (const key of readFile(path, text).contextKeys) keys.add(key)
      }
    }
  }
  await walk(root)
  return keys
}

/**
 * Judge one package against the plugin form: a name, its injections, a typed config, owned disposal, no forbidden runtime.
 * Reads the package's files; never runs them unless `activate` is set.
 * @param dir - the package directory (the one holding package.json).
 */
export async function checkPlugin(dir: string, options: CheckOptions = {}): Promise<PluginReport> {
  const root = resolve(dir)
  const evidenceFiles: { path: string; sha256: string }[] = []
  const checks: CheckResult[] = []
  const finish = (shape: PluginReport['shape']): PluginReport => {
    const status = checks.some(c => c.status === 'fail') ? 'fail' : checks.every(c => c.status === 'pass') ? 'pass' : 'partial'
    return { evidence: { dir: root, files: evidenceFiles }, shape, checks, status }
  }

  // manifest
  const manifestPath = join(root, 'package.json')
  const manifestText = await readIfPresent(manifestPath)
  const manifestFindings: Finding[] = []
  const at = (reason: Reason, message: string): Finding => ({ check: 'manifest', reason, message, file: 'package.json' })
  let manifest: Record<string, unknown> = {}
  if (manifestText === undefined) manifestFindings.push(at('manifest-missing', 'package.json is missing'))
  else {
    evidenceFiles.push({ path: 'package.json', sha256: sha256(manifestText) })
    try {
      const parsed: unknown = JSON.parse(manifestText)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object')
      manifest = parsed as Record<string, unknown>
    } catch {
      manifestFindings.push(at('manifest-unparsable', 'package.json is not a JSON object'))
    }
  }
  if (manifestFindings.length === 0) {
    const packageName = manifest.name
    if (typeof packageName !== 'string' || packageName.length > 214 || !NPM_NAME.test(packageName)) {
      manifestFindings.push(at('package-name-invalid', 'name must be a valid npm package name'))
    }
    if (manifest.type !== 'module') manifestFindings.push(at('package-not-module', 'type must be "module"'))
  }
  checks.push(result('manifest', manifestFindings))
  if (manifestFindings.some(f => f.reason === 'manifest-missing' || f.reason === 'manifest-unparsable')) {
    for (const id of ['entry', 'name', 'config', 'injections', 'disposal', 'boundary', 'activation'] as const) checks.push(notRun(id, 'no readable package.json'))
    return finish('unread')
  }

  // entry
  const declared = exportsEntry(manifest.exports) ?? (typeof manifest.main === 'string' ? manifest.main : undefined)
  const entryFindings: Finding[] = []
  let entryRel: string | undefined
  let entryText: string | undefined
  if (declared === undefined) entryFindings.push({ check: 'entry', reason: 'no-entry-declared', message: 'package.json declares no exports["."] and no main', file: 'package.json' })
  else {
    entryRel = declared.replace(/^\.\//u, '')
    entryText = await readIfPresent(join(root, entryRel))
    if (entryText === undefined) entryFindings.push({ check: 'entry', reason: 'entry-missing', message: `${entryRel} is declared but does not exist`, file: 'package.json' })
    else evidenceFiles.push({ path: entryRel, sha256: sha256(entryText) })
  }
  if (entryText === undefined || entryRel === undefined) {
    checks.push(result('entry', entryFindings))
    for (const id of ['name', 'config', 'injections', 'disposal', 'boundary', 'activation'] as const) checks.push(notRun(id, 'no readable entry file'))
    return finish('unread')
  }
  const entry = readEntry(entryRel, entryText)
  if (entry.shape === 'unknown') {
    entryFindings.push({ check: 'entry', reason: 'no-plugin-shape', message: `${entryRel} exports neither an apply function nor a class extending Service`, file: entryRel })
  }
  checks.push(result('entry', entryFindings))

  // every source file next to the entry
  const files: FileFacts[] = []
  for (const path of await sourceFiles(dirname(join(root, entryRel)))) {
    const rel = relative(root, path)
    const text = rel === entryRel ? entryText : await readIfPresent(path)
    if (text === undefined) continue
    if (rel !== entryRel) evidenceFiles.push({ path: rel, sha256: sha256(text) })
    files.push(readFile(rel, text))
  }
  const contextKeys = new Set(files.flatMap(f => f.contextKeys))
  const provided = new Set(files.flatMap(f => f.provided))

  // name
  const nameFindings: Finding[] = []
  if (entry.shape === 'function') {
    if (entry.name === undefined) nameFindings.push({ check: 'name', reason: 'name-missing', message: 'a function plugin exports `name`', file: entryRel })
    else if (entry.name === null || entry.name.trim() === '') nameFindings.push({ check: 'name', reason: 'name-not-literal', message: '`name` must be a non-empty string literal', file: entryRel })
  } else if (entry.shape === 'service') {
    if (entry.serviceKey === undefined || entry.serviceKey === null) {
      nameFindings.push({ check: 'name', reason: 'service-key-missing', message: 'the constructor must call super(ctx, "<key>") with a string literal', file: entryRel })
    } else if (!contextKeys.has(entry.serviceKey)) {
      nameFindings.push({ check: 'name', reason: 'service-key-undeclared', message: `service key "${entry.serviceKey}" is not declared on Context`, file: entryRel })
    }
  }
  checks.push(entry.shape === 'unknown' ? notRun('name', 'no plugin shape') : result('name', nameFindings))

  // config
  const configFindings: Finding[] = []
  if (!entry.hasConfig && !entry.starExport) configFindings.push({ check: 'config', reason: 'config-missing', message: 'the plugin exports no `Config` value', file: entryRel })
  else if (entry.hasConfig && !entry.configTyped) configFindings.push({ check: 'config', reason: 'config-untyped', message: '`Config` is not a Schema value', file: entryRel })
  checks.push(entry.shape === 'unknown' ? notRun('config', 'no plugin shape') : result('config', configFindings))

  // injections
  const injectFindings: Finding[] = []
  const injected = entry.inject.services
  const own = entry.serviceKey ?? undefined
  // A service class may leave `inject` out (the scaffold's service does); a function plugin states it, even when empty.
  if (entry.inject.state === 'absent' && entry.shape === 'function') injectFindings.push({ check: 'injections', reason: 'inject-undeclared', message: 'the plugin declares no `inject`; write `inject = []` when it needs nothing', file: entryRel })
  if (entry.inject.state === 'unreadable') injectFindings.push({ check: 'injections', reason: 'inject-unreadable', message: '`inject` is not a literal list of service names', file: entryRel })
  if (new Set(injected).size !== injected.length) injectFindings.push({ check: 'injections', reason: 'inject-duplicate', message: 'a service is injected twice', file: entryRel })
  if (own !== undefined && injected.includes(own)) injectFindings.push({ check: 'injections', reason: 'inject-self', message: `the plugin injects the service it provides ("${own}")`, file: entryRel })
  if (options.knownServices !== undefined && entry.inject.state === 'literal') {
    const reported = new Set<string>()
    // Only the entry file: another file's `ctx` is often a narrower object handed in, or a second plugin of the same package.
    for (const file of files.filter(f => f.file === entryRel)) {
      for (const use of file.ctxUses) {
        if (!options.knownServices.has(use.name) || injected.includes(use.name) || provided.has(use.name) || use.name === own || reported.has(use.name)) continue
        reported.add(use.name)
        injectFindings.push({ check: 'injections', reason: 'inject-missing-service', message: `ctx.${use.name} is used but "${use.name}" is not in inject`, file: use.file, line: use.line })
      }
    }
  }
  const seenCommands = new Map<string, Line>()
  for (const file of files) {
    for (const command of file.commands) {
      const first = seenCommands.get(command.name)
      if (first !== undefined) injectFindings.push({ check: 'injections', reason: 'duplicate-command', message: `command "${command.name}" is registered twice (first at ${first.file}:${String(first.line)})`, file: command.file, line: command.line })
      else seenCommands.set(command.name, command)
    }
  }
  checks.push(entry.shape === 'unknown' ? notRun('injections', 'no plugin shape') : result('injections', injectFindings))

  // disposal
  const disposalFindings: Finding[] = []
  if (entry.shape !== 'unknown' && !files.some(f => f.owns)) {
    for (const file of files) {
      for (const resource of file.resources) {
        disposalFindings.push({ check: 'disposal', reason: 'unowned-resource', message: `${resource.call}() acquires a resource and nothing in the package hands its release to ctx.effect, ctx.on('dispose') or ctx.collect`, file: resource.file, line: resource.line })
      }
    }
  }
  checks.push(entry.shape === 'unknown' ? notRun('disposal', 'no plugin shape') : result('disposal', disposalFindings, 'static: a resource and an owner in the same package; release is proved by the activation check only'))

  // boundary
  const boundaryFindings: Finding[] = []
  const forbiddenImports = options.forbiddenImports ?? FORBIDDEN_IMPORTS
  const forbiddenServices = new Set(options.forbiddenServices ?? FORBIDDEN_SERVICES)
  for (const file of files) {
    for (const imp of file.imports) {
      const bare = imp.specifier.replace(/^node:/u, '')
      if (forbiddenImports.some(prefix => bare === prefix || bare.startsWith(prefix.endsWith('/') || prefix.endsWith('-') ? prefix : `${prefix}/`))) {
        boundaryFindings.push({ check: 'boundary', reason: 'forbidden-import', message: `imports ${imp.specifier}`, file: imp.file, line: imp.line })
      }
    }
    for (const use of file.ctxUses) {
      if (forbiddenServices.has(use.name)) boundaryFindings.push({ check: 'boundary', reason: 'forbidden-service', message: `reads ctx.${use.name}, a DSH agent-runtime service`, file: use.file, line: use.line })
    }
  }
  for (const service of injected) {
    if (forbiddenServices.has(service)) boundaryFindings.push({ check: 'boundary', reason: 'forbidden-service', message: `injects "${service}", a DSH agent-runtime service`, file: entryRel })
  }
  checks.push(result('boundary', boundaryFindings))

  // activation
  if (options.activate !== true) checks.push(notRun('activation', 'not requested: loading and disposing runs the package, so it is opt-in'))
  else if (entry.shape === 'unknown') checks.push(notRun('activation', 'no plugin shape'))
  else if (injected.length > 0) checks.push(notRun('activation', `needs ${injected.join(', ')} injected; a bare context cannot activate it`))
  else checks.push(await activation(join(root, entryRel), entry))
  return finish(entry.shape)
}

async function activation(entryPath: string, entry: EntryFacts): Promise<CheckResult> {
  const { Context } = await import('@deepseek-ai/cordis')
  const finding = (reason: Reason, message: string): CheckResult => result('activation', [{ check: 'activation', reason, message }])
  try {
    const plugin: unknown = await import(entryPath)
    const ctx = new Context()
    const fiber = ctx.plugin(plugin as never, {} as never)
    await fiber
    if (entry.serviceKey !== undefined && entry.serviceKey !== null && ctx.get(entry.serviceKey as never) === undefined) {
      return finding('service-not-provided', `ctx.${entry.serviceKey} is undefined after the plugin loaded`)
    }
    await fiber.dispose()
    if (entry.serviceKey !== undefined && entry.serviceKey !== null && ctx.get(entry.serviceKey as never) !== undefined) {
      return finding('service-not-released', `ctx.${entry.serviceKey} is still provided after dispose`)
    }
    return result('activation', [])
  } catch (error) {
    return finding('activation-threw', error instanceof Error ? error.message : String(error))
  }
}
