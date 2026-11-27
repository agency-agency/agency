// The estate (`agency status --estate`): each recipe's idle capacity as the CONWIP gate counts it, and the open Intent files
// no live Ticket works on, with where each stands. It reads the intent directory read-only and writes nothing.
import { mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { estate, estateRecipes } from '../src/estate.ts'
import { IntentReader, intentDirs, intentKind, NOT_SCOPED } from '../src/sources/intent.ts'
import { floorHost, newDirectory, type FloorHost } from './fixture.ts'

let hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const RECIPES = {
  claude: { harness: 'claude', use_when: 'real work' },
  fake: { harness: 'fake', maxWorkers: 1, use_when: 'tests' },
  wide: { harness: 'wide', maxWorkers: 5, use_when: '' },
}

describe('estate: recipes', () => {
  it('gives each recipe the launches the gate would still admit: the tighter of the floor cap and its own', () => {
    const { floor, recipes } = estateRecipes({ recipes: RECIPES, max: 3, wip: [{ recipe: 'fake', count: 1 }, { recipe: 'claude', count: 1 }] })
    expect(floor).toEqual({ max: 3, running: 2, idle: 1 })
    expect(recipes).toEqual([
      { recipe: 'claude', harness: 'claude', cap: null, running: 1, idle: 1, limit: 'floor', use_when: 'real work' },
      { recipe: 'fake', harness: 'fake', cap: 1, running: 1, idle: 0, limit: 'recipe', use_when: 'tests' },
      { recipe: 'wide', harness: 'wide', cap: 5, running: 0, idle: 1, limit: 'floor', use_when: '' },
    ])
  })

  it('reads no cap as unbounded, and never goes below zero when work in process passed a cap', () => {
    const { floor, recipes } = estateRecipes({ recipes: RECIPES, max: null, wip: [{ recipe: 'fake', count: 2 }, { recipe: 'gone', count: 1 }] })
    expect(floor).toEqual({ max: null, running: 3, idle: null })
    expect(recipes.map(({ recipe, idle, limit }) => ({ recipe, idle, limit }))).toEqual([
      { recipe: 'claude', idle: null, limit: null }, { recipe: 'fake', idle: 0, limit: 'recipe' }, { recipe: 'wide', idle: 5, limit: 'recipe' }])
    expect(estateRecipes({ recipes: RECIPES, max: 2, wip: [{ recipe: 'claude', count: 3 }] }).floor.idle).toBe(0)
  })
})

/** Every path under `root` with its modification time, the directory itself included. */
function mtimes(root: string): Record<string, number> {
  const out: Record<string, number> = { [root]: statSync(root).mtimeMs }
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name)
    out[path] = statSync(path).mtimeMs
  }
  return out
}

describe('estate: intents', () => {
  it('lists the open Intents no live Ticket works on, oldest first, with where each stands, and changes nothing', async () => {
    const directory = newDirectory(); directories.push(directory)
    const root = newDirectory(); directories.push(root)
    const { dir, agency } = intentDirs({ agencies: [root] })[0]!
    mkdirSync(join(dir, 'resolved'), { recursive: true })
    const done = '\n## Done means\n\nChecked by its owner.\n'
    const intent = (slug: string, text: string) => writeFileSync(join(dir, `${slug}.md`), text + done)
    intent('beta', '# Beta\n\nWaits for a decision.\n')
    intent('gamma', '# Gamma\n\nA live Ticket works on it.\n')
    intent('delta', '# Delta\n\nIts Ticket completed; its owner has not resolved it.\n')
    intent('eps', 'No heading; the brain ignored it.\n')
    writeFileSync(join(dir, 'README.md'), 'Not an intent.\n')
    writeFileSync(join(dir, 'resolved', 'done.md'), '# Done\n')
    writeFileSync(join(dir, 'Not A Slug.md'), 'skipped\n')

    const h = floorHost(directory); hosts.push(h)
    h.sources.register(intentKind({ agencies: [root], pollSeconds: 30 }))
    const logger = { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
    expect(await new IntentReader(h.context({ kind: 'intent', health: ['intent'] }), intentDirs({ agencies: [root] }), logger).poll()).toBe(4)
    const trigger = (slug: string) => h.offered().find(candidate => candidate.thread.key === `intent:${agency}:${slug}`)!.triggers[0]!.id
    const gamma = h.accept(trigger('gamma'), { name: 'gamma' })
    const delta = h.accept(trigger('delta'), { name: 'delta', title: 'Do delta' })
    h.report(delta.id, 'done')
    h.ignore(trigger('eps'), 'not now')
    // A file the floor has not read yet, one without "Done means" it never offers, and distinct times so the order is the files' age.
    intent('alpha', '# Alpha\n\nNot read yet.\n')
    writeFileSync(join(dir, 'zeta.md'), '# Zeta\n\nSome day.\n')
    for (const [slug, day] of [['alpha', 1], ['beta', 2], ['delta', 3], ['eps', 4], ['gamma', 5], ['zeta', 6]] as const) {
      utimesSync(join(dir, `${slug}.md`), new Date(`2026-11-0${day}T10:00:00Z`), new Date(`2026-11-0${day}T10:00:00Z`))
    }
    expect(h.store.tickets.get(gamma.id)!.ended).toBeUndefined()

    const before = mtimes(dir)
    const answer = await estate({ recipes: h.machine.recipes, max: 2, wip: [], paused: false, store: h.store,
      intents: { directory: dir, agency, source: 'on' }, now: () => new Date('2026-11-26T03:00:00Z') })
    expect(mtimes(dir)).toEqual(before)

    expect(answer.at).toBe('2026-11-26T03:00:00.000Z')
    expect(answer.intents).toMatchObject({ source: 'on', directory: dir, worked: 1, skipped: 1 })
    expect(answer.intents.open.map(row => [row.slug, row.state])).toEqual([['alpha', 'unread'], ['beta', 'evaluating'], ['delta', 'ended'], ['eps', 'ignore'],
      ['zeta', 'unscoped']])
    const [alpha, beta, ended, eps, zeta] = answer.intents.open
    expect(alpha).toMatchObject({ title: 'Alpha', path: join(dir, 'alpha.md'), modified: '2026-11-01T10:00:00.000Z', thread: `intent:${agency}:alpha` })
    expect(alpha!.version).toMatch(/^[0-9a-f]{12}$/)
    expect(beta!.decision).toBeUndefined()
    expect(ended).toMatchObject({ decision: { kind: 'accept' }, last: { ticket: delta.id, title: 'Do delta', outcome: 'completed' } })
    expect(eps).toMatchObject({ decision: { kind: 'ignore' } })
    expect(eps!.title).toBeUndefined()
    expect(zeta).toMatchObject({ title: 'Zeta', unscoped: NOT_SCOPED })
    expect(alpha!.unscoped).toBeUndefined()
  })

  it('is no Intent at all when the directory does not exist', async () => {
    const directory = newDirectory(); directories.push(directory)
    const h = floorHost(directory); hosts.push(h)
    const answer = await estate({ recipes: h.machine.recipes, max: 1, wip: [], paused: true, store: h.store,
      intents: { directory: join(directory, 'none', '.agency', 'intent'), agency: 'master', source: 'off' } })
    expect(answer).toMatchObject({ paused: true, intents: { source: 'off', open: [], worked: 0, skipped: 0 } })
  })
})
