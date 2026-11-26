/**
 * The run's entry tree: one Loader row per agent() invocation, in invocation order, written to `workflow.yml` in
 * the dialect cordis-plugin-include reads (YAML with the `!!js` tag, `entryListSchema`). A row names the step
 * builtin and carries the step in its config: key, label, phase, prompt, opts, state and, once settled, result.
 */
import yaml from 'js-yaml'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import type { WfcAgentOpts } from '@factory-floor/wfc-harness'

/** The Loader builtin key of the step plugin; rows name it `cordis:wfc-step`. */
export const STEP_BUILTIN = 'wfc-step'
export const STEP_ROW_NAME = `cordis:${STEP_BUILTIN}`

export type StepState = 'pending' | 'done' | 'failed'

export interface StepConfig {
  /** The row id (`s<n>`), repeated in the config because a plugin's apply sees only its config. */
  readonly step: string
  readonly key: string
  /** The script that made the call: the top-level script's meta name, or the `workflow()` ref of a child. */
  readonly script: string
  readonly label?: string
  readonly phase?: string
  readonly prompt: string
  readonly opts: WfcAgentOpts
  readonly state: StepState
  readonly result?: unknown
  readonly agentId?: string
  /** Answered from the resume journal, not dispatched. */
  readonly cached?: true
}

export interface StepRow {
  readonly id: string
  readonly name: string
  readonly config: StepConfig
}

export function dumpTree(rows: readonly StepRow[]): string {
  return yaml.dump(rows, { schema: entryListSchema, lineWidth: -1, noRefs: true })
}

export function loadTree(text: string): StepRow[] {
  const data = yaml.load(text, { schema: entryListSchema })
  if (!Array.isArray(data)) throw new Error('workflow.yml: the tree must be a top-level list of rows')
  return data.map((row: unknown, i: number) => {
    const r = row as Partial<StepRow> | null
    if (r === null || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.config !== 'object' || r.config === null) {
      throw new Error(`workflow.yml: row ${i + 1} needs an id and a config`)
    }
    return { id: r.id, name: typeof r.name === 'string' ? r.name : STEP_ROW_NAME, config: r.config }
  })
}

/** JSON with object keys sorted, so a row edited in the file compares equal to the live one when nothing changed. */
export function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort)
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]))
    }
    return v
  }
  return JSON.stringify(sort(value)) ?? 'null'
}
