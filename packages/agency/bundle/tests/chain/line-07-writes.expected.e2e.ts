// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/cli/tests/profile-initialization.spec.ts (what a start writes into a scratch home) and packages/boot/hmr/tests/package-manifest-temporary.spec.ts
// (here, agency's own: a start that leaves the temporary folder empty).
// Proof line 7 (README.md, "What is proved"): everything the core writes is inside its home, `~/.agency/core` by default; nothing is written elsewhere in `~/.agency` or into the checkouts.
// The one exception is the socket and its lock, in the runtime folder (packages/agency/rpc's path rule). pnpm's own store, cache and state stay where pnpm puts them, as with dsh.
// The run: a start, an install by path, a root and a source edit, a settings change, off, on, remove, a Git install, an update and a remove, then a stop.
// The Git package is third-party, so its install and update are each asked twice (`approved` of ../helper.ts); agency's index is a stand-in, set with the settings verb, and the sandbox's
// `~/.gitconfig` that reaches the repository is written before the first snapshot: it is the suite's input, not the core's write.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { indexDocument, serveIndex } from '../../../store-verbs/tests/stand-in.ts'
import { agency, alive, approved, checkout, fixtures, overlayPath, pause, QUIET, routeGit, sandbox, snapshot, startCore, stopCore, until, useIndex, verb, written, type Core } from '../helper.ts'

const box = sandbox()
Object.assign(box.env, { GIT_CONFIG_NOSYSTEM: '1' })
const origin = 'git+ssh://git@git.example.invalid/acme/addon.git'
const repository = join(box.work, 'repository')
routeGit(box, { [origin]: repository, [origin.replace('git+', '')]: repository })

/** What the product may write outside the core's home: the socket and its lock, and pnpm's own store, cache and state (and the compile cache of the Node pnpm runs on). */
const ALLOWED = [
  // The folder that holds the core's home by default, `~/.agency`; the next test says it holds nothing else.
  /^home\/\.agency$/,
  /^run\/agency-core(\/|$)/,
  /^data\/pnpm(\/|$)/, /^cache\/pnpm(\/|$)/, /^state\/pnpm(\/|$)/,
  /^tmp\/node-compile-cache(\/|$)/,
]

describe('line 7: everything written during a whole run is inside the home, except the socket and its lock and pnpm\'s own store, cache and state', () => {
  const before = snapshot(box.root)
  let after: Map<string, number>
  let outside: string[]
  let pid = 0
  let inputs: Set<string>

  beforeAll(async () => {
    inputs = new Set<string>()
    const note = (name: string, as = name): void => {
      for (const path of snapshot(join(fixtures, name)).keys()) inputs.add(`${as}/${path}`)
      inputs.add(as)
    }
    const probe = checkout(box, 'probe')
    note('probe')
    const loose = checkout(box, 'loose')
    note('loose')
    mkdirSync(repository)
    cpSync(join(fixtures, 'git-addon'), repository, { recursive: true })
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: repository, env: box.env, encoding: 'utf8' }).trim()
    git('init', '--initial-branch=main')
    const shas: string[] = []
    const commit = (): void => {
      git('add', '.')
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture')
      shas.push(git('rev-parse', 'HEAD'))
    }
    commit()
    for (const [file, from, to] of [['package.json', '"1.0.0"', '"1.1.0"'], ['index.mjs', "'1.0.0'", "'1.1.0'"]] as const) {
      writeFileSync(join(repository, file), readFileSync(join(repository, file), 'utf8').replace(from, to))
    }
    commit()
    const index = await serveIndex({ '/index.json': indexDocument([]) })

    const core: Core = await startCore(box)
    pid = core.pid
    try {
      await useIndex(box, `${index.url}/index.json`)
      await agency(box, 'install_bundle', probe)
      writeFileSync(overlayPath(box), `- insert:\n    - id: chain-loose\n      name: ${pathToFileURL(join(loose, 'index.mjs')).href}\n- id: hmr\n  config:\n    root:\n      - ${box.work}\n`)
      await until(() => verb(box, 'chain.loose'), answer => answer !== undefined)
      await pause(QUIET)
      writeFileSync(join(probe, 'index.mjs'), readFileSync(join(probe, 'index.mjs'), 'utf8').replace("'v1'", "'v2'"))
      await until(async () => (await verb(box, 'chain.probe'))?.version, answer => answer === 'v2')
      await agency(box, 'settings.update', 'chain-probe', '--patch', '{"greeting":"x"}')
      await agency(box, 'set_bundle', 'chain-probe', '--no-enabled')
      await agency(box, 'set_bundle', 'chain-probe', '--enabled')
      await agency(box, 'remove_bundle', 'chain-probe')
      await approved(box, 'install_bundle', `${origin}#${shas[0]}`)
      await approved(box, 'update_bundle', 'chain-addon', '--version', '1.1.0', '--spec', `${origin}#${shas[1]}`)
      await agency(box, 'remove_bundle', 'chain-addon')
      await agency(box, 'status')
    } finally {
      await stopCore(core, 'SIGINT')
      await index.close()
    }
    after = snapshot(box.root)
    outside = written(before, after).filter(path => path !== 'home' && !path.startsWith('home/.agency/core') && !path.startsWith('work/'))
  })
  afterAll(() => { box.destroy() })

  it('the core wrote into its home: the profile, its lock and its logs', () => {
    const inside = written(before, after).filter(path => path.startsWith('home/.agency/core/'))
    expect(inside).toContain('home/.agency/core/profiles/default/cordis.yml')
    expect(inside).toContain('home/.agency/core/profiles/default/pnpm-lock.yaml')
    expect(inside.some(path => /\/\.plugin-manager\/logs\/operation-[^/]+\/pnpm\.log$/.test(path))).toBe(true)
  })

  it('every path written outside the home is the socket folder or pnpm\'s own store, cache or state', () => {
    const unexpected = outside.filter(path => !ALLOWED.some(allowed => allowed.test(path)))
    expect(unexpected).toEqual([])
  })

  it('nothing was written into the user\'s HOME outside ~/.agency/core, in particular nothing elsewhere in ~/.agency', () => {
    expect(written(before, after).filter(path => path.startsWith('home/') && !path.startsWith('home/.agency/core') && path !== 'home/.agency')).toEqual([])
    expect(readdirSync(join(box.home, '.agency'))).toEqual(['core'])
  })

  it('nothing was written into the checkouts or the Git repository: they hold the files the suite put there', () => {
    const present = [...after.keys()].filter(path => path.startsWith('work/')).map(path => path.slice('work/'.length))
    const unexpected = present.filter(path => !inputs.has(path) && !path.startsWith('repository'))
    expect(unexpected).toEqual([])
  })

  it('after the stop the socket is gone and nothing of the core is left running', () => {
    expect([...after.keys()].filter(path => path.endsWith('.sock'))).toEqual([])
    expect(alive(pid)).toBe(false)
  })
})
