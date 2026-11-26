// Derived from herdrdev/herdr-app@3e6d564 (Apache-2.0), src/hc.rs
// Changed: `check(hello)` and `USES` ported to TypeScript, with the floor's own method set, a 0.1.22 minimum and an optional feature list.
/**
 * Whether a core's hello says it can serve the floor: protocol generation 1, a version at least the
 * oldest the floor works with, and every method the floor calls. Gate on `methods` and `features`
 * for what a core can do; the version is only the floor of what was tested.
 */

import type { HelloInfo } from './connection.ts'
import { HcError } from './errors.ts'
import type { HcMethod } from './hc-api.generated.ts'

/** The supported core API generation; a generation change needs a matching client. */
export const GENERATION = 1
/** The oldest core the floor works with: 0.1.22 has the `docs` subscribe filter and chunked puts (S2 §3.2). */
export const CORE_MIN = '0.1.22'

/** What the floor calls on the core (S2 §15.2): a core without one of them cannot run it. */
export const FLOOR_USES = [
  'server.status',
  'terminal.run',
  'terminal.list',
  'terminal.get',
  'terminal.kill',
  'terminal.rm',
  'terminal.label',
  'terminal.read',
  'terminal.send',
  'terminal.wait',
  'terminal.keys',
  'terminal.interrupt',
  'events.subscribe',
  'doc.get',
  'doc.set',
] as const satisfies readonly HcMethod[]

/** What the agency's own clients call on the core, on top of what the floor uses. */
export const AGENCY_USES = [
  ...FLOOR_USES,
  'terminal.keep',
  'terminal.put',
  'terminal.attach',
  'machine.exec',
  'file.read',
  'file.write',
  'file.edit',
  'machine.list',
  'machine.connect',
  'rpc.discover',
] as const satisfies readonly HcMethod[]

/** Why a running core cannot serve this client. */
export type Mismatch =
  /** older than the oldest core this client works with: update the core */
  | { kind: 'too_old'; have: string; need: string }
  /** a newer generation than this client speaks: update the client */
  | { kind: 'newer'; generation: number }
  /** it lacks methods (or features) the client uses (an unusual build): update the core */
  | { kind: 'missing'; methods: string[]; features: string[] }

export function semver(v: string): [number, number, number] {
  const parts = v.trim().replace(/^hc /, '').split(/[.-]/).map((n) => {
    const value = Number.parseInt(n, 10)
    return Number.isFinite(value) ? value : 0
  })
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

function older(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!
  return false
}

/** Whether a core's hello says it can serve a client that calls `uses` and needs `features`; null when it can. */
export function check(hello: { generation?: number; version?: string; methods?: readonly string[]; features?: readonly string[] }, uses: readonly string[] = FLOOR_USES, features: readonly string[] = [], min = CORE_MIN): Mismatch | null {
  const generation = hello.generation ?? GENERATION
  if (generation > GENERATION) return { kind: 'newer', generation }
  const have = hello.version ?? '0.0.0'
  if (generation < GENERATION || older(semver(have), semver(min))) return { kind: 'too_old', have, need: min }
  const methods = hello.methods ?? []
  const missing = uses.filter((m) => !methods.includes(m))
  const absent = features.filter((f) => !(hello.features ?? []).includes(f))
  return missing.length === 0 && absent.length === 0 ? null : { kind: 'missing', methods: missing, features: absent }
}

/** check() for an HcConnection's hello, as an HcError `incompatible` the caller can log and stop on. */
export function assertCompatible(hello: HelloInfo, uses: readonly string[] = FLOOR_USES, features: readonly string[] = []): void {
  const mismatch = check({ generation: GENERATION, ...hello }, uses, features)
  if (!mismatch) return
  const why = mismatch.kind === 'too_old'
    ? `hc ${mismatch.have} is older than ${mismatch.need}: update the core`
    : mismatch.kind === 'newer'
      ? `hc speaks protocol generation ${mismatch.generation}; this client speaks ${GENERATION}`
      : `hc ${hello.version} lacks ${[...mismatch.methods, ...mismatch.features.map((f) => `feature ${f}`)].join(', ')}`
  throw new HcError('incompatible', why)
}
