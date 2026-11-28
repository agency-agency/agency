/**
 * The vendored interpreter (`@factory-floor/workflow`) seen through the engine: its run events as `workflow/*` events, and a
 * script's meta as the engine's `WorkflowMeta`. A provider that runs `runWorkflow` passes `engineSink(info, emit)` as the
 * run's `events`; the sink only observes, so keys, cids and the journal are the interpreter's own.
 *
 * Moved from `@factory-floor/wfc-y7` (WJ), where the judge settled these rules by running code:
 * - One `agent-start` per logical `agent()` call (its first attempt) and one `agent-end` when it settles, `ok` for a value
 *   and `failed` for a null or a failure. A resume hit, a replayed failure or a budget refusal starts no agent and emits
 *   neither.
 * - `run_start` and `run_end` are dropped, nested runs' included: the engine owns `workflow/start` and `workflow/end`.
 * - `terminal` and `assignment` are empty: the interpreter does not know them; the floor's executor binds them later.
 */
import { extractMeta, type EventSink, type RunEvent } from '@factory-floor/workflow'
import type { WorkflowAgentInfo, WorkflowEmit, WorkflowMeta, WorkflowRunInfo } from './types.ts'

/** The interpreter's run events of one run as `workflow/*` events on the engine. */
export function engineSink(info: WorkflowRunInfo, emit: WorkflowEmit): EventSink {
  const queued = new Map<number, { label: string | undefined; phase: string | undefined }>()
  const open = new Map<number, WorkflowAgentInfo>()
  return {
    emit(ev: RunEvent): void {
      switch (ev.type) {
        case 'phase':
          emit('workflow/phase', info, ev.title)
          return
        case 'log':
          emit('workflow/log', info, ev.message)
          return
        case 'agent_queued':
          queued.set(ev.index, { label: ev.label, phase: ev.phase })
          return
        case 'agent_started': {
          if (open.has(ev.index)) return
          const q = queued.get(ev.index)
          const agent: WorkflowAgentInfo = {
            seq: ev.index,
            label: q?.label ?? `#${ev.index}`,
            ...(q?.phase !== undefined && { phase: q.phase }),
            terminal: '',
            assignment: '',
          }
          open.set(ev.index, agent)
          emit('workflow/agent-start', info, agent)
          return
        }
        case 'agent_cached':
          // A resume hit settles here and starts no agent.
          queued.delete(ev.index)
          return
        case 'agent_done': {
          // A replayed failure or a budget refusal settles without having started: it is dropped with no agent-end.
          queued.delete(ev.index)
          const agent = open.get(ev.index)
          if (agent === undefined) return
          open.delete(ev.index)
          emit('workflow/agent-end', info, { ...agent, outcome: ev.state === 'done' ? 'ok' : 'failed' })
          return
        }
        default:
          return
      }
    },
  }
}

/** The engine's meta for a script, from the interpreter's own parse of it: a provider does not check it again. */
export function engineMeta(script: string): WorkflowMeta {
  const { meta } = extractMeta(script)
  return {
    name: meta.name,
    description: meta.description,
    ...(meta.phases !== undefined && {
      phases: meta.phases.map((p) => ({ title: p.title, ...(p.detail !== undefined && { detail: p.detail }) })),
    }),
  }
}
