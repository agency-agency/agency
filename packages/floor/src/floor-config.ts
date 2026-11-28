/**
 * The host config, `floor.jsonc` (default `~/.config/agency/factory-floor/floor.jsonc`, never in dotfiles), read once at
 * start into the `Machine` every module reads: the owner, the recipes workers run under, the worker defaults, the prompt size bound
 * and the standing workers (`standing`). Blocks other parts own (the executor's tunables) stay in `raw` for them; this
 * reader refuses only what it reads. Nothing here is a secret: env values are recorded with each terminal. `recipe.reload`
 * reads the file again and swaps only the recipes and `defaultRecipe` (`reloadRecipes`); every other block waits for a restart.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse, printParseErrorCode, type ParseError } from 'jsonc-parser'
import { z } from 'zod'
import { LOCK_STALE_MS } from '@factory-floor/store'
import { LIMITS } from './limits.ts'
import { isValidName } from './executor/names.ts'
import { recipeProblems } from './executor/recipes.ts'
import { isStep, stepShapeProblems } from './executor/step.ts'
import type { LoadedConfig, Machine, Recipe, RecipeReload, StandingWorker } from './machine.ts'

/** Where the floor reads its host config when the row names none. */
export const DEFAULT_CONFIG_PATH = join(homedir(), '.config', 'agency', 'factory-floor', 'floor.jsonc')
/** An environment name that looks like a credential, which `passEnv` never copies into a worker. */
export const CREDENTIAL_NAME = /KEY|PASSWORD|SECRET|TOKEN/i

const Absolute = z.string().refine(isAbsolute, 'An absolute path')
const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'An environment variable name')
const PassEnv = z.array(EnvName.superRefine((name, ctx) => {
  if (CREDENTIAL_NAME.test(name)) ctx.addIssue({ code: 'custom', message: `${name} looks like a credential; the floor never copies one into a worker` })
})).default([])
const Env = z.record(EnvName, z.string()).default({})

/** Why a recipe's `maxWorkers`, the per-recipe worker cap the floor no longer has, is refused. */
const RETIRED_MAX_WORKERS = 'maxWorkers is retired: no number limits how many workers run, so delete the line'

/** One recipe as `floor.jsonc` states it (`machine.ts` `Recipe`). */
export const RecipeSchema: z.ZodType<Recipe, unknown> = z.object({
  harness: z.string().trim().min(1),
  template: z.string().trim().min(1).optional(),
  argv: z.array(z.string()).min(1).optional(),
  cwd: Absolute.optional(),
  env: Env,
  passEnv: PassEnv,
  model: z.string().trim().min(1).optional(),
  effort: z.string().trim().min(1).optional(),
  keep: z.boolean().optional(),
  reportsStatus: z.boolean().default(false),
  step: z.boolean().optional(),
  tailLines: z.number().int().min(1).max(2000).optional(),
  use_when: z.string().default(''),
  caveat: z.string().default(''),
  maxWorkers: z.never({ error: RETIRED_MAX_WORKERS }).optional(),
}).strict().refine(recipe => recipe.argv !== undefined || recipe.template !== undefined, 'A recipe needs argv or a template')
  .superRefine((recipe, ctx) => {
    for (const problem of stepShapeProblems(recipe)) ctx.addIssue({ code: 'custom', message: problem })
    if (recipe.tailLines !== undefined && !isStep(recipe)) ctx.addIssue({ code: 'custom', message: 'tailLines is read only by a step recipe (step: true)' })
  })

/** One standing worker as `floor.jsonc` states it (`machine.ts` `StandingWorker`). */
export const StandingWorkerSchema: z.ZodType<StandingWorker, unknown> = z.object({
  name: z.string().refine(isValidName, 'An hc terminal name: 1-32 of [a-z0-9-_.], starting alphanumeric, not id-shaped'),
  role: z.literal('worker', { error: 'a standing worker is a helper with role worker; the floor has no brain' }).default('worker'),
  recipe: z.string().min(1),
  cwd: Absolute.optional(),
  resume: z.array(z.string()).min(1).refine(argv => argv.some(arg => arg.includes('{sessionId}')), 'A resume argv holds {sessionId}').optional(),
  takesTickets: z.boolean().optional(),
}).strict()
/** The standing workers: unique names. */
export const StandingSchema = z.array(StandingWorkerSchema).default([]).superRefine((workers, ctx) => {
  const names = new Set<string>()
  for (const [index, worker] of workers.entries()) {
    if (names.has(worker.name)) ctx.addIssue({ code: 'custom', message: `the standing worker ${worker.name} is named twice`, path: [index, 'name'] })
    names.add(worker.name)
  }
})

/** The blocks of `floor.jsonc` this reader owns; any other top-level block is left to its part. */
export const FloorConfigSchema = z.object({
  owner: z.object({ id: z.string().trim().min(1), name: z.string().trim().min(1).optional() }).strict(),
  recipes: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/, 'A recipe name: lowercase words joined by -'), RecipeSchema)
    .refine(recipes => Object.keys(recipes).length > 0, 'At least one recipe'),
  defaultRecipe: z.string(),
  cwd: Absolute.default(homedir()),
  env: Env,
  passEnv: PassEnv,
  promptMaxChars: z.number().int().min(LIMITS.promptMaxChars.min).max(LIMITS.promptMaxChars.max).default(100_000),
  standing: StandingSchema,
}).loose().superRefine((config, ctx) => {
  if (!Object.hasOwn(config.recipes, config.defaultRecipe)) {
    ctx.addIssue({ code: 'custom', message: `defaultRecipe ${config.defaultRecipe} names no recipe`, path: ['defaultRecipe'] })
  }
  for (const [index, worker] of config.standing.entries()) {
    if (!Object.hasOwn(config.recipes, worker.recipe)) {
      ctx.addIssue({ code: 'custom', message: `the standing worker ${worker.name} names no recipe ${worker.recipe}`, path: ['standing', index, 'recipe'] })
    }
  }
})

/**
 * The exit code of a start that failed on its configuration (sysexits EX_CONFIG): `factory-floor.service` sets
 * `RestartPreventExitStatus=78`, so a floor.jsonc that cannot be read, or a row naming a retired key, is not restarted in a
 * loop. The launcher reads it from the error's `exitCode` (`startExitCode` in `@factory-floor/boot`); any other start
 * failure exits 1, and the unit restarts it.
 */
export const EXIT_CONFIG = 78

/** A configuration the floor cannot start on: a `floor.jsonc` that cannot be read or holds no floor, or a row naming a retired key. */
export class FloorConfigError extends Error {
  readonly exitCode = EXIT_CONFIG
}

/**
 * How long the scheduled Source waits for the inbox lock a killed floor left to go stale: past `LOCK_STALE_MS`, as DSH's
 * deployment default (35 s). The store's own state directory lock is the `store` row's `lockWaitMs`.
 */
const INBOX_LOCK_WAIT_MS = LOCK_STALE_MS + 5_000

/** The host config read from `text`: the `Machine` for the floor whose state lives in `stateDir`, and every block as written. */
export function floorConfig(text: string, stateDir: string, path = 'floor.jsonc'): { machine: Machine; raw: Record<string, unknown> } {
  const errors: ParseError[] = []
  const raw: unknown = parse(text, errors, { allowTrailingComma: true, disallowComments: false })
  if (errors.length) {
    const first = errors[0]!
    throw new FloorConfigError(`${path} is not JSONC: ${printParseErrorCode(first.error)} at offset ${first.offset}`)
  }
  const parsed = FloorConfigSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map(issue => `${issue.path.join('.') || '(top)'}: ${issue.message}`).join('; ')
    throw new FloorConfigError(`${path} is not a floor config: ${issues}`)
  }
  const { owner, recipes, defaultRecipe, cwd, env, passEnv, promptMaxChars, standing } = parsed.data
  const machine: Machine = { stateDir, lockWaitMs: INBOX_LOCK_WAIT_MS, promptMaxChars,
    owner: owner.name ? { id: owner.id, name: owner.name } : { id: owner.id }, recipes, defaultRecipe, cwd, env, passEnv, standing }
  return { machine, raw: raw as Record<string, unknown> }
}

/** Reads `floor.jsonc` at `path`; a missing or unreadable file is a `FloorConfigError` naming it. */
export function readFloorConfig(path: string, stateDir: string): { machine: Machine; raw: Record<string, unknown> } {
  let text: string
  try { text = readFileSync(path, 'utf8') } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new FloorConfigError(code === 'ENOENT'
      ? `No floor config at ${path}: write one (packages/service/examples/floor.jsonc shows every block) or point configPath at it`
      : `Cannot read the floor config ${path}: ${String(error)}`)
  }
  return floorConfig(text, stateDir, path)
}

/**
 * A `recipe.reload` the floor refused, so it keeps the recipes it has: `invalid_params` for a file it cannot load (its
 * problems in `data`), `unavailable` for a floor started without one. The control router answers with `kind`, `data`, `hint`.
 */
export class RecipeReloadRefused extends FloorConfigError {
  readonly data: { path?: string; problems: string[] }
  constructor(readonly kind: 'invalid_params' | 'unavailable', message: string, data: { path?: string; problems: string[] }, readonly hint?: string) {
    super(message)
    this.data = data
  }

  /** The refusal of the file at `path`, which `problems` say is broken; the floor keeps its `keeps` recipes. */
  static ofFile(path: string, problems: string[], keeps: number): RecipeReloadRefused {
    return new RecipeReloadRefused('invalid_params', `${path} was not loaded: ${problems.join('; ')}; the floor keeps its ${keeps} recipe${keeps === 1 ? '' : 's'}`,
      { path, problems }, 'fix the file and reload again; agency recipe ls lists the recipes the floor still runs')
  }
}

/** The blocks a reload applies; every other block of the file is read only at start. */
const RELOADED = ['recipes', 'defaultRecipe'] as const

/**
 * `recipe.reload`: reads `file.path` again with the parser of the start, checks every recipe with `recipeProblems` and that
 * each standing worker still finds its recipe, then swaps `machine.recipes` and `machine.defaultRecipe` in one synchronous
 * step, so no launch sees one without the other. Running workers keep the argv their binding froze; launches from now on,
 * relaunches included, read the new recipes. `standing`, `executor` and the other blocks are not applied: the answer names
 * those the file changed since the start.
 * @throws RecipeReloadRefused (a `FloorConfigError`) when the file cannot be read, does not hold a floor config, or names a
 *   recipe with a problem; `machine` is then unchanged.
 */
export function reloadRecipes(machine: Machine, file: LoadedConfig): RecipeReload {
  const before = machine.recipes
  const keeps = Object.keys(before).length
  let next: { machine: Machine; raw: Record<string, unknown> }
  try { next = readFloorConfig(file.path, machine.stateDir) } catch (error) {
    throw RecipeReloadRefused.ofFile(file.path, [(error as Error).message], keeps)
  }
  const after = next.machine.recipes
  const problems = [
    ...Object.entries(after).flatMap(([name, recipe]) => recipeProblems(name, recipe, machine)),
    // The standing workers are not reloaded: each must still find the recipe it runs under.
    ...(machine.standing ?? []).filter(worker => !Object.hasOwn(after, worker.recipe))
      .map(worker => `the standing worker ${worker.name} runs under recipe ${worker.recipe}, which the file no longer has`),
  ]
  if (problems.length) throw RecipeReloadRefused.ofFile(file.path, problems, keeps)
  const names = Object.keys(after)
  const added = names.filter(name => !Object.hasOwn(before, name))
  const removed = Object.keys(before).filter(name => !Object.hasOwn(after, name))
  const changed = names.filter(name => Object.hasOwn(before, name) && !isDeepStrictEqual(before[name], after[name]))
  const previousDefault = machine.defaultRecipe
  // The swap: two assignments with no await between them.
  machine.recipes = after
  machine.defaultRecipe = next.machine.defaultRecipe
  for (const key of RELOADED) file.raw[key] = next.raw[key]
  const keys = new Set([...Object.keys(file.raw), ...Object.keys(next.raw)])
  const restart = [...keys].filter(key => !(RELOADED as readonly string[]).includes(key) && !isDeepStrictEqual(file.raw[key], next.raw[key])).sort()
  return { path: file.path, recipes: names, defaultRecipe: machine.defaultRecipe, ...previousDefault !== machine.defaultRecipe ? { previousDefault } : {},
    added, removed, changed, notReloaded: restart,
    note: restart.length
      ? `only recipes and defaultRecipe are reloaded; ${restart.join(', ')} changed in the file and take effect at the next restart`
      : 'only recipes and defaultRecipe are reloaded; standing, executor and the other blocks are read at start' }
}
