// The floor's workers through hc (`worker.read`, a guarded `worker.send`, a person's `approval.answer`) and its recipes
// (`recipe.*`). The floor reads and types only into terminals it runs: a worker of its own bindings, on the core hc follows,
// carrying its own `floor.id` label.
// `recipe.reload` reads floor.jsonc again (`FloorRuntime.reloadRecipes`); a file it refuses leaves the recipes as they were.
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { recipeProblems, workerPath } from '@factory-floor/floor/executor/recipes'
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
const AnswerSchema = z.object({ worker: z.string().min(1), decision: z.enum(['approve', 'deny']) }).strict()
type Decision = z.infer<typeof AnswerSchema>['decision']
/**
 * The keys that answer a harness's permission dialog. In Claude Code's numbered dialogs the digit is the choice itself, and
 * choice 1 is "Yes" (this once), so approving presses `1` and nothing after it: a key after the digit would land in whatever
 * Claude draws next, such as the next queued prompt. Escape is its No. A harness not listed has no known answer.
 */
const ANSWER_KEYS: Readonly<Record<string, Readonly<Record<Decision, readonly string[]>>>> = { claude: { approve: ['1'], deny: ['esc'] } }
/**
 * A screen whose dialog numbers its choices (`❯ 1. Yes`). A dialog that does not, such as Claude's folder-trust dialog (its
 * cursor starts on "No, exit"), ignores a digit, so approving refuses it rather than pressing into it.
 */
const NUMBERED_CHOICE = /^\s*(?:[❯›>]\s*)?1\.\s+\S/m
const NameSchema = z.object({ name: z.string().min(1) }).strict()
const CheckSchema = z.object({ name: z.string().min(1).optional() }).strict()
const EmptySchema = z.object({}).strict()

/** The recipe's directory problem, if it names an absolute one that is not an existing directory (`recipeProblems` refuses a relative one). */
function cwdProblem(cwd: string | undefined): string | undefined {
  if (cwd === undefined || !isAbsolute(cwd)) return undefined
  return existsSync(cwd) && statSync(cwd).isDirectory() ? undefined : `cwd ${cwd} is not an existing directory`
}

/** Whether `path` is a file this process may execute. */
function executable(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
}

/**
 * What is wrong with the program a recipe's terminal starts, said plainly with what to do, if anything: an absolute path
 * that is not an executable file, a relative path, or a name that no directory of `path` holds. hc runs argv[0] in the
 * worker's own environment, so a name is looked up on the PATH the worker gets (`workerPath`), not on the floor's.
 */
function programProblem(program: string, path: string | undefined): string | undefined {
  if (isAbsolute(program)) {
    if (executable(program)) return undefined
    return existsSync(program) ? `program ${program} is not an executable file; fix argv[0] or its permissions`
      : `program ${program} is not installed (no such file); install it there, or point argv[0] at it`
  }
  if (program.includes('/')) return `program ${program} is a relative path; use an absolute path in argv[0]`
  if (path === undefined) return `program ${program} is a name, and a worker gets no PATH to find it on; use an absolute path in argv[0]`
  if (path.split(delimiter).some(directory => directory && executable(join(directory, program)))) return undefined
  return `program ${program} is not on the PATH a worker gets (${path}); use an absolute path in argv[0]`
}

export function workerHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  const { floor, hc } = deps
  /** The floor's live worker `name`, its harness and its terminal, as hc shows it now. */
  const terminalOf = (name: string): { worker: string; address: string; harness: string; terminal: HcTerminal } => {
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
    return { worker: view.worker, address: view.address, harness: view.harness, terminal }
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
    // A person's answer to a permission dialog, pressed through hc. It refuses unless the terminal shows `blocked` with kind
    // `permission` now, and an approval unless the screen numbers the dialog's choices; no worker role may call it (the table).
    'approval.answer': async params => {
      const { worker, decision } = parse(AnswerSchema, params)
      const found = terminalOf(worker)
      if (found.terminal.state !== 'live') throw new ControlError('conflict', `worker ${found.worker} has finished`)
      const status = found.terminal.status
      if (status?.state !== 'blocked' || status.kind !== 'permission') {
        throw new ControlError('conflict', `worker ${found.worker} is not waiting on a permission prompt`, {
          hint: status?.state === 'blocked' ? `it is blocked on a ${status.kind ?? 'dialog'}: worker.read shows it; answer it in its terminal or with worker.send --force` : 'worker.read shows its screen' })
      }
      const keys = Object.hasOwn(ANSWER_KEYS, found.harness) ? ANSWER_KEYS[found.harness]![decision] : undefined
      if (!keys) throw new ControlError('unavailable', `no known keys answer a ${found.harness || 'this'} harness's permission prompt`, { hint: 'answer it in its terminal' })
      if (decision === 'approve') {
        if (!NUMBERED_CHOICE.test(await hc.port.read(found.address))) {
          throw new ControlError('conflict', `worker ${found.worker}'s prompt numbers no choices, so a digit would not answer it`, {
            hint: 'worker.read shows it; answer it in its terminal (Claude\'s folder-trust dialog: down, then Enter)' })
        }
        // The screen was read after the status was, and Claude shows its queued dialogs one after another: the digit answers
        // whatever is on the screen when it lands, so it is pressed only while the prompt is still the one looked at, in the
        // same turn (a program that went back to work and asks again starts another) and with the same question.
        const now = hc.terminal(found.address)
        if (now?.turn !== found.terminal.turn || now.status?.state !== 'blocked' || now.status.kind !== 'permission' || now.status.msg !== status.msg) {
          throw new ControlError('conflict', `worker ${found.worker}'s prompt changed while it was being read; nothing was pressed`, { hint: 'look again: `agency view needs-me`' })
        }
      }
      const sent = await hc.input.keys(found.address, keys)
      return { worker: found.worker, address: found.address, decision, keys, turn: sent.turn, ...status.msg ? { asked: status.msg } : {} }
    },
    'recipe.ls': () => Object.entries(floor.machine.recipes).map(([name, recipe]) => ({ name, harness: recipe.harness,
      ...recipe.model ? { model: recipe.model } : {}, ...recipe.effort ? { effort: recipe.effort } : {},
      use_when: recipe.use_when, caveat: recipe.caveat,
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
        // The config's own problems (placeholders, credentials, a step's shape, a template hc lacks), each without the
        // recipe name it starts with, then the host's: a template hc could not list, a missing directory, the program.
        const own = `${item}: `
        const problems = recipeProblems(item, recipe, floor.machine, templates && [...templates])
          .map(problem => problem.startsWith(own) ? problem.slice(own.length) : problem)
        if (recipe.template && !templates) problems.push(`template ${recipe.template} unchecked: hc is not connected`)
        const cwd = cwdProblem(recipe.cwd)
        if (cwd) problems.push(cwd)
        // A step's program is a promoted steps/<name> that is there and executable, which its launch checks; any other
        // program is the harness, which has to be installed where the floor starts it.
        if (isStep(recipe)) {
          if (!stepShapeProblems(recipe).length) await stepFile(recipe.argv![0]!).catch((error: unknown) => { problems.push((error as Error).message) })
        } else if (recipe.argv?.length) {
          const missing = programProblem(recipe.argv[0]!, workerPath(floor.machine, recipe, process.env))
          if (missing) problems.push(`the harness ${missing}`)
        }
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
