/**
 * The `standing` Cordis plugin (plan P2 F18): the standing workers of `floor.jsonc` (`standing`), which have no Ticket and
 * which a person keeps up with `agency up`, `agency down` and `agency worker adopt`. It answers those three control methods;
 * without its row they answer `not_found`. A row names it `@factory-floor/floor/standing`; it provides no service. No agent
 * gates admission: a standing worker is a helper a person or a worker may type to, never a part of the floor's decisions.
 */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { installStanding } from '@factory-floor/control/standing'
import type {} from '@factory-floor/control/plugin'
import { caller } from '@factory-floor/hc'
import type {} from '@factory-floor/hc/service'
import { writeMcpConfig } from '@factory-floor/mcp/config'
import { Standing } from './app/standing.ts'
import type { WorkerLaunch } from './runtime-types.ts'
import type {} from './index.ts'

export const name = 'standing'
export const inject = ['orchestrator', 'hc', 'control']
/** What a standing worker that takes Tickets reads besides it. */
export const TAKES_NOTE = ' The floor may type a Ticket\'s brief into this terminal, one at a time; work it as any worker would and finish it with '
  + 'your report: the `orchestrator_report` tool, or `agency report <state> <summary>` where you do not have it. The floor accepts it '
  + 'only for the Ticket it typed. This terminal was started before that Ticket, so its environment lacks the Ticket\'s variables '
  + '(AGENCY_TICKET_NAME and the rest): use the values the brief lists. Between Tickets you are a helper again.'

export interface Config {}
export const Config: Schema<Config> = Schema.object({})

/** The first thing a fresh standing helper reads. */
export const HELPER_NOTE = 'You are a standing helper of the agency floor in an hc terminal, with no Ticket of your own. A person or a worker '
  + 'types what it needs from you into this terminal.'

export function apply(ctx: Context): void {
  const runtime = ctx.orchestrator
  const hc = ctx.hc.portAs(caller(runtime.masterId))
  const standing = new Standing({
    store: runtime.store, machine: runtime.machine, masterId: runtime.masterId, hc, socket: ctx.control.path, workerSocket: ctx.control.workerPath, log: ctx.logger,
    brief: worker => `${HELPER_NOTE}${worker.takesTickets ? TAKES_NOTE : ''}\n`,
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
  ctx.logger.info('standing workers: %s', standing.entries().map(entry => entry.name).join(', ') || 'none')
}
