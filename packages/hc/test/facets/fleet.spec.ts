import { HcReplyError, type MachineView, type StatusResult } from '@factory-floor/hc-client'
import { describe, expect, it } from 'vitest'
import { createHcMachines, createHcServer } from '../../src/facets/fleet.ts'
import { HcPortError } from '../../src/port.ts'
import { scripted } from '../scripted.ts'

function machineView(overrides: Partial<MachineView> = {}): MachineView {
  return {
    host: 'builder.local',
    id: 'm-builder',
    name: 'builder',
    state: 'connected',
    target: 'builder.local',
    version: '0.1.22',
    ...overrides,
  }
}

describe('createHcMachines', () => {
  it('lists non-temporary machines and maps connected and why', async () => {
    const { connection, script } = scripted(() => ({
      machines: [
        machineView({ id: 'm1', name: 'alpha', state: 'connected' }),
        machineView({ id: 'm2', name: 'beta', state: 'offline', why: null }),
        machineView({ id: 'm3', name: 'gamma', state: 'connecting', why: 'dialing' }),
        machineView({ id: 'm4', name: 'sandbox', state: 'connected', temporary: true }),
        machineView({ id: 'm5', name: 'delta', state: 'connected', temporary: false }),
      ],
    }))

    const machines = createHcMachines(connection)
    const list = await machines.list()

    expect(script.calls).toEqual([{ method: 'machine.list', params: {} }])
    expect(list).toEqual([
      { id: 'm1', name: 'alpha', connected: true, why: null },
      { id: 'm2', name: 'beta', connected: false, why: 'offline' },
      { id: 'm3', name: 'gamma', connected: false, why: 'dialing' },
      { id: 'm5', name: 'delta', connected: true, why: null },
    ])
  })

  it('connects to a machine and maps the returned MachineView', async () => {
    const { connection, script } = scripted(() =>
      machineView({ id: 'm-builder', name: 'builder', state: 'connected', why: null }),
    )

    const machines = createHcMachines(connection)
    const result = await machines.connect('builder')

    expect(script.calls).toEqual([{ method: 'machine.connect', params: { machine: 'builder' } }])
    expect(result).toEqual({ id: 'm-builder', name: 'builder', connected: true, why: null })
  })

  it('rejects machine_unknown from machine.connect as HcPortError', async () => {
    const { connection } = scripted(() => new HcReplyError('machine_unknown', 'unknown machine: nope'))
    const machines = createHcMachines(connection)

    const err = await machines.connect('nope').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HcPortError)
    expect(err).toMatchObject({ kind: 'machine_unknown', method: 'machine.connect', message: 'unknown machine: nope' })
  })

  it('does not expose add, rename, or rm', () => {
    const { connection } = scripted(() => ({ machines: [] }))
    const machines = createHcMachines(connection)

    expect('add' in machines).toBe(false)
    expect('rename' in machines).toBe(false)
    expect('rm' in machines).toBe(false)
  })
})

describe('createHcServer', () => {
  it('returns status from server.status', async () => {
    const statusPayload: StatusResult = {
      core: { id: 'c1', name: 'nas' },
      finished: 2,
      holders: [],
      live: 3,
      pid: 1234,
      uptime_ms: 5678,
      version: '0.1.22',
    }
    const { connection, script } = scripted(() => statusPayload)
    const server = createHcServer(connection)

    const result = await server.status()
    expect(script.calls).toEqual([{ method: 'server.status', params: {} }])
    expect(result).toEqual(statusPayload)
  })

  it('returns OpenRPC document from rpc.discover', async () => {
    const openrpc = { openrpc: '1.2.6', info: { title: 'herdr-core', version: '0.1.22' }, methods: [] }
    const { connection, script } = scripted(() => openrpc)
    const server = createHcServer(connection)

    const result = await server.discover()
    expect(script.calls).toEqual([{ method: 'rpc.discover', params: {} }])
    expect(result).toEqual(openrpc)
  })

  it('does not expose stop or restart', () => {
    const { connection } = scripted(() => ({}))
    const server = createHcServer(connection)

    expect('stop' in server).toBe(false)
    expect('restart' in server).toBe(false)
  })
})
