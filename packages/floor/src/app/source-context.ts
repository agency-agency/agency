// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/source-context.ts
// Changed: the context carries `machine` and no setup gate or setup problems; imports re-pointed.
/** Scoped runtime context exposed to each Source kind, isolating Sources from direct Store or Engine access. */
import type { EngineForSources, ReceiveResult, Trigger } from '@factory-floor/core'
import type { Commands } from '../infra/commands.ts'
import type { Machine } from '../machine.ts'
import type { SourceContext } from '../sources/host.ts'
import { sourceId } from '../sources/kind.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import type { Outbox } from './outbox.ts'
import type { Store } from '@factory-floor/store'

export interface SourceContextDeps {
  readonly store: Pick<Store, 'atomic' | 'get' | 'set' | 'delete' | 'keys' | 'threads' | 'tickets' | 'triggers' | 'decisions' | 'read'>
  readonly outbox: Pick<Outbox, 'send'>
  readonly engine: Pick<EngineForSources, 'bindThread' | 'threadClosed'>
  readonly commands: Commands
  readonly sources: SourceRegistry
  readonly machine: Machine
  readonly ready: Promise<void>
  /** Hands a Trigger to the Engine and schedules the pass that assesses it. */
  receive(trigger: Trigger): ReceiveResult | Promise<ReceiveResult>
}

/**
 * Builds the context for one Source instance. Health reports are restricted to entries declared by its kind and
 * bound to the active registration, becoming no-ops once unregistered.
 */
export function sourceContextOf(deps: SourceContextDeps, kind: { kind: string; id?: string | undefined; health: readonly string[] }): SourceContext {
  const { store } = deps
  const health = deps.sources.healthEntries(kind.health)
  return {
    machine: deps.machine,
    commands: deps.commands,
    ready: deps.ready,
    config: <C extends Record<string, unknown>>(id: string) => {
      const instance = deps.sources.instance<C>(id)
      return instance?.enabled ? instance.config : undefined
    },
    receive: trigger => deps.receive(trigger),
    atomic: work => store.atomic(work),
    state: {
      get: name => store.get(name),
      set: (name, value) => { if (value === undefined) store.delete(name); else store.set(name, value) },
      keys: prefix => store.keys(prefix),
    },
    threads: {
      get: key => store.threads.get(key),
      subscribed: source => store.read.subscribedThreads(source),
      describe: (key, description) => store.threads.describe(key, description),
      patch: (key, meta) => { store.threads.patchMeta(key, meta) },
    },
    tickets: {
      get: id => store.tickets.get(id),
      open: () => store.tickets.open(),
      bindThread: (id, thread, own) => { deps.engine.bindThread(id, thread, own) },
      threadClosed: (thread, outcome, at) => { deps.engine.threadClosed(thread, outcome, at) },
    },
    triggers: {
      get: id => store.triggers.get(id),
      latest: thread => store.read.threadTriggers(thread, 1)[0],
      decision: id => { const decided = store.triggers.disposition(id)?.decisionId; return decided ? store.decisions.get(decided) : undefined },
    },
    notify: message => { deps.outbox.send(message) },
    report: (entry, value) => {
      if (!kind.health.includes(entry)) throw new Error(`The ${sourceId(kind)} Source has no health entry ${entry}`)
      health.get(entry)?.set(value)
    },
  }
}
