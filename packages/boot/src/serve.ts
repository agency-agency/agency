// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), apps/cli/src/profile-boot.ts
// Ported: runProfile with boot() and mountRootInclude() of app-boot inlined; SIGHUP recompose, hmr heal and loader.exit from the cordis-node24 spike; the profile watch from DSH hmr (F32).
// This repository's: exit 78 for a configuration error, and the end of startup soon after a required row fails.
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import Group from '@deepseek-ai/cordis-plugin-group'
import type {} from '@deepseek-ai/cordis-plugin-hmr'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { type Entry, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { activationWarnings, auditEntries, failedOnConfig, inactiveLine, startupDiagnostic, type AuditResult } from './audit.ts'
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
import { profileInputs, profileWatchFiles, watchConfig } from './watch-config.ts'

// Fiber states (cordis fiber.ts); FiberState is not a runtime export (trap T1).
const FIBER_ACTIVE = 2
const FIBER_FAILED = 3
/** How long startup waits, once a required row failed, for the rest of the tree to settle before it ends anyway. */
const START_FAILED_GRACE_MS = 250

/** Exit code of a full reload request (HMR saw a framework file change): EX_TEMPFAIL, so systemd restarts us. */
export const EXIT_RELOAD = 75

/**
 * Exit code of a startup that failed on its configuration (EX_CONFIG): a required row rejected with an error marked
 * `CONFIG_ERROR`, such as the orchestrator row's `FloorConfigError` for a floor.jsonc it cannot start on.
 * `factory-floor.service` sets `RestartPreventExitStatus=78`, so that start is not retried in a loop.
 */
export const EXIT_CONFIG = 78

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
  /** Recompose when the profile's manifest, patch layer or an overlay changes (`--no-watch` turns it off). */
  watch: boolean
}

/** A command-line mistake: the CLI prints the message and the usage, and exits 2. */
export class UsageError extends Error {
  override name = 'UsageError'
}

export const SERVE_USAGE = 'usage: agency serve --profile <name|dir> [--patch <file>]... [--require <id>]... [--no-watch] [--dump-config]'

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
        watch: { type: 'boolean', default: true },
      },
      strict: true,
      allowPositionals: false,
      allowNegative: true,
    }))
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
  if (values.profile === undefined || values.profile === '') throw new UsageError('--profile is required')
  return { profile: values.profile, patches: values.patch, require: values.require, dumpConfig: values['dump-config'], watch: values.watch }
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
 *   prints a `start_failed` diagnostic listing every inactive row, disposes the tree (bounded like a signal) and exits
 *   1, or {@link EXIT_CONFIG} when a failed required row rejected with a configuration error. Startup does not wait
 *   for the slowest row once a required row has failed: 250 ms later the diagnostic names the rows still starting,
 *   and the exit follows. Other inactive rows are warnings: never silent, and never fatal.
 * - SIGHUP re-reads every layer and applies them with one `entry.update` on the root Include. Unless `--no-watch`,
 *   a change to the profile's manifest bundle list, its `cordis.patch.yml` or an overlay does the same once the
 *   write settles. Recomposes, heals and watch events share one queue, so tree changes never interleave.
 * @returns once the tree is up; the process lives on until a signal or a fatal failure. The exit code is set
 * (and the tree disposed) when startup fails.
 */
export async function serve(args: ServeArgs, installation: Installation, options: ServeOptions = {}): Promise<Context | undefined> {
  const { binName } = installation
  let profile: Profile
  try {
    const location = resolveProfile(args.profile)
    // A named profile is created on first use; a directory must already be a profile (a typo never creates one).
    if (location.named) await ensureProfile(location.dir, { nodeModules: nodeModulesOf(installation) })
    else if (!existsSync(join(location.dir, 'package.json'))) throw new ProfileError(`profile ${location.dir}: no package.json there`)
    else await prepareProfileDir(location.dir, nodeModulesOf(installation))
    profile = loadProfile(location, { overlays: args.patches, installAnchor: installation.anchor })
  } catch (error) {
    // A profile mistake or a file-system refusal (EACCES, EROFS) is a start failure; anything else is a bug.
    if (!(error instanceof ProfileError) && (error as NodeJS.ErrnoException).code === undefined) throw error
    process.stderr.write(`${binName}: start_failed: ${(error as Error).message}\n`)
    process.exitCode = 1
    return undefined
  }
  let required = [...new Set([...profile.required, ...args.require])]
  // What the running tree was composed from; a watch event whose inputs are the same changes nothing.
  const watchFiles = profileWatchFiles(profile)
  let applied = profileInputs(watchFiles)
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

  /** End a failed startup: the diagnostic, then disposal and the exit, even if a row leaked a handle. */
  const failStartup = (result: AuditResult): void => {
    process.stderr.write(startupDiagnostic(binName, result))
    shutdown.interrupt(failedOnConfig(result) ? EXIT_CONFIG : 1)
  }
  // A required row that fails ends startup without waiting for the slowest row: a second floor's commands-socket row fails
  // at once while its store row waits out the 30 s lock. A short grace lets a tree that settles anyway take the audit
  // below, so its diagnostic names every failure; otherwise startup ends here, on the tree as it stands.
  let starting = true
  let grace: ReturnType<typeof setTimeout> | undefined
  const unwatch = ctx.on('internal/status', (fiber) => {
    const id = fiber.entry?.options.id
    if (grace !== undefined || fiber.state !== FIBER_FAILED || id === undefined || !required.includes(id)) return
    grace = setTimeout(() => {
      // A signal's disposal (or a row) may have taken the tree down meanwhile, and the Loader with it: that shutdown owns
      // the exit.
      if (!starting || ctx.get('loader') === undefined) return
      starting = false
      unwatch()
      void auditEntries(ctx, { required, settled: false }).then(failStartup)
    }, START_FAILED_GRACE_MS)
  })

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

  if (!starting) return undefined
  starting = false
  unwatch()
  clearTimeout(grace)
  const result = await auditEntries(ctx, { required, bootstrap: rootInclude })
  if (result.fatal.size > 0) {
    failStartup(result)
    return undefined
  }
  process.stderr.write(activationWarnings(binName, result))

  // One queue for every tree change the launcher makes, so a recompose never interleaves with a heal.
  let queue = Promise.resolve()
  const enqueue = (label: string, task: () => Promise<void>): Promise<void> => {
    queue = queue.then(task).catch((error: unknown) => {
      process.stderr.write(`${binName}: ${label} failed: ${error instanceof Error ? error.message : String(error)}\n`)
    })
    return queue
  }
  // Recompose (DSH app-boot recompose()): re-read every layer, then one entry.update on the root Include, which
  // reconciles rows by id. A broken layer is reported and the running tree is kept. Requests that arrive while one
  // is queued join it (a recompose reads every layer, so one run serves them all); SIGHUP always recomposes, a
  // watch event only when the inputs differ from the ones the tree was composed from.
  let queued: { triggers: Set<string>; force: boolean; done: Promise<void> } | undefined
  const recompose = (trigger: string, force: boolean): Promise<void> => {
    if (queued !== undefined) {
      queued.triggers.add(trigger)
      queued.force ||= force
      return queued.done
    }
    const request: { triggers: Set<string>; force: boolean; done: Promise<void> } = { triggers: new Set([trigger]), force, done: queue }
    queued = request
    request.done = enqueue('recompose', async () => {
      queued = undefined
      // The tree may be going down (a signal, a fatal failure) while this request waited.
      if (ctx.get('loader') === undefined) return
      const inputs = profileInputs(watchFiles)
      if (!request.force && inputs === applied) return
      profile = loadProfile(profile, { overlays: args.patches, installAnchor: installation.anchor })
      composeEntries(profile.layers, warnPatch)
      required = [...new Set([...profile.required, ...args.require])]
      profileContext.bundles = profile.bundles
      profileContext.required = required
      await rootInclude.update({ config: includeConfig() })
      await ctx.loader.await()
      applied = inputs
      const after = await auditEntries(ctx, { required, bootstrap: rootInclude })
      process.stderr.write(activationWarnings(binName, after))
      process.stderr.write(`${binName}: recomposed profile ${profile.name} (${[...request.triggers].join(', ')}): ${entryStates(ctx).join(' ')}\n`)
    })
    return request.done
  }
  process.on('SIGHUP', () => { void recompose('SIGHUP', true) })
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
  // The profile watch (DSH hmr's profile half): a watch that cannot start (an inotify limit, a vanished directory) is a
  // warning, never a start failure; SIGHUP still recomposes.
  if (args.watch) {
    const watched: string[] = []
    for (const file of watchFiles) {
      try {
        const close = await watchConfig(file, () => recompose(`watch ${basename(file)}`, false), (error) => {
          process.stderr.write(`${binName}: warning: profile watch ${file}: ${error.message}\n`)
        })
        ctx.effect(() => close, `agency serve profile watch ${file}`)
        watched.push(basename(file))
      } catch (error) {
        process.stderr.write(`${binName}: warning: not watching ${file} (${error instanceof Error ? error.message : String(error)}); SIGHUP still recomposes\n`)
      }
    }
    if (watched.length > 0) process.stderr.write(`${binName}: watching profile ${profile.name}: ${watched.join(', ')}\n`)
  }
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
