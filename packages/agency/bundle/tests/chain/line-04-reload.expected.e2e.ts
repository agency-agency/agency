// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts (a source edit replaces a plugin in place),
// packages/boot/hmr/tests/package-manifest-dispatch.spec.ts (94: "does not reload for a manifest alone and resolves the new entry when the Loader
// entry restarts"; 114: a plugin that imports its changed manifest as a JSON module is reloaded; 176: the entry a moved `main` names is selected on
// restart; 333: "retains the prior namespace after replacement import or activation fails and can reload again"); the 30 Nov harness plugin devplug
// and N1 cases 4a and 4b (package.json edit, an edit that throws, then the fix).
// RULES Done line 4: an edit to the plugin's source reloads it in place. An edit that throws leaves the core running, and the fix recovers it.
// DECISIONS: the shipped hot reload row has `root: []`; a checkout becomes a root through a config change, and an edit then reloads.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, alive, checkout, overlayPath, pause, QUIET, sandbox, startCore, stopCore, tree, until, verb, type Core } from '../helper.ts'

const box = sandbox()

describe('line 4: an edit to the plugin\'s source reloads it in place; an edit that throws leaves the core up; the fix recovers', () => {
  let core: Core
  let path: string
  let source: string
  let loose: string
  const probe = (): Promise<Record<string, unknown> | undefined> => verb(box, 'chain.probe')
  const version = async (): Promise<unknown> => (await probe())?.version
  const looseVersion = async (): Promise<unknown> => (await verb(box, 'chain.loose'))?.version
  const rewrite = (file: string, change: (text: string) => string): void => { writeFileSync(file, change(readFileSync(file, 'utf8'))) }
  /** The hand-edited overlay: the loose plugin's row, and, once given, the hot reload row's roots. */
  const overlay = (roots: string[]): void => {
    const row = `- insert:\n    - id: chain-loose\n      name: ${pathToFileURL(join(loose, 'index.mjs')).href}\n`
    writeFileSync(overlayPath(box), roots.length === 0 ? row : `${row}- id: hmr\n  config:\n    root:\n${roots.map(root => `      - ${root}\n`).join('')}`)
  }

  beforeAll(async () => {
    core = await startCore(box)
    path = checkout(box, 'probe')
    source = join(path, 'index.mjs')
    loose = checkout(box, 'loose')
    await agency(box, 'install_bundle', path)
  })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('the installed checkout answers its first version', async () => {
    expect(await probe()).toMatchObject({ version: 'v1', manifestVersion: '1.0.0', pid: core.pid })
  })

  // DECISIONS: "A checkout becomes a watched root through a config change (settings.update on the hot reload row)". The verb refuses.
  it('KNOWN FAILURE: a hot reload root is added through agency settings.update on the hot reload row', async () => {
    const set = await agency(box, 'settings.update', 'hmr', '--patch', JSON.stringify({ root: [box.work] }))
    expect(set.stderr).toBe('')
    expect(set.status).toBe(0)
  })

  it('a plugin that is only a file, named in the hand-edited overlay while the core runs, loads without a restart', async () => {
    overlay([])
    expect(await until(() => verb(box, 'chain.loose'), answer => answer !== undefined)).toMatchObject({ version: 'l1', pid: core.pid })
  })

  it('control: with no root over it, an edit to that file does not reload it', async () => {
    rewrite(join(loose, 'index.mjs'), text => text.replace("'l1'", "'l2'"))
    await pause(QUIET)
    expect(await looseVersion()).toBe('l1')
  })

  it('a config change to the hot reload row, made while the core runs, takes effect: the next edit under the new root reloads it in place', async () => {
    overlay([box.work])
    await pause(QUIET)
    rewrite(join(loose, 'index.mjs'), text => text.replace("'l2'", "'l3'"))
    expect(await until(looseVersion, answer => answer === 'l3')).toBe('l3')
    expect((await verb(box, 'chain.loose'))?.pid).toBe(core.pid)
  })

  it('an edit to the installed checkout\'s source reloads it in place: the same core process answers the new version', async () => {
    rewrite(source, text => text.replace("'v1'", "'v2'"))
    expect(await until(version, answer => answer === 'v2')).toBe('v2')
    expect((await probe())?.pid).toBe(core.pid)
    expect(alive(core.pid)).toBe(true)
  })

  it('an edit that throws leaves the core running and the previous code answering; the tree still shows the row active', async () => {
    rewrite(source, text => text.replace("'v2'", "'v3'").replace('export function apply(ctx, config) {', "export function apply(ctx, config) {\n  throw new Error('chain edit throws')"))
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

  it('an edit that moves `main` reloads nothing: the loaded entry keeps answering', async () => {
    writeFileSync(join(path, 'second.mjs'), readFileSync(source, 'utf8').replace("'v4'", "'second'"))
    rewrite(join(path, 'package.json'), text => text.replace('"main": "index.mjs"', '"main": "second.mjs"'))
    await pause(QUIET)
    expect(alive(core.pid)).toBe(true)
    expect(await version()).toBe('v4')
  })

  // dsh's own case (package-manifest-dispatch.spec.ts:176) restarts the Loader entry and gets the entry `main` now names. Through the plugin
  // manager's off and on the old entry answers (a remove and a new install gets the new one). Whether that is a defect in the lift is not settled.
  it('KNOWN FAILURE: switching the plugin off and on selects the entry the moved `main` names', async () => {
    expect((await agency(box, 'set_plugin', 'include:chain-probe', '--no-enabled')).status).toBe(0)
    expect((await agency(box, 'set_plugin', 'include:chain-probe', '--enabled')).status).toBe(0)
    expect(await until(version, answer => answer !== undefined)).toBe('second')
  })
})
