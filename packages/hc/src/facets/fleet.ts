// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/machine-bridge.ts
// Changed: ported HcMachine and listHcMachines to createHcMachines over facetCall, added machine.connect and createHcServer.

import type { MachineView, StatusResult } from '@factory-floor/hc-client'
import type { HcCaller } from '../adapter.ts'
import { type FacetOptions, facetCall } from './call.ts'

export interface HcMachine {
  id: string
  name: string
  connected: boolean
  why: string | null
}

export interface HcMachines {
  list(): Promise<HcMachine[]>
  connect(machine: string): Promise<HcMachine>
}

export interface HcServer {
  status(): Promise<StatusResult>
  discover(): Promise<Record<string, unknown>>
}

function machineOf(machine: MachineView): HcMachine {
  return {
    id: machine.id,
    name: machine.name,
    connected: machine.state === 'connected',
    why: machine.why ?? (machine.state === 'connected' ? null : machine.state),
  }
}

export function createHcMachines(connection: HcCaller, options?: FacetOptions): HcMachines {
  const call = facetCall(connection, options)
  return {
    async list() {
      const { machines } = await call('machine.list', {})
      return machines.filter((machine) => machine.temporary !== true).map(machineOf)
    },
    async connect(machine) {
      return machineOf(await call('machine.connect', { machine }))
    },
  }
}

export function createHcServer(connection: HcCaller, options?: FacetOptions): HcServer {
  const call = facetCall(connection, options)
  return {
    status() {
      return call('server.status', {})
    },
    discover() {
      return call('rpc.discover', {})
    },
  }
}
