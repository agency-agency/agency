// The launcher's contract: layer composition, the required-row audit, fail-loud exits and signals. The process
// cases spawn bin/agency on temp profiles whose rows name the fixture plugins in ./fixtures/plugins. They bind no
// socket and touch no runtime directory; every path is under a fresh temp dir with AGENCY_FLOOR_HOME inside it.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  composeEntries,
  createProcessShutdown,
  ensureProfile,
  installFailLoud,
  loadProfile,
  prepareProfileDir,
  PROFILE_ROOT_CONFIG,
  ProfileError,
  readPatchFile,
  resolveProfile,
  type FailLoudEvent,
} from '../src/index.ts'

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

  it('creates a missing profile once, rewrites the root on every prepare, and keeps a real node_modules', () => {
    const fx = fixture({})
    const dir = join(fx.home, 'profiles', 'fresh')
    const nodeModules = join(repo, 'packages', 'cli', 'node_modules')
    expect(ensureProfile(dir, { nodeModules })).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).agency.profile.bundles)
      .toEqual(['@factory-floor/bundle-base', '@factory-floor/bundle-web'])
    expect(readlinkSync(join(dir, 'node_modules'))).toBe(nodeModules)
    writeFileSync(join(dir, 'cordis.yml'), '- id: baked\n  name: x\n')
    expect(ensureProfile(dir, { nodeModules, bundles: [] })).toBe(false)
    expect(readFileSync(join(dir, 'cordis.yml'), 'utf8')).toBe(PROFILE_ROOT_CONFIG)
    const own = join(fx.root, 'own')
    mkdirSync(join(own, 'node_modules'), { recursive: true })
    prepareProfileDir(own, nodeModules)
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
      // serves only their logger and timer: the domain rows are switched off by an overlay (a disabled required row warns).
      overlays: { 'spine.patch.yml': ['store', 'hc', 'orchestrator', 'control', 'brain', 'source-direct', 'workflow-engine', 'source-workflow', 'webserver', 'web']
        .map(id => `- id: ${id}\n  disabled: true\n`).join('') },
    })
    const r = run(['serve', '--profile', 'fresh', '--patch', join(fx.root, 'overlays', 'spine.patch.yml')], fx)
    await r.waitFor(READY)
    expect(r.stderr()).toMatch(/serving profile fresh \(2 rows active/)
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
