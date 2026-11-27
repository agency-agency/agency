// Who a control connection is (plan P2 §2.7, S4 §7.4). A `hello` with no terminal is the floor's person: the socket is
// 0600 in a 0700 directory, the same trust as hc's own socket. A `hello` with a terminal (the `HC_TERMINAL_ID` hc sets in
// every terminal, or the worker name) is one of the floor's workers: its hc binding (an Assignment's worker) or its
// standing binding (the brain), found by address or name on the core hc follows, and proved by the launch token whose
// sha256 the binding holds. A worker's identity carries its own Ticket and Assignment, so nothing it sends can name another.
// The worker-only socket (`<profile>.worker.sock`, R22) resolves with `resolveWorkerHello`: there a `hello` must name a
// terminal and prove it with the token, and only a Ticket's worker gets an identity, so a sandbox that lets a worker reach
// that socket does not hand it the person's authority, nor the brain's for a brain token it read.
import { z } from 'zod'
import { KV, type HcBinding, type Store, type WorkerBinding } from '@factory-floor/store'
import type { CallerIdentity } from '@factory-floor/floor/runtime-types'
import { verifyToken } from '@agency/rpc'
import { ControlError } from '@agency/rpc'
import type { HelloResult } from '../protocol.ts'
import type { ControlCaller } from './router.ts'

export const HelloSchema = z.object({
  terminal: z.string().trim().min(1).max(128).optional(),
  token: z.string().min(1).max(256).optional(),
}).strict()

export interface IdentityHost {
  readonly store: Pick<Store, 'get' | 'keys' | 'db'>
  readonly masterId: string
  readonly version: string
  /** The id of the hc core the floor follows now, or null while it follows none. */
  core(): string | null
}

type Match =
  | { kind: 'hc'; assignment: string; binding: HcBinding }
  | { kind: 'standing'; binding: WorkerBinding }

/** The live bindings that `terminal` names, on the core hc follows when it follows one. */
function matches(host: IdentityHost, terminal: string): Match[] {
  const core = host.core()
  const onCore = (binding: { core: string }) => core === null || binding.core === core
  const found: Match[] = []
  for (const key of host.store.keys(KV.hc.binding)) {
    const binding = host.store.get(key)
    if (!binding || binding.state === 'ended' || !onCore(binding) || (binding.address !== terminal && binding.name !== terminal)) continue
    found.push({ kind: 'hc', assignment: key.slice(KV.hc.binding.prefix.length), binding })
  }
  for (const key of host.store.keys(KV.workers.binding)) {
    const binding = host.store.get(key)
    if (binding && onCore(binding) && (binding.address === terminal || binding.worker === terminal)) found.push({ kind: 'standing', binding })
  }
  return found
}

/** The Ticket an Assignment belongs to. */
function ticketOf(store: IdentityHost['store'], assignment: string): string | undefined {
  const row = store.db.prepare(`SELECT t.id AS id FROM ticket t, json_each(t.value, '$.assignments') a
    WHERE json_extract(a.value, '$.id') = ? LIMIT 1`).get(assignment) as { id?: string } | undefined
  return row?.id
}

const refused = (message: string, hint?: string) => new ControlError('forbidden', message, hint === undefined ? {} : { hint })

/**
 * Resolves a `hello`: no terminal is the person; a terminal is the worker or the brain its binding names, once its token
 * matches the binding's.
 * @throws ControlError `invalid_params` for malformed params; `forbidden` for an unknown terminal, a missing or wrong token,
 * or a standing helper (which has no Ticket and is not the brain); `conflict` when the token matches two bindings.
 */
export function resolveHello(host: IdentityHost, params: unknown): { identity: ControlCaller; result: HelloResult } {
  const parsed = HelloSchema.safeParse(params ?? {})
  if (!parsed.success) throw new ControlError('invalid_params', z.prettifyError(parsed.error))
  const { terminal, token } = parsed.data
  const floor = { id: host.masterId, version: host.version }
  if (terminal === undefined) {
    if (token !== undefined) throw new ControlError('invalid_params', 'a launch token comes with the terminal it was issued for')
    return { identity: { identity: { role: 'person' }, hello: { role: 'person', floor } }, result: { role: 'person', floor } }
  }
  const found = matches(host, terminal)
  if (!found.length) {
    throw refused(`terminal ${terminal} is not a worker of this floor (${host.masterId})`,
      'a worker runs in the terminal the floor launched or bound; outside one, leave out the terminal to act as the person')
  }
  if (token === undefined) throw refused(`worker ${terminal} must present its launch token`, `read it from $AGENCY_FLOOR_TOKEN_FILE (or $AGENCY_FLOOR_LAUNCH_FILE, its scrub-proof name)`)
  const proved = found.filter(match => match.binding.tokenSha256 !== undefined && verifyToken(token, match.binding.tokenSha256))
  if (!proved.length) throw refused(`the launch token does not match worker ${terminal}`)
  if (proved.length > 1) throw new ControlError('conflict', `the launch token matches ${proved.length} bindings of ${terminal}`)
  const match = proved[0]!
  let identity: CallerIdentity
  let result: HelloResult
  if (match.kind === 'hc') {
    const ticket = match.binding.ticket ?? ticketOf(host.store, match.assignment)
    if (ticket === undefined) throw refused(`worker ${match.binding.name} has no Ticket on this floor`)
    identity = { role: 'worker', worker: match.binding.name, ticket, assignment: match.assignment }
    result = { role: 'worker', worker: match.binding.name, ticket, assignment: match.assignment, recipe: match.binding.recipe, floor }
  } else {
    if (match.binding.role !== 'brain') {
      throw refused(`${match.binding.worker} is a standing helper: it has no Ticket and is not the brain, so it has no control identity`)
    }
    identity = { role: 'brain', worker: match.binding.worker }
    result = { role: 'brain', worker: match.binding.worker, recipe: match.binding.recipe, floor }
  }
  return { identity: { identity, hello: result }, result }
}

/**
 * Resolves a `hello` on the worker-only socket: a terminal and its launch token, proving a worker of a Ticket. No terminal
 * (the person's hello, and the implicit one before a first call that is not `hello`), no token, a wrong token and the brain
 * are refused, so nothing on that socket acts as the person or the brain.
 * @throws ControlError `forbidden` for each refusal, and what `resolveHello` throws.
 */
export function resolveWorkerHello(host: IdentityHost, params: unknown): { identity: ControlCaller; result: HelloResult } {
  const parsed = HelloSchema.safeParse(params ?? {})
  if (!parsed.success) throw new ControlError('invalid_params', z.prettifyError(parsed.error))
  const person = 'the person uses the floor\'s own socket; a worker sends its HC_TERMINAL_ID and the token in $AGENCY_FLOOR_LAUNCH_FILE'
  if (parsed.data.terminal === undefined) throw refused('the worker socket takes no hello without a terminal and its launch token', person)
  if (parsed.data.token === undefined) throw refused(`worker ${parsed.data.terminal} must present its launch token on the worker socket`, person)
  const outcome = resolveHello(host, parsed.data)
  if (outcome.identity.identity.role !== 'worker') {
    throw refused(`${outcome.result.worker ?? parsed.data.terminal} is the brain: the worker socket serves the workers of Tickets only`,
      'the brain reaches the floor on the floor\'s own socket')
  }
  return outcome
}
