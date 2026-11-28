// The launcher's contract: layer composition, the required-row audit, fail-loud exits and signals. The process
// cases spawn bin/agency on temp profiles whose rows name the fixture plugins in ./fixtures/plugins. They bind no
// socket and touch no runtime directory; every path is under a fresh temp dir with AGENCY_FLOOR_HOME inside it.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  composeEntries,
  createProcessShutdown,
  ensureProfile,
  installFailLoud,
  loadProfile,
  parseServeArgs,
  prepareProfileDir,
  PROFILE_ROOT_CONFIG,
  profileInputs,
  profileWatchFiles,
  ProfileError,
  readPatchFile,
  resolveProfile,
  runPlugin,
  type FailLoudEvent,
  type PluginIo,
} from '../src/index.ts'

/** What the one writer, @agency/atomic-write, was asked to write: `agency plugin` and the profile files go through it. */
const written = vi.hoisted(() => ({ calls: [] as { path: string; mode: number }[] }))
vi.mock('@agency/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@agency/atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: (async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      written.calls.push({ path: args[0], mode: args[2].mode })
      return actual.writeFileAtomic(...args)
    }) as typeof actual.writeFileAtomic,
  }
})
beforeEach(() => { written.calls.length = 0 })

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../..')
const agency = join(repo, 'bin', 'agency')
const cliAnchor = join(repo, 'packages', 'cli', 'package.json')
const plugin = (file: string) => join(here, 'fixtures', 'plugins', file)

const scratch = mkdtempSync(join(tmpdir(), 'ff-boot-spec-'))
let counter = 0
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

interface Fixture {
  root: string
  profile: string
  home: string
}

interface FixtureSpec {
  bundles?: { name: string; patch: string; required?: string[] }[]
  profilePatch?: string
  overlays?: Record<string, string>
}

/** A temp tree: bundles/<name>/ (manifest + patch), profile/ (manifest + cordis.patch.yml), overlays/, home/. */
function fixture(spec: FixtureSpec): Fixture {
  const root = join(scratch, `case-${++counter}`)
  const profile = join(root, 'profile')
  mkdirSync(profile, { recursive: true })
  for (const bundle of spec.bundles ?? []) {
    const dir = join(root, 'bundles', bundle.name)
    mkdirSync(dir, { recursive: true })
    const manifest = { name: `fixture-${bundle.name}`, type: 'module', agency: { bundle: { patch: './cordis.patch.yml', required: bundle.required ?? [] } } }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    writeFileSync(join(dir, 'cordis.patch.yml'), bundle.patch)
  }
  const bundles = (spec.bundles ?? []).map(b => `../bundles/${b.name}`)
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ private: true, type: 'module', agency: { profile: { bundles } } }))
  if (spec.profilePatch !== undefined) writeFileSync(join(profile, 'cordis.patch.yml'), spec.profilePatch)
  mkdirSync(join(root, 'overlays'))
  for (const [name, text] of Object.entries(spec.overlays ?? {})) writeFileSync(join(root, 'overlays', name), text)
  return { root, profile, home: join(root, 'home') }
}

const PROBE_AND_CONSUMERS = {
  bundles: [
    {
      name: 'a',
      required: ['probe'],
      patch: `- insert:
    - id: probe
      name: ${plugin('probe-service.ts')}
      config: { greeting: from-bundle }
    - id: consumer-a
      name: ${plugin('consumer.ts')}
      config: { label: a, extra: 1 }
`,
    },
    {
      name: 'b',
      patch: `- insert:
    - id: consumer-b
      name: ${plugin('consumer.ts')}
      config: { label: b }
`,
    },
  ],
  profilePatch: `- id: consumer-a
  config: { label: a-profile }
`,
  overlays: {
    'off.patch.yml': `- id: consumer-b
  disabled: true
- id: nope
  config: { label: ghost }
`,
  },
}

interface Run {
  child: ChildProcess
  stderr: () => string
  stdout: () => string
  waitFor: (pattern: RegExp, timeoutMs?: number) => Promise<void>
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null; at: number }>
}

/**
 * Where a spawned `agency` would otherwise find the live floor: the bundles' rows default to ~/.agency/state, the hc core
 * at $XDG_RUNTIME_DIR/herdr-core/default.sock (else /run/user/<uid>), the control socket under the runtime dir. Every
 * one points into the fixture, so no spec here can open a floor database or reach a core outside it.
 */
function isolated(fx: Fixture): Record<string, string> {
  const run = join(fx.root, 'run')
  mkdirSync(run, { recursive: true, mode: 0o700 })
  return {
    HOME: join(fx.root, 'home'), XDG_RUNTIME_DIR: run, XDG_CONFIG_HOME: join(fx.root, 'config'), XDG_STATE_HOME: join(fx.root, 'state'),
    HC_SOCKET: join(run, 'no-core.sock'), AGENCY_FLOOR_SOCKET: join(run, 'control.sock'),
    AGENCY_FLOOR_STATE_DIR: join(fx.root, 'floor-state'), AGENCY_FLOOR_CONFIG: join(fx.root, 'no-floor.jsonc'),
  }
}

function run(args: string[], fx: Fixture, env: Record<string, string> = {}): Run {
  const child = spawn(agency, args, {
    cwd: fx.root,
    env: { PATH: process.env['PATH'] ?? '', AGENCY_NODE: process.execPath, AGENCY_FLOOR_HOME: fx.home, ...isolated(fx), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let err = ''
  let out = ''
  const waiters = new Set<() => void>()
  child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString(); for (const w of waiters) w() })
  child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString() })
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null; at: number }>((done) => {
    child.on('exit', (code, signal) => { done({ code, signal, at: Date.now() }); for (const w of waiters) w() })
  })
  const waitFor = (pattern: RegExp, timeoutMs = 15_000) => new Promise<void>((done, fail) => {
    const check = () => {
      // A process a signal ended has exitCode null and signalCode set: either way it is gone and the pattern cannot come.
      if (pattern.test(err)) { cleanup(); done() } else if (child.exitCode !== null || child.signalCode !== null) {
        cleanup(); fail(new Error(`exited ${child.exitCode ?? child.signalCode} before ${pattern}:\n${err}`))
      }
    }
    const timer = setTimeout(() => { cleanup(); fail(new Error(`timed out waiting for ${pattern}:\n${err}`)) }, timeoutMs)
    const cleanup = () => { clearTimeout(timer); waiters.delete(check) }
    waiters.add(check)
    check()
  })
  return { child, stderr: () => err, stdout: () => out, waitFor, exit }
}

const READY = /agency: serving profile /

describe('patch files', () => {
  it('parses a list with !!js, anchors path names beside the file, and keeps package names', () => {
    const fx = fixture({})
    const file = join(fx.root, 'overlays', 'x.patch.yml')
    writeFileSync(file, `- insert:
    - id: rel
      name: ./plugins/x.ts
      config: { when: !!js process.env.X }
    - id: pkg
      name: '@factory-floor/store'
`)
    const [patch] = readPatchFile(file)
    expect(patch!.insert![0]!.name).toBe(pathToFileURL(join(fx.root, 'overlays', 'plugins', 'x.ts')).href)
    expect(patch!.insert![0]!.config).toEqual({ when: { __jsExpr: 'process.env.X' } })
    expect(patch!.insert![1]!.name).toBe('@factory-floor/store')
  })

  it('refuses an empty layer that is not [], a row without an id, and an id with a colon', () => {
    const fx = fixture({})
    const file = join(fx.root, 'overlays', 'bad.patch.yml')
    writeFileSync(file, '# only a comment\n')
    expect(() => readPatchFile(file)).toThrow(/must be a YAML list \(write \[\] for an empty layer\)/)
    writeFileSync(file, '- insert:\n    - name: some-plugin\n')
    expect(() => readPatchFile(file)).toThrow(/has no id; every row needs a stable id/)
    writeFileSync(file, '- insert:\n    - id: a:b\n      name: some-plugin\n')
    expect(() => readPatchFile(file)).toThrow(/contains ':'/)
    writeFileSync(file, '[]\n')
    expect(readPatchFile(file)).toEqual([])
  })
})

describe('profile composition', () => {
  it('applies bundles, then the profile layer, then overlays; config replaces wholesale; a missing id warns', () => {
    const fx = fixture(PROBE_AND_CONSUMERS)
    const profile = loadProfile({ name: 'p', dir: fx.profile }, { overlays: [join(fx.root, 'overlays', 'off.patch.yml')], installAnchor: cliAnchor })
    expect(profile.layers.map(l => l.source)).toEqual(['bundle ../bundles/a', 'bundle ../bundles/b', 'profile', 'overlay'])
    expect(profile.required).toEqual(['probe'])
    const warnings: string[] = []
    const rows = composeEntries(profile.layers, line => warnings.push(line))
    expect(rows.map(r => r.id)).toEqual(['probe', 'consumer-a', 'consumer-b'])
    expect(rows[1]!.config).toEqual({ label: 'a-profile' })
    expect(rows[2]!.disabled).toBe(true)
    expect(warnings).toEqual(['patch: entry nope not found'])
  })

  it('fails loud on a missing manifest, an unresolvable bundle, a bundle without a patch, or a missing overlay', () => {
    const fx = fixture({})
    expect(() => loadProfile({ name: 'x', dir: join(fx.root, 'nowhere') }, { installAnchor: cliAnchor })).toThrow(/no package\.json/)
    writeFileSync(join(fx.profile, 'package.json'), JSON.stringify({ agency: { profile: { bundles: ['@factory-floor/no-such-bundle'] } } }))
    expect(() => loadProfile({ name: 'p', dir: fx.profile }, { installAnchor: cliAnchor })).toThrow(/cannot be resolved/)
    mkdirSync(join(fx.root, 'bundles', 'empty'), { recursive: true })
    writeFileSync(join(fx.root, 'bundles', 'empty', 'package.json'), JSON.stringify({ agency: { bundle: {} } }))
    writeFileSync(join(fx.profile, 'package.json'), JSON.stringify({ agency: { profile: { bundles: ['../bundles/empty'] } } }))
    expect(() => loadProfile({ name: 'p', dir: fx.profile }, { installAnchor: cliAnchor })).toThrow(/declares no agency\.bundle\.patch/)
    writeFileSync(join(fx.profile, 'package.json'), JSON.stringify({ agency: { profile: { bundles: [] } } }))
    expect(() => loadProfile({ name: 'p', dir: fx.profile }, { overlays: [join(fx.root, 'missing.yml')], installAnchor: cliAnchor }))
      .toThrow(ProfileError)
  })

  it('resolves the workspace bundles from the CLI installation', () => {
    const fx = fixture({})
    writeFileSync(join(fx.profile, 'package.json'), JSON.stringify({ agency: { profile: { bundles: ['@factory-floor/bundle-base', '@factory-floor/bundle-web'] } } }))
    const profile = loadProfile({ name: 'p', dir: fx.profile }, { installAnchor: cliAnchor })
    expect(profile.layers.map(l => l.file)).toEqual([
      join(repo, 'packages', 'bundle-base', 'cordis.patch.yml'),
      join(repo, 'packages', 'bundle-web', 'cordis.patch.yml'),
      join(fx.profile, 'cordis.patch.yml'),
    ])
  })

  it('reads a bare --profile as a name under the home and anything with a slash as a directory', () => {
    expect(resolveProfile('floor', '/h')).toEqual({ name: 'floor', dir: '/h/profiles/floor', named: true })
    expect(resolveProfile('./some/dir', '/h')).toMatchObject({ name: 'dir', named: false })
    expect(() => resolveProfile('bad name', '/h')).toThrow(ProfileError)
  })

  it('creates a missing profile once, rewrites the root on every prepare, and keeps a real node_modules', async () => {
    const fx = fixture({})
    const dir = join(fx.home, 'profiles', 'fresh')
    const nodeModules = join(repo, 'packages', 'cli', 'node_modules')
    expect(await ensureProfile(dir, { nodeModules })).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).agency.profile.bundles)
      .toEqual(['@agency/bundle-core', '@factory-floor/bundle-base', '@factory-floor/bundle-chat'])
    expect(readlinkSync(join(dir, 'node_modules'))).toBe(nodeModules)
    // The new patch file and the root go through the one atomic writer, 0600, so a watcher never reads half of either.
    expect(written.calls).toEqual([{ path: join(dir, 'cordis.patch.yml'), mode: 0o600 }, { path: join(dir, 'cordis.yml'), mode: 0o600 }])
    expect(lstatSync(join(dir, 'cordis.patch.yml')).mode & 0o777).toBe(0o600)
    writeFileSync(join(dir, 'cordis.yml'), '- id: baked\n  name: x\n')
    written.calls.length = 0
    expect(await ensureProfile(dir, { nodeModules, bundles: [] })).toBe(false)
    expect(readFileSync(join(dir, 'cordis.yml'), 'utf8')).toBe(PROFILE_ROOT_CONFIG)
    // An existing patch file is kept; the root is rewritten on every prepare.
    expect(written.calls).toEqual([{ path: join(dir, 'cordis.yml'), mode: 0o600 }])
    const own = join(fx.root, 'own')
    mkdirSync(join(own, 'node_modules'), { recursive: true })
    await prepareProfileDir(own, nodeModules)
    expect(lstatSync(join(own, 'node_modules')).isDirectory()).toBe(true)
  })
})

describe('process guards', () => {
  it('fail-loud prints one labelled line, awaits the release, exits 1, and reports only the first failure', async () => {
    const handlers = new Map<FailLoudEvent, (err: unknown) => void>()
    const lines: string[] = []
    let released = 0
    const exited = new Promise<number>((done) => {
      installFailLoud('agency', {
        on: (event, handler) => handlers.set(event, handler),
        off: (event) => handlers.delete(event),
        stderr: { write: (chunk: string) => lines.push(chunk) },
        exit: done,
      }, async () => { released++ })
    })
    handlers.get('unhandledRejection')!(new Error('first'))
    handlers.get('uncaughtException')!(new Error('second'))
    expect(await exited).toBe(1)
    expect(released).toBe(1)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^agency: fatal load failure: Error: first/)
  })

  it('a signal disposes then exits with its code; a second signal exits at once', async () => {
    const exits: number[] = []
    let finish!: () => void
    const shutdown = createProcessShutdown(() => new Promise<void>(done => { finish = done }), code => exits.push(code), () => {}, 5_000)
    shutdown.interrupt(0)
    await Promise.resolve()
    shutdown.interrupt(130)
    expect(exits).toEqual([130])
    finish()
  })
})

describe('agency serve (spawned)', () => {
  it('boots the composed tree, then SIGTERM disposes every row and exits 0 within 3 s', async () => {
    const fx = fixture(PROBE_AND_CONSUMERS)
    const r = run(['serve', '--profile', fx.profile, '--patch', 'overlays/off.patch.yml'], fx)
    await r.waitFor(READY)
    const err = r.stderr()
    expect(err).toContain('PROBE service up greeting=from-bundle')
    expect(err).toContain('PROBE consumer label=a-profile greeting=from-bundle config={"label":"a-profile"}')
    expect(err).not.toContain('label=b')
    expect(err).toContain('agency: warning: patch: entry nope not found')
    expect(err).toMatch(/serving profile profile \(2 rows active, internals on\)/)
    const sent = Date.now()
    r.child.kill('SIGTERM')
    const { code, at } = await r.exit
    expect(code).toBe(0)
    expect(at - sent).toBeLessThan(3_000)
    expect(r.stderr()).toContain('PROBE consumer cleanup label=a-profile')
    expect(r.stderr()).toContain('PROBE service down')
  }, 30_000)

  it('exits 1 with start_failed when an enabled required row does not activate, listing every inactive row', async () => {
    const fx = fixture({
      bundles: [{
        name: 'a',
        required: ['probe', 'broken'],
        patch: `- insert:
    - id: probe
      name: ${plugin('probe-service.ts')}
    - id: broken
      name: ${plugin('throws.ts')}
    - id: importer
      name: ${plugin('import-fails.ts')}
`,
      }],
    })
    const r = run(['serve', '--profile', fx.profile], fx)
    const { code } = await r.exit
    const err = r.stderr()
    expect(code).toBe(1)
    expect(err).toContain('agency: start_failed: 1 required row did not activate')
    expect(err).toContain('broken (required)')
    expect(err).toContain('fixture apply failed on purpose')
    expect(err).toMatch(/importer \(file:.*import-fails\.ts\)/)
    expect(err).toContain('fixture import failed on purpose')
    expect(err).toContain('PROBE service down')
    expect(err).not.toMatch(READY)
  }, 30_000)

  it('exits 78 when a required row rejects with the floor\'s FloorConfigError, and only warns when that row is optional', async () => {
    const bundle = (required: string[]) => ({
      name: 'a',
      required,
      patch: `- insert:
    - id: probe
      name: ${plugin('probe-service.ts')}
    - id: configured
      name: ${plugin('config-error.ts')}
`,
    })
    const fx = fixture({ bundles: [bundle(['probe', 'configured'])] })
    const required = run(['serve', '--profile', fx.profile], fx)
    expect((await required.exit).code).toBe(78)
    expect(required.stderr()).toContain('agency: start_failed: 1 required row did not activate')
    expect(required.stderr()).toContain('fixture config refused on purpose')
    const optional = fixture({ bundles: [bundle(['probe'])] })
    const kept = run(['serve', '--profile', optional.profile], optional)
    await kept.waitFor(READY)
    expect(kept.stderr()).toContain('agency: warning: row configured')
    kept.child.kill('SIGINT')
    expect((await kept.exit).code).toBe(130)
  }, 30_000)

  // A required row that fails at once beside one whose start takes 25 s and holds the disposal as long (the store's lock wait).
  const SLOW_AND_FAILING: FixtureSpec = {
    bundles: [{
      name: 'a',
      required: ['slow', 'failing'],
      patch: `- insert:
    - id: slow
      name: ${plugin('slow.ts')}
    - id: failing
      name: ${plugin('failing-service.ts')}
`,
    }],
  }

  it('ends startup soon after a required row fails, naming a slower required row as still starting, without waiting for it', async () => {
    const fx = fixture(SLOW_AND_FAILING)
    const started = Date.now()
    const r = run(['serve', '--profile', fx.profile], fx)
    const { code } = await r.exit
    expect(code).toBe(1)
    // Not the slow row's 25 s. Its apply holds the disposal too, so the launcher's 5 s disposal bound ends the process.
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(r.stderr()).toContain('agency: start_failed: 2 required rows did not activate')
    expect(r.stderr()).toContain('fixture service init failed on purpose')
    expect(r.stderr()).toMatch(/ slow \(required\) \([^)]*slow\.ts\)\n {4}still starting when startup ended\n/)
  }, 30_000)

  it('leaves the exit to a signal that arrives within that grace: SIGTERM exits 0, with no start_failed', async () => {
    const fx = fixture(SLOW_AND_FAILING)
    const r = run(['serve', '--profile', fx.profile], fx)
    await r.waitFor(/fixture service init failing/)
    r.child.kill('SIGTERM')
    expect((await r.exit).code).toBe(0)
    expect(r.stderr()).not.toContain('start_failed')
  }, 30_000)

  it('warns about every inactive optional row (failed import, failed apply, pending service) and keeps serving; SIGINT exits 130', async () => {
    const fx = fixture({
      bundles: [{
        name: 'a',
        patch: `- insert:
    - id: probe
      name: ${plugin('probe-service.ts')}
      disabled: true
    - id: waiting
      name: ${plugin('consumer.ts')}
    - id: importer
      name: ${plugin('import-fails.ts')}
    - id: echo
      name: ${plugin('echo.ts')}
    - id: thrower
      name: ${plugin('throws.ts')}
`,
      }],
    })
    const r = run(['serve', '--profile', fx.profile], fx)
    await r.waitFor(READY)
    const err = r.stderr()
    expect(err).toMatch(/agency: warning: row thrower \(file:.*\): Error: fixture apply failed on purpose/)
    expect(err).toMatch(/agency: warning: row importer \(file:.*\): failed to import: Error: fixture import failed on purpose/)
    expect(err).toMatch(/agency: warning: row waiting \(file:.*\): pending \(waiting for service: probe\)/)
    expect(err).toContain('(1 row active')
    r.child.kill('SIGINT')
    expect((await r.exit).code).toBe(130)
  }, 30_000)

  it('exits 1 when a required id is absent from the tree (from a bundle or --require)', async () => {
    const fx = fixture({ bundles: [{ name: 'a', required: ['ghost'], patch: '[]\n' }] })
    const r = run(['serve', '--profile', fx.profile, '--require', 'phantom'], fx)
    const { code } = await r.exit
    expect(code).toBe(1)
    expect(r.stderr()).toContain('start_failed: 2 required rows did not activate')
    expect(r.stderr()).toContain('ghost (required) ((no row))')
    expect(r.stderr()).toContain('required, but no layer inserts this row')
    expect(r.stderr()).toContain('phantom (required)')
  }, 30_000)

  it('evaluates !!js against the row context with profileContext and agencyHomePath provided', async () => {
    const fx = fixture({
      bundles: [{
        name: 'a',
        patch: `- insert:
    - id: echo
      name: ${plugin('echo.ts')}
      config:
        home: !!js agencyHomePath('state', 'x')
        profile: !!js ctx.get('profileContext').name
        env: !!js process.env.FIXTURE_VALUE
`,
      }],
    })
    const r = run(['serve', '--profile', fx.profile], fx, { FIXTURE_VALUE: 'from-env' })
    await r.waitFor(READY)
    expect(r.stderr()).toContain(`PROBE echo config=${JSON.stringify({ home: join(fx.home, 'state', 'x'), profile: 'profile', env: 'from-env' })}`)
    r.child.kill('SIGTERM')
    expect((await r.exit).code).toBe(0)
  }, 30_000)

  it('turns a rejection after boot into one fatal line and exit 1', async () => {
    const fx = fixture({
      bundles: [{ name: 'a', patch: `- insert:\n    - id: late\n      name: ${plugin('rejects-later.ts')}\n` }],
    })
    const r = run(['serve', '--profile', fx.profile], fx)
    await r.waitFor(READY)
    const { code } = await r.exit
    expect(code).toBe(1)
    expect(r.stderr()).toMatch(/agency: fatal load failure: Error: fixture late rejection/)
  }, 30_000)

  it('recomposes on SIGHUP: an edited profile layer remounts only the changed row', async () => {
    const fx = fixture(PROBE_AND_CONSUMERS)
    const r = run(['serve', '--profile', fx.profile], fx)
    await r.waitFor(READY)
    writeFileSync(join(fx.profile, 'cordis.patch.yml'), '- id: consumer-a\n  config: { label: a-hup }\n')
    r.child.kill('SIGHUP')
    // The recompose re-reads every layer and reconciles the tree; under a loaded host (load 13 on 8 cores) it took
    // longer than the 15 s default once, so it gets the spec's own budget.
    await r.waitFor(/recomposed profile profile/, 25_000)
    const err = r.stderr()
    expect(err).toContain('PROBE consumer cleanup label=a-profile')
    expect(err).toContain('PROBE consumer label=a-hup')
    expect(err.match(/PROBE service up/g)).toHaveLength(1)
    expect(err.match(/PROBE consumer label=b /g)).toHaveLength(1)
    r.child.kill('SIGTERM')
    expect((await r.exit).code).toBe(0)
  }, 30_000)

  it('--dump-config prints every composed row with an id as JSON and writes nothing', async () => {
    const fx = fixture({
      bundles: [{
        name: 'a',
        patch: `- insert:\n    - id: echo\n      name: ${plugin('echo.ts')}\n      config: { home: !!js agencyHomePath('x') }\n`,
      }],
      profilePatch: '- insert:\n    - id: second\n      name: \'@factory-floor/store\'\n      disabled: true\n',
    })
    const a = run(['serve', '--profile', fx.profile, '--dump-config'], fx)
    expect((await a.exit).code).toBe(0)
    const rows = JSON.parse(a.stdout()) as { id: string; config?: unknown }[]
    expect(rows.map(row => row.id)).toEqual(['echo', 'second'])
    expect(rows[0]!.config).toEqual({ home: { __jsExpr: "agencyHomePath('x')" } })
    const b = run(['--dump-config', '--profile', fx.profile], fx)
    expect((await b.exit).code).toBe(0)
    expect(b.stdout()).toBe(a.stdout())
    expect(existsSync(join(fx.profile, 'cordis.yml'))).toBe(false)
    expect(existsSync(join(fx.profile, 'node_modules'))).toBe(false)
  }, 30_000)

  it('creates a named profile under AGENCY_FLOOR_HOME with the default bundles and serves it', async () => {
    const fx = fixture({
      // The default bundles hold the whole floor; booting it is a runtime spec's job (packages/service), so this one
      // serves the core's rows only: the floor's domain rows are switched off by an overlay (a disabled required row warns).
      overlays: { 'spine.patch.yml': ['store', 'hc', 'orchestrator', 'control', 'standing', 'source-direct', 'workflow-engine', 'source-workflow', 'webserver', 'web']
        .map(id => `- id: ${id}\n  disabled: true\n`).join('') },
    })
    const r = run(['serve', '--profile', 'fresh', '--patch', join(fx.root, 'overlays', 'spine.patch.yml')], fx)
    await r.waitFor(READY)
    expect(r.stderr()).toMatch(/serving profile fresh \(10 rows active/)
    const dir = join(fx.home, 'profiles', 'fresh')
    expect(readFileSync(join(dir, 'cordis.yml'), 'utf8')).toBe(PROFILE_ROOT_CONFIG)
    expect(existsSync(join(dir, 'cordis.patch.yml'))).toBe(true)
    expect(readlinkSync(join(dir, 'node_modules'))).toBe(join(repo, 'packages', 'cli', 'node_modules'))
    r.child.kill('SIGTERM')
    expect((await r.exit).code).toBe(0)
  }, 30_000)

  it('refuses a missing --profile with usage and exit 2, and a missing profile directory with exit 1', async () => {
    const fx = fixture({})
    const a = run(['serve'], fx)
    expect((await a.exit).code).toBe(2)
    expect(a.stderr()).toContain('--profile is required')
    const b = run(['serve', '--profile', './no/such/dir'], fx)
    expect((await b.exit).code).toBe(1)
    expect(b.stderr()).toMatch(/start_failed: profile .*no\/such\/dir: no package\.json there/)
    expect(existsSync(join(fx.root, 'no'))).toBe(false)
  }, 30_000)
})

// F32: the profile watch (a serving tree recomposes when its manifest bundle list, patch layer or an overlay changes)
// and `agency plugin`, which edits the bundle list. The watch waits for a write to settle (chokidar awaitWriteFinish,
// 2 s), so each recompose here takes a few seconds.
describe('profile watch and agency plugin', () => {
  const B_BUNDLE = {
    name: 'b',
    patch: `- insert:\n    - id: consumer-b\n      name: ${plugin('consumer.ts')}\n      config: { label: b }\n`,
  }
  const installation = { anchor: cliAnchor, nodeModules: join(repo, 'packages', 'cli', 'node_modules'), binName: 'agency' }
  const io = (cwd: string, pnpm: PluginIo['pnpm'] = () => { throw new Error('pnpm must not run') }) => {
    const out: string[] = []
    const err: string[] = []
    return { out, err, io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line), cwd, pnpm } satisfies PluginIo }
  }
  const bundlesOf = (dir: string): string[] =>
    (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { agency: { profile: { bundles: string[] } } }).agency.profile.bundles

  it('parses --no-watch; the inputs change with the bundle list and the layers, not with other manifest fields', () => {
    expect(parseServeArgs(['--profile', 'p']).watch).toBe(true)
    expect(parseServeArgs(['--profile', 'p', '--no-watch']).watch).toBe(false)
    const fx = fixture(PROBE_AND_CONSUMERS)
    const overlay = join(fx.root, 'overlays', 'off.patch.yml')
    const files = profileWatchFiles({ dir: fx.profile, patchPath: join(fx.profile, 'cordis.patch.yml'), overlayPaths: [overlay, overlay] })
    expect(files).toEqual([join(fx.profile, 'package.json'), join(fx.profile, 'cordis.patch.yml'), overlay])
    const first = profileInputs(files)
    const manifest = JSON.parse(readFileSync(files[0]!, 'utf8')) as Record<string, unknown>
    writeFileSync(files[0]!, JSON.stringify({ ...manifest, dependencies: { 'some-dep': '1.0.0' } }))
    expect(profileInputs(files)).toBe(first)
    writeFileSync(files[1]!, '- id: consumer-a\n  config: { label: other }\n')
    expect(profileInputs(files)).not.toBe(first)
  })

  it('recomposes a serving profile when its patch layer changes, with no signal; a rewrite of the same text does nothing', async () => {
    const fx = fixture(PROBE_AND_CONSUMERS)
    const r = run(['serve', '--profile', fx.profile], fx)
    await r.waitFor(READY)
    expect(r.stderr()).toContain('agency: watching profile profile: package.json, cordis.patch.yml')
    writeFileSync(join(fx.profile, 'cordis.patch.yml'), '- id: consumer-a\n  config: { label: a-watch }\n')
    await r.waitFor(/recomposed profile profile \(watch cordis\.patch\.yml\)/, 25_000)
    let err = r.stderr()
    expect(err).toContain('PROBE consumer cleanup label=a-profile')
    expect(err).toContain('PROBE consumer label=a-watch')
    expect(err.match(/PROBE service up/g)).toHaveLength(1)
    expect(err.match(/PROBE consumer label=b /g)).toHaveLength(1)
    writeFileSync(join(fx.profile, 'cordis.patch.yml'), '- id: consumer-a\n  config: { label: a-watch }\n')
    await new Promise(done => setTimeout(done, 3500))
    err = r.stderr()
    expect(err.match(/recomposed profile/g)).toHaveLength(1)
    r.child.kill('SIGTERM')
    expect((await r.exit).code).toBe(0)
  }, 45_000)

  it('agency plugin add and remove edit the bundle list, and the serving floor mounts and drops the bundle rows', async () => {
    const fx = fixture({ ...PROBE_AND_CONSUMERS, bundles: [PROBE_AND_CONSUMERS.bundles[0]!], overlays: {} })
    mkdirSync(join(fx.root, 'bundles', 'b'), { recursive: true })
    writeFileSync(join(fx.root, 'bundles', 'b', 'package.json'), JSON.stringify({ name: 'fixture-b', type: 'module', agency: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(fx.root, 'bundles', 'b', 'cordis.patch.yml'), B_BUNDLE.patch)
    const r = run(['serve', '--profile', fx.profile], fx)
    await r.waitFor(READY)
    expect(r.stderr()).not.toContain('PROBE consumer label=b')
    const add = run(['plugin', '--profile', fx.profile, 'add', './bundles/b'], fx)
    expect((await add.exit).code).toBe(0)
    expect(add.stdout()).toContain('rows added: consumer-b')
    expect(bundlesOf(fx.profile)).toEqual(['../bundles/a', join(fx.root, 'bundles', 'b')])
    await r.waitFor(/recomposed profile profile \(watch package\.json\)/, 25_000)
    expect(r.stderr()).toContain('PROBE consumer label=b ')
    const ls = run(['plugin', '--profile', fx.profile], fx)
    expect((await ls.exit).code).toBe(0)
    expect(ls.stdout()).toContain('rows: probe consumer-a consumer-b')
    const remove = run(['plugin', '--profile', fx.profile, 'remove', join(fx.root, 'bundles', 'b')], fx)
    expect((await remove.exit).code).toBe(0)
    expect(remove.stdout()).toContain('rows removed: consumer-b')
    expect(bundlesOf(fx.profile)).toEqual(['../bundles/a'])
    await r.waitFor(/PROBE consumer cleanup label=b/, 25_000)
    expect(r.stderr().match(/PROBE service up/g)).toHaveLength(1)
    r.child.kill('SIGTERM')
    expect((await r.exit).code).toBe(0)
  }, 60_000)

  it('reads ~/ in a bundle path against the home, for add and for remove', async () => {
    const fx = fixture({ ...PROBE_AND_CONSUMERS, bundles: [PROBE_AND_CONSUMERS.bundles[0]!], overlays: {} })
    const bundle = join(fx.root, 'home', 'bundles', 'b')
    mkdirSync(bundle, { recursive: true })
    writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'fixture-b', type: 'module', agency: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(bundle, 'cordis.patch.yml'), B_BUNDLE.patch)
    const add = run(['plugin', '--profile', fx.profile, 'add', '~/bundles/b'], fx)
    expect((await add.exit).code).toBe(0)
    expect(bundlesOf(fx.profile)).toEqual(['../bundles/a', bundle])
    const remove = run(['plugin', '--profile', fx.profile, 'remove', '~/bundles/b'], fx)
    expect((await remove.exit).code).toBe(0)
    expect(bundlesOf(fx.profile)).toEqual(['../bundles/a'])
  }, 30_000)

  it('adds an installed bundle by name with no install, and refuses what would need pnpm in a linked profile', async () => {
    const fx = fixture({})
    await prepareProfileDir(fx.profile, installation.nodeModules)
    const a = io(fx.root)
    expect(await runPlugin(['--profile', fx.profile, 'add', '@factory-floor/bundle-web'], installation, a.io)).toBe(0)
    expect(bundlesOf(fx.profile)).toEqual(['@factory-floor/bundle-web'])
    expect(a.out).toContain('rows added: webserver, web')
    const again = io(fx.root)
    expect(await runPlugin(['--profile', fx.profile, 'add', '@factory-floor/bundle-web'], installation, again.io)).toBe(0)
    expect(again.err.join('\n')).toContain('@factory-floor/bundle-web is already listed')
    const before = readFileSync(join(fx.profile, 'package.json'), 'utf8')
    for (const spec of ['@someone/not-installed', 'left-pad@1.3.0', 'github:someone/bundle']) {
      const b = io(fx.root)
      expect(await runPlugin(['--profile', fx.profile, 'add', spec], installation, b.io)).toBe(1)
      expect(b.err.join('\n')).toMatch(/pnpm runs only in a profile that owns its node_modules \(this one links to the installation's/)
    }
    expect(readFileSync(join(fx.profile, 'package.json'), 'utf8')).toBe(before)
    const c = io(fx.root)
    expect(await runPlugin(['--profile', fx.profile, 'remove', '@factory-floor/bundle-base'], installation, c.io)).toBe(3)
    expect(c.err.join('\n')).toContain('lists no bundle @factory-floor/bundle-base')
    for (const argv of [['add', 'x'], ['--profile', fx.profile, 'add'], ['--profile', fx.profile, 'frob'], ['--profile', fx.profile, '--bogus']]) {
      expect(await runPlugin(argv, installation, io(fx.root).io)).toBe(2)
    }
    expect(readFileSync(join(fx.profile, 'package.json'), 'utf8')).toBe(before)
  })

  it('writes the new bundle list through the one atomic writer, 0600, and leaves no temp file beside it', async () => {
    const fx = fixture({})
    await prepareProfileDir(fx.profile, installation.nodeModules)
    written.calls.length = 0
    expect(await runPlugin(['--profile', fx.profile, 'add', '@factory-floor/bundle-web'], installation, io(fx.root).io)).toBe(0)
    expect(written.calls).toEqual([{ path: join(fx.profile, 'package.json'), mode: 0o600 }])
    expect(lstatSync(join(fx.profile, 'package.json')).mode & 0o777).toBe(0o600)
    expect(readdirSync(fx.profile).filter(name => name.endsWith('.tmp') || name.includes('agency-plugin-'))).toEqual([])
  })

  it('refuses a bundle list that does not compose, and writes nothing', async () => {
    const fx = fixture({})
    mkdirSync(join(fx.root, 'broken'))
    writeFileSync(join(fx.root, 'broken', 'package.json'), JSON.stringify({ name: 'broken', agency: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(fx.root, 'broken', 'cordis.patch.yml'), '- insert:\n    - name: no-id\n')
    const before = readFileSync(join(fx.profile, 'package.json'), 'utf8')
    const a = io(fx.root)
    expect(await runPlugin(['--profile', fx.profile, 'add', './broken'], installation, a.io)).toBe(1)
    expect(a.err.join('\n')).toMatch(/does not compose, so it was not written: .*has no id/)
    const b = io(fx.root)
    expect(await runPlugin(['--profile', fx.profile, 'add', './overlays'], installation, b.io)).toBe(1)
    expect(b.err.join('\n')).toMatch(/no package\.json at/)
    expect(readFileSync(join(fx.profile, 'package.json'), 'utf8')).toBe(before)
  })

  it('in a profile that owns its node_modules, runs pnpm add there and lists each new dependency that declares a bundle', async () => {
    const fx = fixture({})
    mkdirSync(join(fx.profile, 'node_modules'))
    const calls: { args: readonly string[]; cwd: string }[] = []
    // A stand-in for pnpm: it records the call, installs two packages and lists them as dependencies.
    const pnpm: PluginIo['pnpm'] = (args, cwd) => {
      calls.push({ args, cwd })
      const install = (name: string, manifest: Record<string, unknown>) => {
        mkdirSync(join(cwd, 'node_modules', name), { recursive: true })
        writeFileSync(join(cwd, 'node_modules', name, 'package.json'), JSON.stringify({ name, exports: { './package.json': './package.json' }, ...manifest }))
      }
      install('agency-bundle-x', { agency: { bundle: { patch: './cordis.patch.yml' } } })
      writeFileSync(join(cwd, 'node_modules', 'agency-bundle-x', 'cordis.patch.yml'), `- insert:\n    - id: echo-x\n      name: ${plugin('echo.ts')}\n`)
      install('plain-dep', {})
      const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as Record<string, unknown>
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ ...manifest, dependencies: { 'agency-bundle-x': '1.0.0', 'plain-dep': '2.0.0' } }))
      return 0
    }
    const a = io(join(fx.root, 'overlays'), pnpm)
    expect(await runPlugin(['--profile', fx.profile, 'add', 'agency-bundle-x@1.0.0', 'file:../bundles/x'], installation, a.io)).toBe(0)
    expect(calls).toEqual([{ args: ['add', 'agency-bundle-x@1.0.0', `file:${join(fx.root, 'bundles', 'x')}`], cwd: fx.profile }])
    expect(bundlesOf(fx.profile)).toEqual(['agency-bundle-x'])
    expect(a.out).toContain('rows added: echo-x')
    expect(a.err.join('\n')).toContain('plain-dep declares no agency.bundle; installed as a plain dependency')
    const removed: (readonly string[])[] = []
    const b = io(fx.root, (args) => { removed.push(args); return 0 })
    expect(await runPlugin(['--profile', fx.profile, 'remove', 'agency-bundle-x'], installation, b.io)).toBe(0)
    expect(bundlesOf(fx.profile)).toEqual([])
    expect(removed).toEqual([['remove', 'agency-bundle-x']])
  })
})
