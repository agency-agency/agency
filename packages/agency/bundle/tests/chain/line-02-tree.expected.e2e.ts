// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-manifest-dispatch.spec.ts:340 (a plugin whose apply throws) and
// packages/boot/hmr/tests/package-reload.spec.ts (a plugin whose import fails), as the install-time fixtures ./fixtures/throws and ./fixtures/broken-import.
// Proof line 2 (README.md, "What is proved"): `agency tree` shows what is loaded. A plugin that fails to load is shown as failed with its cause, and the core keeps running.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, alive, ask, checkout, overlayPath, sandbox, startCore, stopCore, tree, until, type Core } from '../helper.ts'

const box = sandbox()

describe('line 2: agency tree shows what is loaded and what failed, with its cause', () => {
  let core: Core
  beforeAll(async () => { core = await startCore(box) })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('shows every row of the default profile loaded', async () => {
    const rows = await tree(box)
    for (const id of ['plugin-manager', 'timer', 'hmr', 'config-editor', 'settings', 'authorization', 'credentials', 'plugin-market',
      'commands', 'commands-socket', 'inventory', 'plugin-commands', 'store-verbs', 'cordis-accounts']) {
      expect(rows.get(`include:${id}`), id).toMatchObject({ enabled: 'true', fiberPhase: 'active', diagnostic: '-' })
    }
  })

  it('a plugin that throws in apply is shown as failed with its message', async () => {
    const installed = await agency(box, 'install_bundle', checkout(box, 'throws'))
    // The install did not apply, so it is said in words on stderr.
    expect(installed).toMatchObject({ status: 1, stdout: '' })
    expect(installed.stderr).toContain('chain-throws: this plugin fails in apply')
    const row = (await tree(box)).get('include:chain-throws')
    expect(row).toMatchObject({ enabled: 'true', fiberPhase: 'failed' })
    expect(row?.diagnostic).toContain('chain-throws: this plugin fails in apply')
  })

  it('a plugin whose import fails is shown as failed to import with the missing package', async () => {
    await agency(box, 'install_bundle', checkout(box, 'broken-import'))
    const row = (await tree(box)).get('include:chain-broken-import')
    expect(row).toMatchObject({ enabled: 'true', fiberPhase: 'failed to import' })
    expect(row?.diagnostic).toContain("Cannot find package 'chain-package-that-does-not-exist'")
  })

  it('a row whose disabled expression throws is shown as failed with the expression\'s message, and every other row as it was', async () => {
    const loose = checkout(box, 'loose')
    writeFileSync(overlayPath(box), `- insert:\n    - id: chain-disabled-throws\n      name: ${pathToFileURL(join(loose, 'index.mjs')).href}\n`
      + '      disabled: !!js "(() => { throw new Error(\'chain disabled expression throws\') })()"\n')
    const rows = await until(() => tree(box), found => found.has('include:chain-disabled-throws'))
    expect(rows.get('include:chain-disabled-throws')).toMatchObject({ enabled: 'false', fiberPhase: 'failed' })
    expect(rows.get('include:chain-disabled-throws')?.diagnostic).toContain('chain disabled expression throws')
    expect(rows.get('include:commands-socket')).toMatchObject({ enabled: 'true', fiberPhase: 'active', diagnostic: '-' })
    expect(rows.get('include:chain-throws')).toMatchObject({ fiberPhase: 'failed' })
  })

  it('removing one failed plugin does not repeat the failures of the others, which failed before it and still show in tree', async () => {
    expect((await ask(box, 'remove_bundle', 'chain-broken-import')).json).toMatchObject({ changed: true, application: 'applied', warnings: [] })
    const rows = await tree(box)
    expect(rows.has('include:chain-broken-import')).toBe(false)
    expect(rows.get('include:chain-throws')).toMatchObject({ fiberPhase: 'failed' })
    expect(rows.get('include:chain-disabled-throws')).toMatchObject({ enabled: 'false', fiberPhase: 'failed' })
  })

  it('the core keeps running and answering, and the rows that loaded are still active', async () => {
    expect(alive(core.pid)).toBe(true)
    expect(core.child.exitCode).toBeNull()
    const rows = await tree(box)
    expect(rows.get('include:commands-socket')).toMatchObject({ fiberPhase: 'active' })
    expect(rows.get('include:plugin-manager')).toMatchObject({ fiberPhase: 'active' })
    expect((await agency(box, 'list_plugins')).status).toBe(0)
  })
})
