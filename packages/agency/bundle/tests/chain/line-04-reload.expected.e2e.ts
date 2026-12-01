// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (a source edit replaces a plugin in place),
// packages/boot/hmr/tests/package-manifest-dispatch.spec.ts (94: "does not reload for a manifest alone and resolves the new entry when the Loader
// entry restarts"; 114: a plugin that imports its changed manifest as a JSON module is reloaded; 176: the entry a moved `main` names is selected on
// restart; 333: "retains the prior namespace after replacement import or activation fails and can reload again").
// Proof line 4 (README.md, "What is proved"): an edit to the plugin's source reloads it in place. An edit that throws leaves the core running,
// the failure shows in the core's output, and the fix recovers it.
// The shipped hot reload row has dsh's `root: []`; `agency install_bundle <folder>` adds the folder to that row's roots through the config
// editor (packages/agency/plugin-commands), so an edit reloads the plugin with no hand edit and no restart, and the folder is still
// watched after a restart. `agency remove_bundle` takes the folder out again and removes the link the install left under node_modules.
// The failed reload is printed by the console logger row of agency's bundle, on the core's standard output.
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, alive, ask, checkout, overlayPath, pause, QUIET, sandbox, startCore, stopCore, tree, until, verb, type Core } from '../helper.ts'

const box = sandbox()

describe('line 4: an edit to the plugin\'s source reloads it in place; an edit that throws leaves the core up; the fix recovers', () => {
  let core: Core
  let path: string
  let source: string
  const probe = (): Promise<Record<string, unknown> | undefined> => verb(box, 'chain.probe')
  const version = async (): Promise<unknown> => (await probe())?.version
  const rewrite = (file: string, change: (text: string) => string): void => { writeFileSync(file, change(readFileSync(file, 'utf8'))) }
  const profile = (...parts: string[]): string => join(box.agencyHome, 'profiles', 'default', ...parts)
  const link = (): string => profile('node_modules', 'chain-probe')

  beforeAll(async () => {
    core = await startCore(box)
    path = checkout(box, 'probe')
    source = join(path, 'index.mjs')
    await agency(box, 'install_bundle', path)
  })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('the installed checkout answers its first version', async () => {
    expect(await probe()).toMatchObject({ version: 'v1', manifestVersion: '1.0.0', pid: core.pid })
  })

  it('the install left the hand-edited overlay alone, and the folder is among the hot reload row\'s roots in the profile patch', () => {
    expect(existsSync(overlayPath(box))).toBe(false)
    expect(readFileSync(profile('cordis.patch.yml'), 'utf8')).toMatch(new RegExp(`id: hmr[\\s\\S]*root:[\\s\\S]*- ${path}\\n`))
  })

  it('an edit to the installed checkout\'s source reloads it in place: the same core process answers the new version', async () => {
    rewrite(source, text => text.replace("'v1'", "'v2'"))
    expect(await until(version, answer => answer === 'v2')).toBe('v2')
    expect((await probe())?.pid).toBe(core.pid)
    expect(alive(core.pid)).toBe(true)
  })

  it('an edit that throws leaves the core running and the previous code answering, and its error shows in the core\'s output; the tree still shows the row active', async () => {
    rewrite(source, text => text.replace("'v2'", "'v3'").replace('export function apply(ctx, config) {', "export function apply(ctx, config) {\n  throw new Error('chain edit throws')"))
    expect(await until(async () => core.stdout(), out => out.includes('chain edit throws'))).toMatch(/^\[E\] chain-probe Error: chain edit throws$/m)
    await pause(QUIET)
    expect(alive(core.pid)).toBe(true)
    expect(await version()).toBe('v2')
    expect((await tree(box)).get('include:chain-probe')).toMatchObject({ fiberPhase: 'active', diagnostic: '-' })
  })

  it('the fix recovers: the next good edit reloads and the new version answers', async () => {
    rewrite(source, text => text.replace("\n  throw new Error('chain edit throws')", '').replace("'v3'", "'v4'"))
    expect(await until(version, answer => answer === 'v4')).toBe('v4')
    expect((await probe())?.pid).toBe(core.pid)
  })

  it('an edit to the watched plugin\'s package.json reloads it in place: a plugin that reads its manifest answers the new value', async () => {
    rewrite(join(path, 'package.json'), text => text.replace('"1.0.0"', '"1.0.1"'))
    expect(await until(async () => (await probe())?.manifestVersion, answer => answer === '1.0.1')).toBe('1.0.1')
    expect(await probe()).toMatchObject({ version: 'v4', pid: core.pid })
  })

  it('after a restart of the core the folder is still watched: an edit reloads the plugin in place', async () => {
    expect(await stopCore(core, 'SIGINT')).toBe(130)
    core = await startCore(box)
    expect(await until(version, answer => answer === 'v4')).toBe('v4')
    rewrite(source, text => text.replace("'v4'", "'v5'"))
    expect(await until(version, answer => answer === 'v5')).toBe('v5')
    expect((await probe())?.pid).toBe(core.pid)
  })

  it('an edit that moves `main` reloads nothing: the loaded entry keeps answering', async () => {
    writeFileSync(join(path, 'second.mjs'), readFileSync(source, 'utf8').replace("'v5'", "'second'"))
    rewrite(join(path, 'package.json'), text => text.replace('"main": "index.mjs"', '"main": "second.mjs"'))
    await pause(QUIET)
    expect(alive(core.pid)).toBe(true)
    expect(await version()).toBe('v5')
  })

  it('remove_bundle stops the watching and removes the link under node_modules, and an edit afterwards changes nothing', async () => {
    expect(lstatSync(link()).isSymbolicLink()).toBe(true)
    const { json, result } = await ask(box, 'remove_bundle', 'chain-probe')
    expect(result.status).toBe(0)
    expect(json).toMatchObject({ target: 'chain-probe', changed: true, application: 'applied' })
    expect(json).not.toHaveProperty('warnings.0')
    expect(existsSync(link())).toBe(false)
    expect(existsSync(path)).toBe(true)
    expect(readFileSync(profile('cordis.patch.yml'), 'utf8')).not.toContain(path)
    rewrite(source, text => text.replace("'v5'", "'v6'"))
    await pause(QUIET)
    expect(await probe()).toBeUndefined()
    expect(alive(core.pid)).toBe(true)
  })
})
