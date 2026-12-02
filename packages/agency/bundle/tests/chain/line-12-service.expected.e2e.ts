// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/hmr/tests/package-reload.spec.ts:286 ("reports an entry left waiting for a service the replacement no longer provides
// as a warning") and 511-540 (an entry that waits for a dependency starts when it arrives), packages/boot/plugin-manager/tests/manager.spec.ts (install, off, on and remove
// of a bundle).
// Proof line 12 (README.md, "What is proved"), second half: a second plugin that uses a service provided by a first survives install, reload of the provider, off, on and remove.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agency, alive, ask, checkout, sandbox, startCore, stopCore, tree, until, verb, type Core } from '../helper.ts'

const box = sandbox()

describe('line 12: a plugin that uses a service of another survives install, reload of the provider, off, on and remove', () => {
  let core: Core
  let provider: string
  const seen = async (): Promise<unknown> => (await verb(box, 'chain.consumer'))?.service
  beforeAll(async () => { core = await startCore(box) })
  afterAll(async () => { await stopCore(core, 'SIGKILL'); box.destroy() })

  it('the consumer installed first waits for the service: its row is pending and it has no verb yet', async () => {
    const installed = await ask(box, 'install_bundle', checkout(box, 'consumer'))
    // The install is made, and the manager reports an entry that has not activated (it waits for a service) as a failed application.
    expect(installed.result.status).toBe(1)
    expect(installed.json).toMatchObject({ bundle: 'chain-consumer', changed: true, application: 'failed', error: { code: 'operation-error' } })
    expect((installed.json as { error: { diagnostic: string } }).error.diagnostic).toContain('chain-consumer (chain-consumer): pending (waiting for service: chainService)')
    expect((await tree(box)).get('include:chain-consumer')).toMatchObject({ enabled: 'true', fiberPhase: 'pending' })
    expect(await seen()).toBeUndefined()
  })

  it('install of the provider starts the consumer, on the provider\'s service', async () => {
    provider = checkout(box, 'provider')
    expect((await ask(box, 'install_bundle', provider)).json).toMatchObject({ bundle: 'chain-provider', application: 'applied' })
    expect(await until(seen, answer => answer !== undefined)).toBe('p1')
    expect((await tree(box)).get('include:chain-consumer')).toMatchObject({ fiberPhase: 'active' })
  })

  it('reload of the provider: its source is edited, in the folder the install watches, and the consumer sees the new service', async () => {
    writeFileSync(join(provider, 'index.mjs'), readFileSync(join(provider, 'index.mjs'), 'utf8').replace("'p1'", "'p2'"))
    expect(await until(seen, answer => answer === 'p2')).toBe('p2')
    expect((await tree(box)).get('include:chain-consumer')).toMatchObject({ fiberPhase: 'active' })
    expect(alive(core.pid)).toBe(true)
  })

  it('the provider switched off: the consumer waits (pending, its verb gone), and the core keeps answering', async () => {
    expect((await ask(box, 'set_bundle', 'chain-provider', '--no-enabled')).json).toMatchObject({ enabled: false, application: 'applied' })
    expect(await seen()).toBeUndefined()
    const rows = await tree(box)
    expect(rows.get('include:chain-consumer')).toMatchObject({ enabled: 'true', fiberPhase: 'pending' })
    expect(rows.has('include:chain-provider')).toBe(false)
    expect((await agency(box, 'tree')).status).toBe(0)
  })

  it('the provider switched on: the consumer returns, on the edited provider', async () => {
    expect((await ask(box, 'set_bundle', 'chain-provider', '--enabled')).json).toMatchObject({ enabled: true, application: 'applied' })
    expect(await until(seen, answer => answer !== undefined)).toBe('p2')
    expect((await tree(box)).get('include:chain-consumer')).toMatchObject({ fiberPhase: 'active' })
  })

  it('the provider removed: the consumer waits again; then the consumer removed, and the core is the same process', async () => {
    const removed = (await ask(box, 'remove_bundle', 'chain-provider')).json as { warnings?: string[] }
    expect(removed).toMatchObject({ changed: true, application: 'applied' })
    // The removal says what it left waiting: the consumer's row, by its id and the service it now lacks.
    expect(removed.warnings).toEqual(['chain-consumer (chain-consumer): pending (waiting for service: chainService)'])
    expect(await seen()).toBeUndefined()
    expect((await tree(box)).get('include:chain-consumer')).toMatchObject({ fiberPhase: 'pending' })
    expect((await ask(box, 'remove_bundle', 'chain-consumer')).json).toMatchObject({ changed: true, application: 'applied' })
    const rows = await tree(box)
    expect(rows.has('include:chain-consumer')).toBe(false)
    expect(rows.has('include:chain-provider')).toBe(false)
    expect(alive(core.pid)).toBe(true)
    expect(core.child.exitCode).toBeNull()
  })
})
