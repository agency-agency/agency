// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/settings/settings/src/index.ts `update` (348: a change to a volatile field of a row, merged into the
// profile's patch and applied to the running plugin), packages/boot/app-boot/src/profile-resolution (the profile's cordis.patch.yml and the overlay
// `$AGENCY_HOME/cordis.patch.yml`, PROFILE_PATCH_FILENAME) and apps/cli/tests/profile-initialization.spec.ts (what a first start writes).
// Proof line 6 (README.md, "What is proved"): a config change made through the plugin manager or the settings verb applies while running; the hand-edited overlay at the root
// of the core's home is honoured; a fresh home holds no prepared config.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, checkout, overlayPath, sandbox, snapshot, startCore, stopCore, tree, until, verb, type Core } from '../helper.ts'

describe('line 6: a fresh home holds no prepared config', () => {
  const box = sandbox()
  let core: Core
  beforeAll(async () => { core = await startCore(box) })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('a first start writes exactly the profile\'s four files into the core\'s home, and nothing at the home\'s root', () => {
    const home = [...snapshot(box.agencyHome).keys()]
    expect(home).toEqual([
      'profiles',
      'profiles/default',
      'profiles/default/cordis.patch.yml',
      'profiles/default/cordis.yml',
      'profiles/default/package.json',
      'profiles/default/pnpm-workspace.yaml',
    ])
    expect([...snapshot(box.home).keys()].filter(path => !path.startsWith('.agency/core'))).toEqual(['.agency'])
  })

  it('those files prepare no config: the profile\'s patch layer and root are empty lists under their comments, and nothing is installed', () => {
    const dir = join(box.agencyHome, 'profiles', 'default')
    const code = (file: string): string => readFileSync(join(dir, file), 'utf8').split('\n').filter(line => !line.startsWith('#')).join('\n').trim()
    expect(code('cordis.patch.yml')).toBe('[]')
    expect(code('cordis.yml')).toBe('[]')
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))).toEqual({
      name: 'agency-profile-default', private: true, dependencies: {},
      agency: { profile: { bundles: ['@agency-agency/base', '@agency-agency/experimental-plugin-market-bundle', '@agency-agency/bundle'] } },
    })
    expect(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')).toBe('packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  })

  it('the rows the core runs come from the shipped bundles only: no row of any other name is in the tree', async () => {
    const rows = [...(await tree(box)).keys()]
    expect(rows).toEqual(['include', ...['plugin-manager', 'timer', 'hmr', 'config-editor', 'settings', 'authorization', 'credentials', 'plugin-market', 'logger-console',
      'commands', 'commands-socket', 'inventory', 'plugin-commands', 'store-verbs', 'cordis-accounts'].map(id => `include:${id}`)])
  })
})

describe('line 6: a config change through the settings verb applies while running', () => {
  const box = sandbox()
  let core: Core
  const greeting = async (): Promise<unknown> => (await verb(box, 'chain.probe'))?.greeting
  beforeAll(async () => {
    core = await startCore(box)
    await agency(box, 'install_bundle', checkout(box, 'probe'))
  })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('the plugin shows its default config', async () => {
    expect(await greeting()).toBe('hello')
  })

  it('agency settings.update on its row changes what the running plugin shows, in the same process', async () => {
    const set = await agency(box, 'settings.update', 'chain-probe', '--patch', '{"greeting":"changed while running"}')
    expect([set.stdout, set.stderr, set.status]).toEqual(['', '', 0])
    expect(await until(async () => await greeting(), answer => answer === 'changed while running')).toBe('changed while running')
    expect((await verb(box, 'chain.probe'))?.pid).toBe(core.pid)
  })

  it('the change is written to the profile\'s patch layer, and a restarted core shows it', async () => {
    expect(readFileSync(join(box.agencyHome, 'profiles', 'default', 'cordis.patch.yml'), 'utf8')).toContain('greeting: changed while running')
    expect(await stopCore(core, 'SIGINT')).toBe(130)
    core = await startCore(box)
    expect(await until(async () => await greeting(), answer => answer !== undefined)).toBe('changed while running')
  })

  it('a field that is not live is refused: the config row of a plugin with no volatile field says so', async () => {
    const refused = await agency(box, 'settings.update', 'inventory', '--patch', '{"x":1}')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('has no volatile fields')
  })
})

describe('line 6: the hand-edited overlay at the root of the core\'s home is honoured', () => {
  const box = sandbox()
  let core: Core
  let loose: string
  beforeAll(async () => {
    loose = checkout(box, 'loose')
    mkdirSync(box.agencyHome, { recursive: true })
    writeFileSync(overlayPath(box), `- insert:\n    - id: chain-loose\n      name: ${pathToFileURL(join(loose, 'index.mjs')).href}\n- id: plugin-market\n  disabled: true\n`)
    core = await startCore(box)
  })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('on start, a row the overlay inserts is loaded and a row it disables is off', async () => {
    expect(await verb(box, 'chain.loose')).toMatchObject({ version: 'l1', pid: core.pid })
    const rows = await tree(box)
    expect(rows.get('include:chain-loose')).toMatchObject({ enabled: 'true', fiberPhase: 'active' })
    expect(rows.get('include:plugin-market')?.enabled).toBe('false')
  })

  it('the overlay is the user\'s file: the core did not rewrite it, and it wrote no second one', () => {
    expect(readFileSync(overlayPath(box), 'utf8')).toContain('id: plugin-market')
    expect([...snapshot(box.agencyHome).keys()].filter(path => !path.startsWith('profiles'))).toEqual(['cordis.patch.yml'])
  })

  it('an edit to the overlay while the core runs applies: the disabled row comes back', async () => {
    writeFileSync(overlayPath(box), `- insert:\n    - id: chain-loose\n      name: ${pathToFileURL(join(loose, 'index.mjs')).href}\n`)
    const row = await until(async () => (await tree(box)).get('include:plugin-market'), answer => answer?.enabled === 'true')
    expect(row).toMatchObject({ enabled: 'true', fiberPhase: 'active' })
  })
})
