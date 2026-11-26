// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), apps/cli/src/profile-boot.ts
// Ported: runProfile with boot() and mountRootInclude() of app-boot inlined; SIGHUP recompose, hmr heal and loader.exit from the cordis-node24 spike.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import Group from '@deepseek-ai/cordis-plugin-group'
import type {} from '@deepseek-ai/cordis-plugin-hmr'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { type Entry, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { activationWarnings, auditEntries, inactiveLine, startupDiagnostic } from './audit.ts'
import { installFailLoud } from './fail-loud.ts'
import {
  composeEntries,
  ensureProfile,
  floorHome,
  layerPatches,
  loadProfile,
  prepareProfileDir,
  ProfileError,
  resolveProfile,
  type Profile,
} from './profile.ts'
import { createProcessShutdown, PROCESS_SHUTDOWN_TIMEOUT_MS } from './shutdown.ts'

// Fiber states (cordis fiber.ts); FiberState is not a runtime export (trap T1).
const FIBER_ACTIVE = 2
const FIBER_FAILED = 3

/** Exit code of a full reload request (HMR saw a framework file change): EX_TEMPFAIL, so systemd restarts us. */
export const EXIT_RELOAD = 75

/** What every row's `!!js` and every plugin can read as `ctx.profileContext`. */
export interface ProfileContext {
  name: string
  dir: string
  /** The floor home (`$AGENCY_FLOOR_HOME`). */
  home: string
  rootPath: string
  /** The profile's own patch layer; a config editor writes here and then recomposes. */
  patchPath: string
  overlayPaths: string[]
  bundles: string[]
  required: string[]
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    profileContext: ProfileContext
    /** `agencyHomePath('a', 'b')` is `<floor home>/a/b`, for `!!js` rows (DSH `dshHomePath`). */
    agencyHomePath: (...segments: string[]) => string
  }
}

/** The parsed `agency serve` command line. */
export interface ServeArgs {
  profile: string
  patches: string[]
  require: string[]
  dumpConfig: boolean
}

/** A command-line mistake: the CLI prints the message and the usage, and exits 2. */
export class UsageError extends Error {
  override name = 'UsageError'
}

export const SERVE_USAGE = 'usage: agency serve --profile <name|dir> [--patch <file>]... [--require <id>]... [--dump-config]'

/** @throws {UsageError} for an unknown flag, a positional argument or a missing `--profile`. */
export function parseServeArgs(argv: readonly string[]): ServeArgs {
  let values
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        profile: { type: 'string' },
        patch: { type: 'string', multiple: true, default: [] },
        require: { type: 'string', multiple: true, default: [] },
        'dump-config': { type: 'boolean', default: false },
      },
      strict: true,
      allowPositionals: false,
    }))
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
  if (values.profile === undefined || values.profile === '') throw new UsageError('--profile is required')
  return { profile: values.profile, patches: values.patch, require: values.require, dumpConfig: values['dump-config'] }
}

/** The installation facts the CLI hands the launcher. */
export interface Installation {
  /** The CLI package's package.json: bundle names resolve from its scope after the profile's own. */
  anchor: string
  /** The name on every diagnostic line. */
  binName: string
}

function nodeModulesOf(installation: Installation): string {
  return join(dirname(installation.anchor), 'node_modules')
}

/**
 * `agency serve --dump-config`: compose the layers without booting and print the rows as JSON (a `!!js` value
 * is `{"__jsExpr": "..."}`). Reads only: a missing profile is an error, nothing is created or linked.
 * @returns the exit code.
 */
export function dumpConfig(args: ServeArgs, installation: Installation, out: NodeJS.WritableStream = process.stdout): number {
  const { binName } = installation
  try {
    const location = resolveProfile(args.profile)
    const profile = loadProfile(location, { overlays: args.patches, installAnchor: installation.anchor })
    const rows = composeEntries(profile.layers, line => process.stderr.write(`${binName}: warning: ${line}\n`))
    out.write(`${JSON.stringify(rows, null, 2)}\n`)
    return 0
  } catch (error) {
    if (!(error instanceof ProfileError)) throw error
    process.stderr.write(`${binName}: ${error.message}\n`)
    return 1
  }
}

function entryStates(ctx: Context): string[] {
  return [...ctx.loader.entries()].map(entry => `${entry.options.id}:${entry.disabled ? 'off' : String(entry.fiber?.state ?? 'none')}`)
}

/** Options for {@link serve} beyond the command line. */
export interface ServeOptions {
  /** Bound on a signal-driven disposal before the process exits anyway. */
  stopTimeoutMs?: number
}

/**
 * `agency serve`: prepare the profile, boot the Loader with one root Include over the composed layers, audit the
 * settled tree, and own the process from then on.
 *
 * - SIGTERM disposes and exits 0, SIGINT exits 130 (a second signal exits at once); both are armed before the
 *   first row mounts.
 * - An unhandled rejection or uncaught exception, at any time, prints one line and exits 1 after a release
 *   bounded at 2 s (`installFailLoud`).
 * - A required row that is enabled but not active, a required id no layer inserts, or an inactive root Include
 *   prints a `start_failed` diagnostic listing every inactive row, disposes the tree and exits 1. Other inactive
 *   rows are warnings: never silent, and never fatal.
 * - SIGHUP re-reads every layer and applies them with one `entry.update` on the root Include.
 * @returns once the tree is up; the process lives on until a signal or a fatal failure. The exit code is set
 * (and the tree disposed) when startup fails.
 */
export async function serve(args: ServeArgs, installation: Installation, options: ServeOptions = {}): Promise<Context | undefined> {
  const { binName } = installation
  let profile: Profile
  try {
    const location = resolveProfile(args.profile)
    // A named profile is created on first use; a directory must already be a profile (a typo never creates one).
    if (location.named) ensureProfile(location.dir, { nodeModules: nodeModulesOf(installation) })
    else if (!existsSync(join(location.dir, 'package.json'))) throw new ProfileError(`profile ${location.dir}: no package.json there`)
    else prepareProfileDir(location.dir, nodeModulesOf(installation))
    profile = loadProfile(location, { overlays: args.patches, installAnchor: installation.anchor })
  } catch (error) {
    // A profile mistake or a file-system refusal (EACCES, EROFS) is a start failure; anything else is a bug.
    if (!(error instanceof ProfileError) && (error as NodeJS.ErrnoException).code === undefined) throw error
    process.stderr.write(`${binName}: start_failed: ${(error as Error).message}\n`)
    process.exitCode = 1
    return undefined
  }
  const required = [...new Set([...profile.required, ...args.require])]
  // The Include reports patch warnings (a missing id, a name assertion that fails) only through ctx.logger, which
  // has no exporter until a logger row mounts; compose once here so they are never silent.
  const warnPatch = (line: string): void => { process.stderr.write(`${binName}: warning: ${line}\n`) }
  composeEntries(profile.layers, warnPatch)

  const app: { current?: Context } = {}
  let disposal: Promise<void> | undefined
  const dispose = (): Promise<void> => (disposal ??= Promise.resolve(app.current?.fiber.dispose()).then(() => {}))
  const shutdown = createProcessShutdown(dispose, undefined, undefined, options.stopTimeoutMs ?? PROCESS_SHUTDOWN_TIMEOUT_MS)
  // Signals own teardown for the whole startup window: a provider can publish before its siblings mount.
  process.on('SIGTERM', () => { shutdown.interrupt(0) })
  process.on('SIGINT', () => { shutdown.interrupt(130) })
  installFailLoud(binName, process, dispose)

  const home = floorHome()
  const profileContext: ProfileContext = {
    name: profile.name, dir: profile.dir, home, rootPath: profile.rootPath, patchPath: profile.patchPath,
    overlayPaths: profile.overlayPaths, bundles: profile.bundles, required,
  }
  const ctx = new Context()
  app.current = ctx
  ctx.baseUrl = pathToFileURL(profile.dir).href + '/'
  ctx.provide('profileContext', profileContext)
  ctx.provide('agencyHomePath', (...segments: string[]) => join(home, ...segments))
  // `serve` is a server: the process lives as long as the root context, whether or not a row holds a handle.
  ctx.effect(() => {
    const keepAlive = setInterval(() => {}, 1 << 30)
    return () => clearInterval(keepAlive)
  }, 'agency serve keep-alive')
  await ctx.plugin(Loader)
  ctx.loader.builtins['include'] = Include
  ctx.loader.builtins['group'] = Group
  // HMR calls loader.exit() when a framework file changes; the Loader's default is a no-op (cordis-node24 G7).
  ctx.loader.exit = () => {
    process.stderr.write(`${binName}: full reload requested; exiting ${EXIT_RELOAD} for a restart\n`)
    shutdown.interrupt(EXIT_RELOAD)
  }

  const includeConfig = (patches = layerPatches(profile.layers)): Include.Config => ({
    path: pathToFileURL(profile.rootPath).href,
    patches,
  })
  const includeId = await ctx.loader.create({ id: 'include', name: 'cordis:include', config: includeConfig() } as EntryOptions)
  // A row can dispose the whole tree while startup is in flight; the Loader goes with it.
  const loader = ctx.get('loader')
  if (loader === undefined) return ctx
  const rootInclude: Entry = loader.resolve(includeId)
  await loader.await()
  if (ctx.get('loader') === undefined) return ctx

  const result = await auditEntries(ctx, { required, bootstrap: rootInclude })
  if (result.fatal.size > 0) {
    process.stderr.write(startupDiagnostic(binName, result))
    // Dispose, then exit 1 even if a row leaked a handle; bounded like a signal.
    shutdown.interrupt(1)
    return undefined
  }
  process.stderr.write(activationWarnings(binName, result))

  // One queue for every tree change the launcher makes, so a recompose never interleaves with a heal.
  let queue = Promise.resolve()
  const enqueue = (label: string, task: () => Promise<void>): void => {
    queue = queue.then(task).catch((error: unknown) => {
      process.stderr.write(`${binName}: ${label} failed: ${error instanceof Error ? error.message : String(error)}\n`)
    })
  }
  // Recompose (DSH app-boot recompose()): re-read every layer, then one entry.update on the root Include, which
  // reconciles rows by id. A broken layer is reported and the running tree is kept.
  process.on('SIGHUP', () => enqueue('recompose', async () => {
    profile = loadProfile(profile, { overlays: args.patches, installAnchor: installation.anchor })
    composeEntries(profile.layers, warnPatch)
    await rootInclude.update({ config: includeConfig() })
    await ctx.loader.await()
    const after = await auditEntries(ctx, { required, bootstrap: rootInclude })
    process.stderr.write(activationWarnings(binName, after))
    process.stderr.write(`${binName}: recomposed profile ${profile.name}: ${entryStates(ctx).join(' ')}\n`)
  }))
  // HMR heal (cordis-node24 G1): hmr 1.1.0 disposes the old fiber without awaiting it and constructs the new
  // plugin at once, so a service provider collides with itself and ends FAILED. Toggling the row disabled and
  // enabled again mounts a fresh fiber from the re-imported module. A patch-owned row changes in memory only.
  ctx.on('hmr/reload', () => enqueue('hmr heal', async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    await ctx.loader.await()
    for (const entry of [...ctx.loader.entries()]) {
      if (entry.disabled || entry.fiber?.state !== FIBER_FAILED) continue
      process.stderr.write(`${binName}: hmr heal: remounting ${entry.id}\n`)
      await ctx.loader.update(entry.id, { disabled: true })
      await ctx.loader.await()
      await ctx.loader.update(entry.id, { disabled: false })
    }
    await ctx.loader.await()
    const after = await auditEntries(ctx, { required, bootstrap: rootInclude })
    for (const failure of after.inactive) process.stderr.write(`${binName}: warning: after hmr: row ${inactiveLine(failure)}\n`)
  }))
  // The ready line comes last: whoever waits for it (a spec, a unit's health check) may signal at once, and a SIGHUP
  // that arrived before its handler would end the process (the default action) instead of recomposing.
  const active = [...ctx.loader.entries()].filter(entry => entry !== rootInclude && entry.fiber?.state === FIBER_ACTIVE).length
  process.stderr.write(`${binName}: serving profile ${profile.name} (${String(active)} ${active === 1 ? 'row' : 'rows'} active, internals ${ctx.loader.internal ? 'on' : 'off'})\n`)
  return ctx
}

/**
 * The `agency serve` verb: parse, then dump or serve.
 * @returns the exit code for a finished command, or `undefined` while the server runs.
 */
export async function runServe(argv: readonly string[], installation: Installation): Promise<number | undefined> {
  let args: ServeArgs
  try {
    args = parseServeArgs(argv)
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    process.stderr.write(`${installation.binName}: ${error.message}\n${SERVE_USAGE}\n`)
    return 2
  }
  if (args.dumpConfig) return dumpConfig(args, installation)
  await serve(args, installation)
  return undefined
}
