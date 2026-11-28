// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dshd-config.ts
// Changed: the dshd block became the hc executor's tunables (floor.jsonc `executor`); pairs became recipes, whose argv
// placeholders, credential refusal and launch snapshot live here; no dshd command, prefix or profile; a step
// recipe (`step.ts`) gets no brief appended.
/**
 * What the hc executor reads of the host config: its tunables (the `executor` block of `floor.jsonc`), and how a recipe
 * (`machine.ts` `Recipe`) becomes the argv and environment of one worker's terminal. Nothing here reads a file, the
 * environment or hc; the executor and the `recipe.check` verb call these.
 */
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { RecipeSnapshot } from '@factory-floor/store'
import type { Machine, Recipe } from '../machine.ts'
import { inherited } from './brief.ts'
import { isStep, stepShapeProblems } from './step.ts'

/** An environment name that looks like a credential: no recipe copies one into a worker, whose environment hc records. */
export const CREDENTIAL_ENV = /KEY|PASSWORD|SECRET|TOKEN/i

/** The executor's tunables: how it watches, briefs, nudges, keeps and relaunches workers. */
export interface ExecutorTunables {
  /** How long one look at a running worker waits before the next, in seconds (events make most looks sooner). */
  watchSeconds: number
  /** Longest brief passed in argv, in bytes of UTF-8; a longer one goes to `stateDir/briefs/<assignment>.json`. */
  briefArgvMaxChars: number
  /** Whether a worker's terminal is removed from hc once its Assignment ended; a recipe's `keep` overrides it. */
  removeEnded: boolean
  /** How long relaunched work waits: after a start for work from before it, and after a cut or lost worker, in seconds. */
  resumeDelaySeconds: number
  /** Work from before a start that is older than this is not launched (it is recorded failed); 0: no age limit. */
  resumeMaxAgeHours: number
  /** Looks in a row that may find a terminal still `spawn_pending` before its Assignment settles as never-ran; 0: no limit. */
  uncertainWatchLimit: number
  /** How long a running worker may sit idle with no report before the floor nudges it, in seconds. */
  idleNudgeSeconds: number
  /** Nudges a worker gets before it needs the person; it is never ended for being idle. */
  idleNudgeMax: number
  /** Infrastructure failures (spawn, lost, cut, never-ran) a Ticket may have in a row before it is recorded failed. */
  infraAttempts: number
  /**
   * How long, at most, the stop of a worker whose own report ended its Ticket waits for that turn to end (its 7501 status
   * leaves `working`), in seconds, so its harness finishes writing the turn (Claude's transcript otherwise ends before the
   * report's own tool call); a program that never reported a 7501 status gets as long to exit by itself; 0 stops it at
   * once, and a person's closure always does.
   */
  stopGraceSeconds: number
}

/** The `executor` block of `floor.jsonc`; every key is optional. */
export const ExecutorTunablesSchema = z.object({
  watchSeconds: z.number().int().min(1).max(600).default(30),
  briefArgvMaxChars: z.number().int().min(1000).max(120_000).default(64_000),
  removeEnded: z.boolean().default(true),
  resumeDelaySeconds: z.number().int().min(0).max(86_400).default(300),
  resumeMaxAgeHours: z.number().int().min(0).max(8760).default(24),
  uncertainWatchLimit: z.number().int().min(0).max(1000).default(10),
  idleNudgeSeconds: z.number().int().min(10).max(86_400).default(600),
  idleNudgeMax: z.number().int().min(0).max(20).default(2),
  infraAttempts: z.number().int().min(1).max(100).default(5),
  stopGraceSeconds: z.number().int().min(0).max(600).default(5),
}).strict()

export const DEFAULT_TUNABLES: ExecutorTunables = ExecutorTunablesSchema.parse({})

/** The executor's tunables from the whole `floor.jsonc` value (its `executor` block, absent: the defaults). */
export function executorTunables(raw: unknown): ExecutorTunables {
  const block = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).executor : undefined
  const parsed = ExecutorTunablesSchema.safeParse(block ?? {})
  if (!parsed.success) {
    throw new Error(`floor.jsonc executor block: ${parsed.error.issues.map(issue => `${['executor', ...issue.path].join('.')}: ${issue.message}`).join('; ')}`)
  }
  return parsed.data
}

/**
 * The placeholders an argv element may hold. `{sessionId}` is filled after the `floor/worker-launch` waterfall; `{model}` is
 * the recipe's own `model`, so the model of a harness is written once and changes in `floor.jsonc` alone.
 */
export const PLACEHOLDERS = ['brief', 'briefFile', 'sessionId', 'mcpConfig', 'worker', 'model'] as const
export type Placeholder = (typeof PLACEHOLDERS)[number]
const PLACEHOLDER = /\{([A-Za-z]+)\}/g

/** The placeholders `argv` names, in order of first use; an unknown one is an error. */
export function placeholdersOf(argv: readonly string[]): Placeholder[] {
  const found = new Set<Placeholder>()
  for (const arg of argv) {
    for (const [, name] of arg.matchAll(PLACEHOLDER)) {
      if (!(PLACEHOLDERS as readonly string[]).includes(name!)) throw new Error(`unknown placeholder {${name}} in argv ${JSON.stringify(arg)}`)
      found.add(name as Placeholder)
    }
  }
  return [...found]
}

/** `argv` with each placeholder in `values` replaced; placeholders without a value stay as written. */
export function fillArgv(argv: readonly string[], values: Partial<Record<Placeholder, string>>): string[] {
  return argv.map(arg => arg.replace(PLACEHOLDER, (whole, name: string) => {
    const value = values[name as Placeholder]
    return value === undefined ? whole : value
  }))
}

/** What a worker's brief is, as argv carries it: the text itself, or the line that points at its file. */
export interface BriefArg {
  /** The brief, or `Read your brief at <file>` when it went to a file. */
  text: string
  /** The brief file, when it went to one. */
  file?: string
}

/**
 * The argv of a recipe's worker before the launch waterfall: a template's `[template, brief]` (hc types the template body
 * and the brief once the program is ready), else the recipe's argv with `{brief}`, `{briefFile}`, `{worker}` and
 * `{mcpConfig}` and `{model}` filled, and the brief appended when the argv names neither brief placeholder and the recipe is not a step
 * (whose argv is its whole command). `{sessionId}` is left for `finishArgv`.
 * @throws when the recipe has neither argv nor template, names an unknown placeholder, or needs a file it was not given.
 */
export function recipeArgv(recipe: Pick<Recipe, 'template' | 'argv' | 'step' | 'model'>, brief: BriefArg, values: { worker: string; mcpConfig?: string }): string[] {
  if (recipe.argv === undefined) {
    if (recipe.template === undefined) throw new Error('a recipe needs argv or a template')
    return [recipe.template, brief.text]
  }
  const used = placeholdersOf(recipe.argv)
  if (used.includes('briefFile') && brief.file === undefined) throw new Error('the recipe reads {briefFile}, but the brief was not written to a file')
  if (used.includes('mcpConfig') && values.mcpConfig === undefined) throw new Error('the recipe reads {mcpConfig}, but no MCP config was written for the worker')
  if (used.includes('model') && recipe.model === undefined) throw new Error('the recipe reads {model}, but names no model')
  const filled = fillArgv(recipe.argv, { brief: brief.text, worker: values.worker, ...recipe.model !== undefined ? { model: recipe.model } : {},
    ...brief.file !== undefined ? { briefFile: brief.file } : {}, ...values.mcpConfig !== undefined ? { mcpConfig: values.mcpConfig } : {} })
  return used.includes('brief') || used.includes('briefFile') || isStep(recipe) ? filled : [...filled, brief.text]
}

/**
 * The argv as the terminal runs it: `{sessionId}` filled from what a harness plugin set on the launch.
 * @throws when the argv still reads `{sessionId}` and no listener set one.
 */
export function finishArgv(argv: readonly string[], sessionId: string | undefined): string[] {
  const left = argv.some(arg => arg.includes('{sessionId}'))
  if (left && sessionId === undefined) throw new Error('the recipe reads {sessionId}, but no floor/worker-launch listener set a session id')
  return left ? fillArgv(argv, { sessionId: sessionId! }) : [...argv]
}

/** The names a recipe would copy from the floor's environment, the floor's own first; credential-shaped names are refused. */
export function passEnvOf(machine: Pick<Machine, 'passEnv'>, recipe: Pick<Recipe, 'passEnv'>): string[] {
  const names = [...new Set([...machine.passEnv, ...recipe.passEnv])]
  const refused = names.filter(name => CREDENTIAL_ENV.test(name))
  if (refused.length) throw new Error(`passEnv names credential-shaped variables, which hc would record with the terminal: ${refused.join(', ')}`)
  return names
}

/**
 * The PATH a worker of `recipe` starts with, as the executor builds its environment: an `env` PATH (the recipe's, else the
 * host's) as written, else the floor's own `env` PATH when `passEnv` names it, without its Nix store entries (`inherited`);
 * none when neither gives one.
 */
export function workerPath(machine: Pick<Machine, 'env' | 'passEnv'>, recipe: Pick<Recipe, 'env' | 'passEnv'>, env: NodeJS.ProcessEnv): string | undefined {
  if (recipe.env.PATH !== undefined || machine.env.PATH !== undefined) return recipe.env.PATH ?? machine.env.PATH
  return [...machine.passEnv, ...recipe.passEnv].includes('PATH') ? inherited(['PATH'], env).PATH : undefined
}

/** What a recipe was when an Assignment launched: the argv it ran and the names (never the values) of its environment. */
export function snapshotOf(recipe: Pick<Recipe, 'model' | 'effort'>, argv: readonly string[], env: Record<string, string>): RecipeSnapshot {
  return { argv: [...argv], env: Object.keys(env).sort(), ...recipe.model ? { model: recipe.model } : {}, ...recipe.effort ? { effort: recipe.effort } : {} }
}

/**
 * What is wrong with one recipe, for `agency recipe check` and the launch: each problem as one line, none when it can
 * launch. `templates` are the names hc lists (`templates.list`), when known.
 */
export function recipeProblems(name: string, recipe: Recipe, machine: Pick<Machine, 'passEnv'>, templates?: readonly string[]): string[] {
  const problems: string[] = []
  if (recipe.argv === undefined && recipe.template === undefined) problems.push(`${name}: needs argv or a template`)
  if (recipe.argv !== undefined && recipe.template !== undefined) problems.push(`${name}: names both argv and a template; give one`)
  if (recipe.argv !== undefined && recipe.argv.length === 0) problems.push(`${name}: argv is empty`)
  if (recipe.argv !== undefined) {
    try {
      if (placeholdersOf(recipe.argv).includes('model') && recipe.model === undefined) problems.push(`${name}: argv reads {model}, but the recipe names no model`)
    } catch (error) { problems.push(`${name}: ${(error as Error).message}`) }
  }
  if (recipe.template !== undefined && templates !== undefined && !templates.includes(recipe.template)) {
    problems.push(`${name}: hc has no template ${recipe.template} (it has ${templates.join(', ') || 'none'})`)
  }
  if (recipe.cwd !== undefined && !isAbsolute(recipe.cwd)) problems.push(`${name}: cwd ${recipe.cwd} is not an absolute path`)
  try { passEnvOf(machine, recipe) } catch (error) { problems.push(`${name}: ${(error as Error).message}`) }
  for (const key of Object.keys(recipe.env)) if (CREDENTIAL_ENV.test(key)) problems.push(`${name}: env ${key} looks like a credential, which hc would record`)
  for (const problem of stepShapeProblems(recipe)) problems.push(`${name}: ${problem}`)
  return problems
}
