// The coverage yardstick for the `hc` service (H16): every one of hc's 36 methods is accounted for exactly once.
// A `via` entry names a member path on `HcService`, resolved on `hc` in coverage.spec.ts, whose value is a
// function; a `rawOnly` entry names a method the service never calls, with the reason why. coverage.spec.ts
// asserts the `HC_COVERAGE` keys match `HC_METHODS` one-to-one, counts 27 `via` and 9 `rawOnly`, and resolves
// each `via` path on a booted, core-less service.
import type { HcMethod } from '@factory-floor/hc-client'

export type HcCoverageEntry = { via: string } | { rawOnly: string }

export const HC_COVERAGE: Record<HcMethod, HcCoverageEntry> = {
  hello: { via: 'port.hello' },
  'server.status': { via: 'server.status' },
  'server.stop': { rawOnly: 'forbidden from an agent session by fleet policy' },
  'server.restart': { rawOnly: 'forbidden from an agent session by fleet policy' },
  'terminal.run': { via: 'launch' },
  'templates.list': { via: 'port.templates' },
  'terminal.list': { via: 'port.list' },
  'terminal.get': { via: 'port.get' },
  'terminal.kill': { via: 'port.kill' },
  'terminal.rm': { via: 'port.rm' },
  'terminal.keep': { via: 'keep' },
  'terminal.label': { via: 'port.label' },
  'terminal.read': { via: 'waits.screen' },
  'terminal.attach': { via: 'attach' },
  'terminal.send': { via: 'port.send' },
  'terminal.wait': { via: 'waits.wait' },
  'terminal.keys': { via: 'input.keys' },
  'terminal.interrupt': { via: 'input.interrupt' },
  'terminal.put': { via: 'put' },
  'terminal.put_begin': { rawOnly: 'between-cores chunked transfer protocol' },
  'terminal.put_chunk': { rawOnly: 'between-cores chunked transfer protocol' },
  'terminal.put_finish': { rawOnly: 'between-cores chunked transfer protocol' },
  'terminal.put_abort': { rawOnly: 'between-cores chunked transfer protocol' },
  'machine.exec': { via: 'exec' },
  'file.read': { via: 'files.read' },
  'file.write': { via: 'files.write' },
  'file.edit': { via: 'files.edit' },
  'doc.get': { via: 'docs.get' },
  'doc.set': { via: 'docs.set' },
  'events.subscribe': { via: 'stream' },
  'machine.add': { rawOnly: 'fleet topology is host-managed, not agency-managed' },
  'machine.list': { via: 'machines.list' },
  'machine.connect': { via: 'machines.connect' },
  'machine.rename': { rawOnly: 'fleet topology is host-managed, not agency-managed' },
  'machine.rm': { rawOnly: 'fleet topology is host-managed, not agency-managed' },
  'rpc.discover': { via: 'server.discover' },
}
