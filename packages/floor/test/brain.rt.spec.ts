// The brain (F18) on a private 0.1.22 core (startTestCore, inside ~/.local/bin/runtime-test), with the real plugins on one
// Cordis Context: the timer, the store, the hc service, the orchestrator, the control socket and the brain. The person
// brings the brain up fresh (`up`): the testkit fake brain runs in a real terminal. A person's request becomes a candidate;
// brain delivery types its card into the idle brain; the fake brain decides it with `agency eval decide` from inside its
// terminal (as the brain: its launch token), and a Ticket appears. `down` stops the brain.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import { ControlClient } from '@factory-floor/control'
import * as controlPlugin from '@factory-floor/control/plugin'
import Commands from '../../agency/commands/src/index.ts'
import * as commandsSocket from '../../agency/commands-socket/src/index.ts'
import { assertPrivateRuntime, type StartedTestCore, startTestCore, type StopReport } from '@factory-floor/hc-client/testing'
import HcService from '@factory-floor/hc/service'
import * as store from '@factory-floor/store/plugin'
import { fakeBrainPath, fakeWorkerPath } from '@factory-floor/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as brainPlugin from '../src/brain-plugin.ts'
import * as orchestrator from '../src/index.ts'
import type { UpRow } from '../src/app/standing.ts'
import { DIRECT_SETTINGS, said } from './composition-fixture.ts'

const AGENCY = fileURLToPath(new URL('../../../bin/agency', import.meta.url))
const WAIT_MS = 60_000

async function until(label: string, check: () => boolean, ms = WAIT_MS): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms}ms`)
    await new Promise(wake => setTimeout(wake, 100))
  }
}

describe('the brain on a private core', () => {
  let core: StartedTestCore
  let directory: string
  let ctx: Context
  const fibers: Fiber[] = []
  let socketFiber: Fiber | undefined
  let stopped: StopReport | null = null

  beforeAll(async () => {
    assertPrivateRuntime()
    core = await startTestCore()
    directory = mkdtempSync(join(tmpdir(), 'ff-brain-rt-'))
    const configPath = join(directory, 'floor.jsonc')
    const outcome = JSON.stringify({ title: 'hello', scope: 'Say hello back to the owner.', reason: 'the fake brain accepts every candidate' })
    writeFileSync(configPath, JSON.stringify({
      owner: { id: 'test-owner', name: 'Owner' },
      recipes: {
        fake: { harness: 'fake', argv: [process.execPath, fakeWorkerPath], env: { AGENCY_BIN: 'true' }, passEnv: ['HOME'] },
        'fake-brain': { harness: 'fake-brain', argv: [process.execPath, fakeBrainPath],
          env: { AGENCY_BIN: AGENCY, AGENCY_NODE: process.execPath, FAKE_BRAIN_OUTCOME: outcome }, passEnv: ['HOME', 'PATH'] },
      },
      defaultRecipe: 'fake',
      cwd: core.root,
      standing: [{ name: 'brain', role: 'brain', recipe: 'fake-brain' }],
      executor: { watchSeconds: 2, resumeDelaySeconds: 1 },
    }))
    ctx = new Context()
    await ctx.plugin(Timer)
    const plug = async (plugin: Parameters<Context['plugin']>[0], config?: unknown) => {
      const fiber = ctx.plugin(plugin as never, config as never)
      fibers.push(fiber)
      await fiber
    }
    await plug(store, { stateDir: join(directory, 'state'), lockWaitMs: 0 })
    await plug(HcService, { socket: core.socket, backoffMinMs: 50, backoffMaxMs: 250 })
    await until('hc connected', () => ctx.hc.state.connected)
    // The core's command table and its socket (the `commands` and `commands-socket` rows): the floor hands its workers the
    // worker-only socket beside this one, and its control rows go on the table.
    await plug(Commands)
    await plug(commandsSocket, { path: join(directory, 'control.sock') })
    socketFiber = fibers.at(-1)
    await plug(orchestrator, { configPath, engine: true, passSeconds: 1, admission: 'queue' })
    await plug(controlPlugin, {})
    await plug(brainPlugin, {})
    // The owner may ask on the direct Source (the composition also admits the machine owner once withOwner is wired).
    ctx.orchestrator.store.saveSettings({ ...ctx.orchestrator.store.settings(), ...DIRECT_SETTINGS })
  })

  afterAll(async () => {
    // The socket goes first, as in this spec's older order: the brain's terminal loses it before the floor stops (measured: 12 of 12
    // runs stop the core cleanly this way; with the floor stopped first, about 1 in 10 left the core to be killed).
    await socketFiber?.dispose()
    for (const fiber of fibers.reverse()) await fiber.dispose()
    if (core) stopped = await core.stop()
    rmSync(directory, { recursive: true, force: true })
    expect(stopped).toMatchObject({ killed: [], unproven: [], alive: [], socketGone: true, rootGone: true })
  })

  it('brings the fake brain up fresh; it decides a candidate with agency eval decide as the brain, and a Ticket appears', async () => {
    const person = await ControlClient.connect(ctx.control.path, { timeoutMs: 10_000 })
    try {
      await person.call('hello', {})
      const [row] = await person.call<UpRow[]>('up', { mode: 'fresh' })
      expect(row).toMatchObject({ worker: 'brain', role: 'brain', restore: 'fresh', action: 'launched' })
      const address = row!.address!
      await until('the fake brain idle', () => ctx.hc.terminal(address)?.status?.state === 'idle')
      expect(ctx.hc.terminal(address)!.labels).toMatchObject({ 'floor.id': ctx.orchestrator.masterId, 'floor.role': 'brain', 'floor.worker': 'brain' })
      expect(await person.call('status')).toMatchObject({ brain: { worker: 'brain', address, live: true } })

      ctx.orchestrator.receive(said('rt-1', 'please say hello'))
      await until('a Ticket', () => ctx.orchestrator.store.tickets.list().length > 0)
      const [ticket] = ctx.orchestrator.store.tickets.list()
      expect(ticket).toMatchObject({ title: 'hello' })
      // The brain's own screen: the card as one line, the CLI's answer, then the fake brain's line once the CLI exits.
      let screen = ''
      const deadline = Date.now() + WAIT_MS
      while (!/fake-brain decided \S+ accept \(exit 0\)/.test(screen) && Date.now() < deadline) {
        screen = await ctx.hc.port.read(address, 200)
        await new Promise(wake => setTimeout(wake, 200))
      }
      expect(screen).toMatch(/fake-brain decided \S+ accept \(exit 0\)/)
      // agency eval decide's own answer names the Ticket that appeared.
      expect(screen).toContain(`: accept, ticket ${ticket!.id}`)

      const down = await person.call<{ worker: string; action: string }[]>('down', { reason: 'the spec is over' })
      expect(down).toEqual([expect.objectContaining({ worker: 'brain', action: 'stopped' })])
      expect(await person.call('status')).toMatchObject({ brain: { worker: 'brain', live: false } })
    } finally {
      person.close()
    }
  })
})
