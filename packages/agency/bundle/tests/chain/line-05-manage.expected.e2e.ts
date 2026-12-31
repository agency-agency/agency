// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/tests/manager.spec.ts (setBundleEnabled, setPluginEnabled, removeBundle and the
// management-required refusal; 344: a package installed from a Git repository in a scratch directory reached by `url.<base>.insteadOf`, which updateBundle
// then replaces with a later commit) and packages/boot/plugin-manager/src/index.ts `updateBundle` (656: it applies to a registry install and to a Git
// install pinned to a full commit).
// The Git package is third-party (agency's index, a stand-in here, does not list it), so its install and its update are each asked twice: `approved` of ../helper.ts.
// Proof line 5 (README.md, "What is proved"): the plugin is switched off, switched on, updated and removed, each without a restart; the protected rows cannot be switched off or removed.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { indexDocument, serveIndex, type IndexServer } from '../../../store-verbs/tests/stand-in.ts'
import { agency, alive, approved, ask, checkout, fixtures, routeGit, sandbox, startCore, stopCore, tree, useIndex, verb, type Core } from '../helper.ts'

const box = sandbox()
Object.assign(box.env, { GIT_CONFIG_NOSYSTEM: '1' })

describe('line 5: switched off, switched on, updated and removed, each without a restart; the protected rows are refused', () => {
  let core: Core
  let path: string
  const probe = (): Promise<Record<string, unknown> | undefined> => verb(box, 'chain.probe')
  const addon = (): Promise<Record<string, unknown> | undefined> => verb(box, 'chain.addon')

  // agency's index, a stand-in that lists nothing: the core reads it when it starts.
  let index: IndexServer

  beforeAll(async () => {
    index = await serveIndex({ '/index.json': indexDocument([]) })
    useIndex(box, `${index.url}/index.json`)
    core = await startCore(box)
    path = checkout(box, 'probe')
    await agency(box, 'install_bundle', path)
  })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); await index?.close(); box.destroy() })

  it('switched off: the bundle\'s verb and row are gone, and the core is the same process', async () => {
    expect(await probe()).toMatchObject({ pid: core.pid })
    const { json, result } = await ask(box, 'set_bundle', 'chain-probe', '--no-enabled')
    expect(result.status).toBe(0)
    expect(json).toMatchObject({ target: 'chain-probe', enabled: false, changed: true, application: 'applied' })
    expect(await probe()).toBeUndefined()
    expect((await tree(box)).has('include:chain-probe')).toBe(false)
    expect(alive(core.pid)).toBe(true)
  })

  it('switched on: the verb and the row come back, answered by the same process', async () => {
    const { json, result } = await ask(box, 'set_bundle', 'chain-probe', '--enabled')
    expect(result.status).toBe(0)
    expect(json).toMatchObject({ target: 'chain-probe', enabled: true, changed: true, application: 'applied' })
    expect(await probe()).toMatchObject({ version: 'v1', pid: core.pid })
    expect((await tree(box)).get('include:chain-probe')).toMatchObject({ fiberPhase: 'active' })
  })

  it('a single row switched off and on through the entry id the tree prints', async () => {
    expect((await ask(box, 'set_plugin', 'include:chain-probe', '--no-enabled')).json).toMatchObject({ enabled: false, changed: true, application: 'applied' })
    expect(await probe()).toBeUndefined()
    expect((await tree(box)).get('include:chain-probe')).toMatchObject({ enabled: 'false' })
    expect((await ask(box, 'set_plugin', 'include:chain-probe', '--enabled')).json).toMatchObject({ enabled: true, changed: true, application: 'applied' })
    expect(await probe()).toMatchObject({ pid: core.pid })
  })

  it('removed: the verb and the row are gone, the bundle is no longer listed, and the core is the same process', async () => {
    const { json, result } = await ask(box, 'remove_bundle', 'chain-probe')
    expect(result.status).toBe(0)
    expect(json).toMatchObject({ target: 'chain-probe', changed: true, application: 'applied' })
    expect(await probe()).toBeUndefined()
    expect((await tree(box)).has('include:chain-probe')).toBe(false)
    const listed = (await ask(box, 'list_bundles')).json as { name: string }[]
    expect(listed.some(bundle => bundle.name === 'chain-probe')).toBe(false)
    expect(alive(core.pid)).toBe(true)
  })

  describe('updated: a package installed from a Git repository in a scratch folder, at one commit and then at the next', () => {
    const origin = 'git+ssh://git@git.example.invalid/acme/addon.git'
    const shas: string[] = []

    beforeAll(async () => {
      const repository = join(box.work, 'repository')
      mkdirSync(repository)
      const git = (...args: string[]): string => execFileSync('git', args, { cwd: repository, env: box.env, encoding: 'utf8' }).trim()
      const commit = (message: string): void => {
        git('add', '.')
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', message)
        shas.push(git('rev-parse', 'HEAD'))
      }
      cpSync(join(fixtures, 'git-addon'), repository, { recursive: true })
      git('init', '--initial-branch=main')
      commit('version 1.0.0')
      for (const [file, from, to] of [['package.json', '"1.0.0"', '"1.1.0"'], ['index.mjs', "'1.0.0'", "'1.1.0'"]] as const) {
        writeFileSync(join(repository, file), readFileSync(join(repository, file), 'utf8').replace(from, to))
      }
      commit('version 1.1.0')
      writeFileSync(join(repository, 'index.mjs'), readFileSync(join(repository, 'index.mjs'), 'utf8').replace("'1.1.0'", "'1.1.0, pushed again'"))
      commit('new code, the same version')
      routeGit(box, { [origin]: repository, [origin.replace('git+', '')]: repository })
    })

    it('install_bundle takes the Git spec pinned to the first commit and loads version 1.0.0', async () => {
      const { json, result, first } = await approved(box, 'install_bundle', `${origin}#${shas[0]}`)
      expect(first.json).toMatchObject({ changed: false, application: 'failed', error: { code: 'approval-required', approval: { commit: shas[0], version: '1.0.0' } } })
      expect(result.status).toBe(0)
      expect(json).toMatchObject({ bundle: 'chain-addon', version: '1.0.0', changed: true, application: 'applied' })
      expect(await addon()).toEqual({ version: '1.0.0' })
    })

    it('update_bundle with the second commit replaces it in the running core: version 1.1.0 answers', async () => {
      const { json, result, first } = await approved(box, 'update_bundle', 'chain-addon', '--version', '1.1.0', '--spec', `${origin}#${shas[1]}`)
      expect(first.json).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'check', result: { changed: false, error: { code: 'approval-required', approval: { commit: shas[1] } } } })
      expect(result.status).toBe(0)
      expect(json).toMatchObject({ from: '1.0.0', to: '1.1.0', step: 'install', result: { changed: true, application: 'applied', bundle: 'chain-addon', version: '1.1.0' } })
      expect(await addon()).toEqual({ version: '1.1.0' })
      expect(alive(core.pid)).toBe(true)
    })

    it('an update to a commit with the same version runs its code; the commit installed answers up to date', async () => {
      const { json } = await approved(box, 'update_bundle', 'chain-addon', '--spec', `${origin}#main`)
      expect(json).toMatchObject({ from: '1.1.0', to: '1.1.0', step: 'install', result: { changed: true, application: 'applied', version: '1.1.0' } })
      expect(await addon()).toEqual({ version: '1.1.0, pushed again' })
      const again = await ask(box, 'update_bundle', 'chain-addon')
      expect(again.result.status).toBe(0)
      expect(again.json).toMatchObject({ installed: '1.1.0', upToDate: true })
      expect(alive(core.pid)).toBe(true)
    })

    it('an older version is installed when --spec names it', async () => {
      const { json } = await approved(box, 'update_bundle', 'chain-addon', '--spec', `${origin}#${shas[0]}`)
      expect(json).toMatchObject({ from: '1.1.0', to: '1.0.0', step: 'install', result: { changed: true, application: 'applied', version: '1.0.0' } })
      expect(await addon()).toEqual({ version: '1.0.0' })
    })

    it('removed again, with no restart', async () => {
      expect((await ask(box, 'remove_bundle', 'chain-addon')).json).toMatchObject({ changed: true, application: 'applied' })
      expect(await addon()).toBeUndefined()
      expect(alive(core.pid)).toBe(true)
    })
  })

  it('the protected rows cannot be switched off', async () => {
    for (const args of [['set_plugin', 'include:plugin-manager'], ['set_plugin', 'include:commands-socket'], ['set_plugin', 'include:hmr'], ['set_plugin', 'include:timer'],
      ['set_plugin', 'include:inventory'], ['set_plugin', 'include:commands'], ['set_plugin', 'include:plugin-commands'], ['set_bundle', '@agency-agency/bundle'], ['set_bundle', '@agency-agency/base']]) {
      const { json, result } = await ask(box, ...args, '--no-enabled')
      expect([args.join(' '), result.status, json]).toEqual([args.join(' '), 1, expect.objectContaining({ changed: false, application: 'failed', error: { code: 'management-required', diagnostic: `${args[1]!} cannot be switched off or removed: agency needs it to manage its plugins.` } })])
    }
    const rows = await tree(box)
    for (const id of ['plugin-manager', 'commands-socket', 'hmr', 'timer', 'inventory', 'commands', 'plugin-commands']) {
      expect(rows.get(`include:${id}`), id).toMatchObject({ enabled: 'true', fiberPhase: 'active' })
    }
  })

  it('the protected bundles cannot be removed', async () => {
    for (const name of ['@agency-agency/bundle', '@agency-agency/base']) {
      const { json, result } = await ask(box, 'remove_bundle', name)
      expect([name, result.status, json]).toEqual([name, 1, expect.objectContaining({ changed: false, application: 'failed' })])
    }
    expect((await tree(box)).get('include:plugin-manager')).toMatchObject({ fiberPhase: 'active' })
    expect((await agency(box, 'tree')).status).toBe(0)
  })
})
