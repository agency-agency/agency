/**
 * The `brain` Cordis plugin (plan P2 F18): the brain and the other standing workers. It attaches brain delivery to the
 * floor (candidate cards through `assessor.useDeliver`, and the `relay` and `notice` effect handlers, which the
 * composition leaves to it) and answers the control methods `up`, `down` and `worker.adopt`. Without this row a floor has
 * no brain: candidates wait for a person (`agency eval decide`), relays and notices wait in their queue, and `agency up`
 * answers `not_found`. A row names it `@factory-floor/floor/brain`; it provides no service.
 */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { installStanding } from '@factory-floor/control/standing'
import type {} from '@factory-floor/control/plugin'
import { caller } from '@factory-floor/hc'
import type {} from '@factory-floor/hc/service'
import { writeMcpConfig } from '@factory-floor/mcp/config'
import { attachBrain, BrainDelivery } from './app/brain.ts'
import { Standing } from './app/standing.ts'
import type { StandingWorker } from './machine.ts'
import type { FloorRuntime, WorkerLaunch } from './runtime-types.ts'
import type {} from './index.ts'

export const name = 'brain'
export const inject = ['orchestrator', 'hc', 'control']

export interface Config {}
export const Config: Schema<Config> = Schema.object({})

/** The first thing a fresh brain reads, before its prompt. */
export const BRAIN_NOTE = 'You are the brain of the agency floor: a standing worker in an hc terminal. What the floor has for you is typed into this '
  + 'terminal as one line of JSON: a candidate card (`kind: candidate`, with its `eval_id`), a worker report or question, a follow_up, or a '
  + 'notice. Assess and route each with your orchestrator_* tools, then end your turn; the next line arrives by itself.'
/** The first thing a fresh standing helper reads. */
export const HELPER_NOTE = 'You are a standing helper of the agency floor in an hc terminal, with no Ticket of your own. A person or the brain '
  + 'types what it needs from you into this terminal.'

/** A fresh standing worker's brief: for the brain, its note and the brain's composed prompt. */
export function standingBrief(runtime: Pick<FloorRuntime, 'prompts'>, worker: StandingWorker): string {
  if (worker.role !== 'brain') return `${HELPER_NOTE}\n`
  return `${BRAIN_NOTE}\n\n${runtime.prompts.compose(runtime.prompts.current().config, 'orchestrator')}\n`
}

export function apply(ctx: Context): void {
  const runtime = ctx.orchestrator
  const hc = ctx.hc.portAs(caller(runtime.masterId))
  const core = () => ctx.hc.state.connected ? ctx.hc.state.core?.id ?? null : null
  const delivery = new BrainDelivery({ store: runtime.store, masterId: runtime.masterId, hc, core, log: ctx.logger })
  ctx.effect(() => attachBrain(runtime, delivery), 'brain delivery')
  const standing = new Standing({
    store: runtime.store, machine: runtime.machine, masterId: runtime.masterId, hc, socket: ctx.control.path, workerSocket: ctx.control.workerPath, log: ctx.logger,
    brief: worker => standingBrief(runtime, worker),
    async launch<T>(launch: WorkerLaunch, run: (launch: WorkerLaunch) => Promise<T>): Promise<T> {
      let ran: { value: T } | undefined
      await ctx.waterfall('floor/worker-launch', launch, async () => { ran = { value: await run(launch) } })
      if (!ran) throw new Error(`A floor/worker-launch listener stopped the launch of ${launch.worker}`)
      return ran.value
    },
    mcpConfig: (id, env) => writeMcpConfig(runtime.stateDir, id, { env }),
    started: worker => { ctx.emit('floor/worker-started', worker) },
    ended: worker => { ctx.emit('floor/worker-ended', worker) },
  })
  ctx.effect(() => installStanding(ctx.control, standing), 'standing worker methods')
  ctx.logger.info('brain delivery attached; standing workers: %s', standing.entries().map(entry => `${entry.name} (${entry.role})`).join(', ') || 'none')
}
