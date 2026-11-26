/**
 * Step recipes: a recipe with `step: true` runs a promoted protocol step, `<protocol>/steps/<name>` (the protocols
 * contract's "promoted deterministic scripts"), as its worker's program, so a workflow node (or any Ticket) can run one
 * without a model. It is not a harness: no brief is typed or appended, no Input is typed into it, no idle nudge reaches it,
 * and no report is expected. The process exit ends the Assignment: exit 0 is a `ready` report whose summary is the tail of
 * what the step printed (a workflow node's answer, parsed as JSON when its call has a schema), and any other end the step
 * came to by itself (an exit code, a kill by someone else) is a `failed` report with that tail. A cut, lost or never-started
 * terminal is the infrastructure's, as for every recipe. There is no step language: the recipe's argv is the command.
 */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import type { HcVerdict, StepRecord } from '@factory-floor/store'
import type { Recipe } from '../machine.ts'
import type { EndFacts } from './verdict.ts'

/** The directory a promoted step lives in, inside its protocol (`<protocol>/steps/<name>`). */
export const STEP_DIR = 'steps'
/** Lines of output a step's report carries when its recipe names no `tailLines`. */
export const DEFAULT_TAIL_LINES = 40
/** The most characters of output one report carries, whatever `tailLines` says: a bound on the record, not a tunable. */
export const TAIL_MAX_CHARS = 8000
/** Placeholders that belong to a harness, which a step is not: it has no harness thread and no MCP client. */
const HARNESS_PLACEHOLDERS = ['{sessionId}', '{mcpConfig}']

/** Whether a recipe runs a step, whose exit ends its Assignment. */
export const isStep = (recipe: Pick<Recipe, 'step'> | undefined): boolean => recipe?.step === true

/** A step as its reports name it: `<protocol>/steps/<name>`. */
export const stepLabel = (program: string): string => `${basename(dirname(dirname(program)))}/${STEP_DIR}/${basename(program)}`

/**
 * What is wrong with the shape of a step recipe, as config: it runs argv (never a template), its program (argv[0]) is an
 * absolute path to a file directly inside a `steps/` directory, and its argv names no harness placeholder. Empty for a
 * recipe that is not a step. Whether the file is there is the launch's check (`stepFile`).
 */
export function stepShapeProblems(recipe: Pick<Recipe, 'step' | 'argv' | 'template'>): string[] {
  if (!isStep(recipe)) return []
  const problems: string[] = []
  if (recipe.template !== undefined) problems.push('a step runs argv, not a template')
  const program = recipe.argv?.[0]
  if (program === undefined) problems.push('a step needs argv: the promoted steps/<name> and its arguments')
  else if (!isAbsolute(program) || basename(dirname(program)) !== STEP_DIR || basename(program).startsWith('.')) {
    problems.push(`a step's program is an absolute <protocol>/${STEP_DIR}/<name>, not ${JSON.stringify(program)}`)
  }
  for (const placeholder of HARNESS_PLACEHOLDERS) {
    if (recipe.argv?.some(arg => arg.includes(placeholder))) problems.push(`a step has no harness: its argv cannot read ${placeholder}`)
  }
  return problems
}

/**
 * The step file a launch runs, with its sha256 for the Ticket's record (a protocol receipt names the hash of every step it
 * used).
 * @throws a message for a person when the file is missing, not a regular file, or not executable.
 */
export async function stepFile(program: string): Promise<StepRecord> {
  const info = await stat(program).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT' ? `the step ${program} does not exist` : `cannot read the step ${program}: ${error.message}`)
  })
  if (!info.isFile()) throw new Error(`the step ${program} is not a regular file`)
  await access(program, constants.X_OK).catch(() => { throw new Error(`the step ${program} is not executable`) })
  return { program, sha256: createHash('sha256').update(await readFile(program)).digest('hex') }
}

/**
 * The last `lines` lines of a terminal's text, without trailing blanks, cut to `TAIL_MAX_CHARS` from the end. hc's read
 * joins a line the terminal wrapped, so a long JSON line comes back whole.
 */
export function outputTail(text: string, lines: number): string {
  const all = text.replace(/\r/g, '').split('\n').map(line => line.trimEnd())
  while (all.length && all.at(-1) === '') all.pop()
  const tail = all.slice(-lines).join('\n')
  return tail.length > TAIL_MAX_CHARS ? tail.slice(-TAIL_MAX_CHARS) : tail
}

/** What a step's output says in a report: the tail, or why there is none. */
export interface StepOutput { tail?: string; unread?: string }

/**
 * The report a step's end makes, or undefined when its verdict is not the step's own (a stop by the floor, a cut, lost or
 * never-started terminal), which the verdict table settles as for every recipe.
 */
export function stepReport(verdict: HcVerdict, worker: string, step: Pick<StepRecord, 'program'>, end: EndFacts, output: StepOutput):
  { state: 'ready' | 'failed'; summary: string } | undefined {
  const label = stepLabel(step.program)
  const shown = output.tail ? `\n${output.tail}` : output.unread !== undefined ? ` Its output could not be read: ${output.unread}.` : ' It printed nothing.'
  switch (verdict) {
    case 'completed':
      if (output.tail) return { state: 'ready', summary: output.tail }
      return { state: 'ready', summary: `Step ${label} (worker ${worker}) exited 0.${shown}` }
    case 'task-failed':
      return { state: 'failed', summary: `Step ${label} (worker ${worker}) exited ${end.exitCode ?? 'with an error'}.${shown}` }
    case 'killed':
      return { state: 'failed', summary: `Step ${label} (worker ${worker}) was killed${end.signal ? ` (signal ${end.signal})` : ''} by someone other than the floor.${shown}` }
    default:
      return undefined
  }
}
