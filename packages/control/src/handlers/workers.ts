// The floor's workers through hc (`worker.read`, a guarded `worker.send`) and its recipes (`recipe.*`). The floor reads and
// types only into terminals it runs: a worker of its own bindings, on the core hc follows, carrying its own `floor.id` label.
// `recipe.reload` reads floor.jsonc again (`FloorRuntime.reloadRecipes`); a file it refuses leaves the recipes as they were.
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { isStep, stepFile, stepShapeProblems } from '@factory-floor/floor/executor/step'
import { LABEL, type HcTerminal } from '@factory-floor/hc'
import { ControlError } from '@agency/rpc'
import type { ControlFloor, HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'

type Recipe = ControlFloor['machine']['recipes'][string]

const ReadSchema = z.object({ worker: z.string().min(1), lines: z.number().int().min(1).max(10_000).optional() }).strict()
const SendSchema = z.object({
  worker: z.string().min(1), text: z.string().min(1).max(64 * 1024), wait: z.boolean().optional(), if: z.enum(['idle', 'working']).optional(),
  force: z.boolean().optional(), timeout: z.number().int().min(1).max(3600).optional(),
}).strict()
const NameSchema = z.object({ name: z.string().min(1) }).strict()
const CheckSchema = z.object({ name: z.string().min(1).optional() }).strict()
const EmptySchema = z.object({}).strict()

/** The recipe's directory problem, if it names one that is not an existing absolute directory. */
function cwdProblem(cwd: string | undefined): string | undefined {
  if (cwd === undefined) return undefined
  if (!isAbsolute(cwd)) return `cwd ${cwd} is not absolute`
  return existsSync(cwd) && statSync(cwd).isDirectory() ? undefined : `cwd ${cwd} is not an existing directory`
}

export function workerHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor, hc } = deps
  /** The floor's live worker `name` and its terminal, as hc shows it now. */
  const terminalOf = (name: string): { worker: string; address: string; terminal: HcTerminal } => {
    const view = floor.workers.get(name)
    if (!view) throw new ControlError('not_found', `no worker ${name} on this floor`, { hint: 'ps lists them' })
    if (!hc.state.connected || hc.state.core?.id !== view.core) {
      throw new ControlError('unavailable', `hc does not follow the core worker ${view.worker} runs on`, { hint: hc.state.why ?? undefined })
    }
    const terminal = hc.terminal(view.address)
    if (!terminal) throw new ControlError('not_found', `worker ${view.worker}'s terminal ${view.address} is gone`)
    if (terminal.labels[LABEL.id] !== floor.masterId) {
      throw new ControlError('forbidden', `terminal ${view.address} does not carry this floor's ${LABEL.id} label; the floor types only into its own`)
    }
    return { worker: view.worker, address: view.address, terminal }
  }
  const recipeOf = (name: string): Recipe => {
    const recipe = Object.hasOwn(floor.machine.recipes, name) ? floor.machine.recipes[name] : undefined
    if (!recipe) throw new ControlError('not_found', `no recipe ${name}`, { hint: `recipes: ${Object.keys(floor.machine.recipes).join(', ') || 'none'}` })
    return recipe
  }
  return {
    'worker.read': async params => {
      const { worker, lines } = parse(ReadSchema, params)
      const found = terminalOf(worker)
      return { worker: found.worker, address: found.address, text: await hc.port.read(found.address, lines) }
    },
    'worker.send': async params => {
      const { worker, text, wait, if: when, force, timeout } = parse(SendSchema, params)
      const found = terminalOf(worker)
      if (found.terminal.state !== 'live') throw new ControlError('conflict', `worker ${found.worker} has finished`)
      const sent = await hc.port.send(found.address, text, { ...when ? { if: when } : {}, ...force ? { force } : {}, ...wait ? { wait } : {},
        ...timeout ? { timeout } : {} })
      return { worker: found.worker, address: found.address, ...sent }
    },
    'recipe.ls': () => Object.entries(floor.machine.recipes).map(([name, recipe]) => ({ name, harness: recipe.harness,
      ...recipe.model ? { model: recipe.model } : {}, ...recipe.effort ? { effort: recipe.effort } : {},
      ...recipe.maxWorkers !== undefined ? { maxWorkers: recipe.maxWorkers } : {}, use_when: recipe.use_when, caveat: recipe.caveat,
      default: name === floor.machine.defaultRecipe })),
    'recipe.show': params => {
      const { name } = parse(NameSchema, params)
      return { name, ...recipeOf(name), default: name === floor.machine.defaultRecipe }
    },
    'recipe.check': async params => {
      const { name } = parse(CheckSchema, params)
      const names = name === undefined ? Object.keys(floor.machine.recipes) : [name]
      const templates = hc.state.connected ? new Set((await hc.port.templates()).map(template => template.name)) : undefined
      return Promise.all(names.map(async item => {
        const recipe = recipeOf(item)
        const problems: string[] = []
        if (!recipe.argv?.length && !recipe.template) problems.push('neither argv nor template')
        if (recipe.template && templates && !templates.has(recipe.template)) problems.push(`hc has no template ${recipe.template}`)
        if (recipe.template && !templates) problems.push(`template ${recipe.template} unchecked: hc is not connected`)
        const cwd = cwdProblem(recipe.cwd)
        if (cwd) problems.push(cwd)
        // A step recipe's program must be a promoted steps/<name> that is there and executable, as its launch checks.
        const step = stepShapeProblems(recipe)
        problems.push(...step)
        if (isStep(recipe) && !step.length) await stepFile(recipe.argv![0]!).catch((error: unknown) => { problems.push((error as Error).message) })
        return { name: item, ok: problems.length === 0, problems }
      }))
    },
    'recipe.reload': params => {
      parse(EmptySchema, params)
      // A refusal carries its control kind (invalid_params with the file's problems), which the router answers with.
      const reload = floor.reloadRecipes()
      // A worker under a recipe the file removed keeps running on its frozen argv; a relaunch of its Assignment is refused.
      const removed = new Set(reload.removed)
      const orphaned = removed.size ? floor.workers.list().filter(view => removed.has(view.recipe)).map(view => ({ worker: view.worker, recipe: view.recipe })) : []
      return { ...reload, ...orphaned.length ? { orphaned } : {} }
    },
  }
}
