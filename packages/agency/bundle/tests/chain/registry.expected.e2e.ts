// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/tests/registry.spec.ts (`registryPlan`: the registries one operation asks) and packages/experimental/plugin-market-bundle/tests/patch.spec.ts here; the trap is network-guard.ts's own.
// Changed: new. A registry name no registry has is asked of the one registry pnpm is configured with and of no fallback. pnpm's registry is npm's own address, and every request for another host goes to a trap on loopback that refuses it and records
// the host, so nothing leaves this machine and the registries asked are read from what the trap saw.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { guardEnvironment, openTrap, type Trap } from '../network-guard.ts'
import { ask, sandbox, startCore, stopCore, type Core } from '../helper.ts'

const box = sandbox({ npm_config_registry: 'https://registry.npmjs.org/', pnpm_config_registry: 'https://registry.npmjs.org/' })

describe('a name no registry has', () => {
  let core: Core
  let trap: Trap

  beforeAll(async () => {
    trap = await openTrap()
    // This suite's own trap takes the place of the guard's, so what it asks of the registries is its own to read.
    Object.assign(box.env, guardEnvironment(trap.url))
    core = await startCore(box)
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await trap?.close()
    box.destroy()
  })

  it('fails after asking npm\'s registry, the one pnpm is configured with, and no other host', async () => {
    const { json, result } = await ask(box, 'install_bundle', 'agency-no-registry-has-this-name')
    expect(result.status, result.stdout + result.stderr).toBe(1)
    expect(json).toMatchObject({ changed: false })
    const hosts = [...new Set(trap.seen.map(attempt => attempt.target))]
    expect(hosts).toEqual(['registry.npmjs.org:443'])
  })
})
