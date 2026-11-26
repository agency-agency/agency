// Step recipes (F33): a recipe whose program is a promoted <protocol>/steps/<name> ends on its exit. Exit 0 is a `ready`
// report with the output tail, any other end of its own a `failed` one; nothing is typed into it and no brief is
// appended. The executor runs on FakeHc, a real Store and Engine (hc-harness.ts); the step files are real files, since a
// launch checks the step is there and executable and records its sha256.
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import type { FakeHc } from '@factory-floor/hc/fake'
import { floorConfig } from '../src/floor-config.ts'
import { recipeArgv, recipeProblems } from '../src/executor/recipes.ts'
import { outputTail, stepLabel, stepReport, stepShapeProblems, TAIL_MAX_CHARS } from '../src/executor/step.ts'
import type { Recipe } from '../src/machine.ts'
import { newDirectory } from './fixture.ts'
import { hcFloor, type HcFloor } from './hc-harness.ts'

let floors: HcFloor[] = []
const floor = (options: Parameters<typeof hcFloor>[0] = {}): HcFloor => { const f = hcFloor(options); floors.push(f); return f }
afterEach(async () => {
  for (const f of floors) { await f.stop().catch(() => {}); f.remove() }
  floors = []
})

/** A promoted step file `<dir>/<protocol>/steps/<name>` (executable unless `mode` says otherwise). */
function stepAt(dir: string, protocol: string, name: string, mode = 0o755): string {
  const steps = join(dir, protocol, 'steps')
  mkdirSync(steps, { recursive: true })
  const program = join(steps, name)
  writeFileSync(program, `#!/bin/sh\n# ${protocol} ${name}\necho ${name}\n`)
  chmodSync(program, mode)
  return program
}
const stepRecipe = (program: string, extra: Partial<Recipe> = {}): Recipe => ({ harness: 'shell', step: true, argv: [program, '--check'], env: {},
  passEnv: [], reportsStatus: false, use_when: 'specs', caveat: '', ...extra })
/** A FakeHc program that prints `lines` and exits `code` once it started, as a step does. */
function runs(hc: FakeHc, program: string, lines: string[], code = 0): void {
  hc.program(program, { start(terminal) { setImmediate(() => { terminal.print(lines.join('\n')); terminal.exit(code) }) } })
}
const hcRuns = (f: HcFloor) => f.hc.calls.filter(call => call.method === 'run').map(call => call.args[0] as { argv: string[] })

describe('step recipes as config', () => {
  it('refuses a step whose program is not a promoted steps/<name>, or that reads a harness placeholder', () => {
    expect(stepShapeProblems({ step: true, argv: ['/srv/proto/steps/link'] })).toEqual([])
    expect(stepShapeProblems({ argv: ['relative'] })).toEqual([])
    expect(stepShapeProblems({ step: true, argv: ['steps/link'] })[0]).toContain('absolute <protocol>/steps/<name>')
    expect(stepShapeProblems({ step: true, argv: ['/srv/proto/bin/link'] })[0]).toContain('absolute <protocol>/steps/<name>')
    expect(stepShapeProblems({ step: true, template: 'claude' })).toEqual(expect.arrayContaining([expect.stringContaining('not a template'),
      expect.stringContaining('needs argv')]))
    expect(stepShapeProblems({ step: true, argv: ['/srv/proto/steps/link', '--mcp', '{mcpConfig}'] })[0]).toContain('{mcpConfig}')
    expect(recipeProblems('link', stepRecipe('/srv/proto/bin/link'), { passEnv: [] })[0]).toMatch(/^link: a step's program/)
  })

  it('reads step and tailLines from floor.jsonc, and refuses a bad step recipe at start', () => {
    const config = (recipe: object) => JSON.stringify({ owner: { id: 'tom' }, defaultRecipe: 'link', recipes: { link: recipe } })
    const { machine } = floorConfig(config({ harness: 'shell', step: true, tailLines: 5, argv: ['/srv/chats/steps/link', '--check'] }), '/state')
    expect(machine.recipes.link).toMatchObject({ step: true, tailLines: 5, argv: ['/srv/chats/steps/link', '--check'] })
    expect(() => floorConfig(config({ harness: 'shell', step: true, argv: ['/srv/chats/link'] }), '/state')).toThrow(/recipes\.link: a step's program/)
    expect(() => floorConfig(config({ harness: 'shell', tailLines: 5, argv: ['/bin/true'] }), '/state')).toThrow(/tailLines is read only by a step/)
  })

  it('never appends the brief to a step, whose argv is its whole command', () => {
    const brief = { text: '{"note":"brief"}' }
    expect(recipeArgv({ step: true, argv: ['/p/steps/link', '--check'] }, brief, { worker: 'w' })).toEqual(['/p/steps/link', '--check'])
    expect(recipeArgv({ argv: ['/bin/agent'] }, brief, { worker: 'w' })).toEqual(['/bin/agent', brief.text])
  })

  it('keeps the last lines of the output without trailing blanks, bounded in characters', () => {
    expect(outputTail('a\nb  \nc\n\n   \n', 2)).toBe('b\nc')
    expect(outputTail('one\r\ntwo\r\n', 40)).toBe('one\ntwo')
    expect(outputTail('\n\n', 40)).toBe('')
    expect(outputTail('x'.repeat(TAIL_MAX_CHARS + 10), 1)).toHaveLength(TAIL_MAX_CHARS)
  })

  it('reports exit 0 as ready with the tail, another end of its own as failed, and leaves the rest to the verdict table', () => {
    const step = { program: '/srv/chats/steps/link' }
    expect(stepLabel(step.program)).toBe('chats/steps/link')
    expect(stepReport('completed', 'fl-a1', step, { exitCode: 0 }, { tail: 'unlinked: 0' })).toEqual({ state: 'ready', summary: 'unlinked: 0' })
    expect(stepReport('completed', 'fl-a1', step, { exitCode: 0 }, { tail: '' })!.summary).toBe('Step chats/steps/link (worker fl-a1) exited 0. It printed nothing.')
    expect(stepReport('task-failed', 'fl-a1', step, { exitCode: 3 }, { tail: 'boom' })).toEqual({ state: 'failed',
      summary: 'Step chats/steps/link (worker fl-a1) exited 3.\nboom' })
    expect(stepReport('killed', 'fl-a1', step, { signal: 9 }, { unread: 'not_found' })!.summary).toContain('killed (signal 9) by someone other than the floor. Its output could not be read: not_found.')
    for (const verdict of ['stopped', 'cut', 'lost', 'never-ran', 'superseded'] as const) expect(stepReport(verdict, 'fl-a1', step, {}, { tail: 'x' })).toBeUndefined()
  })
})

describe('hc executor: a step recipe ends on its exit', () => {
  it('runs the step with its exact argv and ends the Ticket ready with its output tail and the step\'s sha256', async () => {
    const dir = newDirectory()
    const program = stepAt(dir, 'chats', 'link')
    const f = floor({ recipes: { link: stepRecipe(program, { tailLines: 2 }) } })
    runs(f.hc, program, ['scanning 141 transcripts', 'linked: 3', 'unlinked: 0'])
    const ticket = await f.ticket('s1')
    await f.settle()
    expect(hcRuns(f)).toHaveLength(1)
    // No brief: the argv is the step's own command.
    expect(hcRuns(f)[0]!.argv).toEqual([program, '--check'])
    const done = f.get(ticket.id)
    expect(done.ended?.outcome).toBe('completed')
    expect(latestAssignment(done)!.report).toMatchObject({ state: 'ready', summary: 'linked: 3\nunlinked: 0' })
    const binding = f.binding(ticket.id)!
    expect(binding.step).toEqual({ program, sha256: createHash('sha256').update(readFileSync(program)).digest('hex') })
    expect(binding.ended).toMatchObject({ verdict: 'completed', exitCode: 0 })
    // The floor ended the Ticket on the step's own end, so its stop waits stopGraceSeconds (F25), then the terminal goes.
    await f.advance(f.tunables.stopGraceSeconds * 1000 + 1000, 1000)
    expect(f.binding(ticket.id)!.removedAt).toBeDefined()
    expect(() => f.hc.peek(binding.address!)).toThrow()
    expect(f.relays.some(text => text.includes('unlinked: 0'))).toBe(true)
  })

  it('reports a nonzero exit as failed with the tail, and the Ticket waits for a person', async () => {
    const dir = newDirectory()
    const program = stepAt(dir, 'chats', 'link')
    const f = floor({ recipes: { link: stepRecipe(program) } })
    runs(f.hc, program, ['unlinked: 2', 'link: 2 transcripts have no journal name'], 3)
    const ticket = await f.ticket('s2')
    await f.settle()
    const open = f.get(ticket.id)
    expect(open.ended).toBeUndefined()
    const report = latestAssignment(open)!.report!
    expect(report.state).toBe('failed')
    expect(report.summary).toMatch(/^Step chats\/steps\/link \(worker fl-[a-z0-9-]+-a1\) exited 3\.\nunlinked: 2\nlink: 2 transcripts have no journal name$/)
    // A task failure spends no infrastructure budget and is not relaunched.
    expect(hcRuns(f)).toHaveLength(1)
    expect(f.binding(ticket.id)!.ended).toMatchObject({ verdict: 'task-failed', exitCode: 3 })
  })

  it('refuses the launch of a step that is missing or not executable, without a terminal', async () => {
    const dir = newDirectory()
    const program = stepAt(dir, 'chats', 'link', 0o644)
    const f = floor({ recipes: { link: stepRecipe(program), gone: stepRecipe(join(dir, 'chats', 'steps', 'gone')) } })
    const a = await f.ticket('s3', { meta: { recipe: 'link' } })
    const b = await f.ticket('s4', { meta: { recipe: 'gone' } })
    expect(hcRuns(f)).toHaveLength(0)
    expect(latestAssignment(f.get(a.id))!.report).toMatchObject({ state: 'failed', summary: `recipe link: the step ${program} is not executable` })
    expect(latestAssignment(f.get(b.id))!.report!.summary).toContain('does not exist')
  })

  it('types nothing into a running step: an Input is a failed delivery, and an idle status brings no reminder', async () => {
    const dir = newDirectory()
    const program = stepAt(dir, 'chats', 'link')
    const f = floor({ recipes: { link: stepRecipe(program) }, tunables: { idleNudgeSeconds: 10 } })
    const ticket = await f.ticket('s5')
    const { address } = f.binding(ticket.id)!
    f.engine.note(ticket.id, 'also link the codex store')
    await f.settle()
    expect(f.get(ticket.id).delivery?.error).toContain('takes no input')
    expect(f.get(ticket.id).undelivered).toHaveLength(1)
    // Even a step that printed an OSC 7501 idle is never reminded.
    f.hc.terminal(address!).status('idle')
    await f.advance(60_000)
    expect(f.hc.sends(address!)).toHaveLength(0)
    f.hc.terminal(address!).print('done').exit(0)
    await f.settle()
    expect(latestAssignment(f.get(ticket.id))!.report).toMatchObject({ state: 'ready', summary: 'done' })
  })

  it('reports a kill by someone else as failed, and relaunches a cut step on the infrastructure budget', async () => {
    const dir = newDirectory()
    const program = stepAt(dir, 'chats', 'link')
    const f = floor({ recipes: { link: stepRecipe(program) }, tunables: { resumeDelaySeconds: 0 } })
    const killed = await f.ticket('s6')
    f.hc.terminal(f.binding(killed.id)!.address!).print('half way').end('killed', { signal: 15 })
    await f.settle()
    expect(latestAssignment(f.get(killed.id))!.report!.summary).toMatch(/was killed \(signal 15\) by someone other than the floor\.\nhalf way$/)

    const cut = await f.ticket('s7')
    f.hc.terminal(f.binding(cut.id)!.address!).end('holder_lost')
    await f.settle()
    expect(f.get(cut.id).assignments).toHaveLength(2)
    expect(f.binding(cut.id, 1)!.ended?.verdict).toBe('cut')
    expect(latestAssignment(f.get(cut.id))!.report).toBeUndefined()
  })
})
