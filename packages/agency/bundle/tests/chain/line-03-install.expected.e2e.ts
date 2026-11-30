// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/tests/manager.spec.ts (a bundle fixture installed through the manager) and
// packages/boot/hmr/tests/package-reload.spec.ts (the addon fixture); the 30 Nov harness plugin devplug (install by path, and the check that the
// plugin's Context is the launcher's: `ctx instanceof Context`).
// RULES Done line 3: a plugin in a checkout is installed with one `agency` verb and loads without a restart, on the launcher's one Cordis.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, alive, ask, checkout, sandbox, startCore, stopCore, tree, verb, type Core } from '../helper.ts'

const box = sandbox()

describe('line 3: a checkout is installed with one verb and loads without a restart, on the launcher\'s Cordis', () => {
  let core: Core
  let path: string
  beforeAll(async () => { core = await startCore(box) })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('the checkout\'s verb does not exist before the install', async () => {
    path = checkout(box, 'probe')
    const before = await agency(box, 'chain.probe')
    expect(before.status).toBe(1)
    expect(before.stderr).toMatch(/^agency: no command chain\.probe\n/)
  })

  it('agency install_bundle <absolute path> installs it and says it is applied', async () => {
    const { json, result } = await ask(box, 'install_bundle', path)
    expect(result.status).toBe(0)
    expect(json).toMatchObject({ stage: 'enable', target: 'chain-probe', enabled: true, changed: true, application: 'applied', bundle: 'chain-probe', version: '1.0.0' })
  })

  it('its row is in the tree, active, and its verb answers from the core\'s own process', async () => {
    expect((await tree(box)).get('include:chain-probe')).toMatchObject({ moduleName: 'chain-probe', enabled: 'true', fiberPhase: 'active' })
    expect(await verb(box, 'chain.probe')).toMatchObject({ version: 'v1', greeting: 'hello', pid: core.pid })
  })

  it('it loaded without a restart: the core is the same process, still the one the suite started', async () => {
    expect(alive(core.pid)).toBe(true)
    expect(core.child.exitCode).toBeNull()
    expect((await verb(box, 'chain.probe'))?.pid).toBe(core.pid)
  })

  it('its Context is the launcher\'s one: an instance of the Cordis it imports, with the launcher\'s plugin manager in it', async () => {
    expect((await verb(box, 'chain.probe'))?.launcherContext).toBe(true)
  })
})
