// The estate (`agency status --estate`): the work in process of each recipe, and the open Intent files
// no live Ticket works on, with where each stands. It reads the intent directory read-only and writes nothing.
import { mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { estate, estateRecipes } from '../src/estate.ts'
import { IntentReader, intentKind, NOT_SCOPED } from '../src/sources/intent.ts'
import { floorHost, newDirectory, type FloorHost } from './fixture.ts'
import { agenciesAt, readRoots } from './intent-agencies.ts'

let hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const RECIPES = {
  claude: { harness: 'claude', use_when: 'real work' },
  fake: { harness: 'fake', use_when: 'tests' },
  wide: { harness: 'wide', use_when: '' },
}

describe('estate: recipes', () => {
  it('gives each recipe the work in process under it, and no idle capacity: no number limits how many workers run', () => {
    const { floor, recipes } = estateRecipes({ recipes: RECIPES, wip: [{ recipe: 'fake', count: 1 }, { recipe: 'claude', count: 1 }] })
    expect(floor).toEqual({ running: 2 })
    expect(recipes).toEqual([
      { recipe: 'claude', harness: 'claude', running: 1, use_when: 'real work' },
      { recipe: 'fake', harness: 'fake', running: 1, use_when: 'tests' },
      { recipe: 'wide', harness: 'wide', running: 0, use_when: '' },
    ])
  })

  it('counts every launch of a recipe however many, and the work of a recipe no longer configured only in the floor total', () => {
    const { floor, recipes } = estateRecipes({ recipes: RECIPES, wip: [{ recipe: 'fake', count: 40 }, { recipe: 'gone', count: 1 }] })
    expect(floor).toEqual({ running: 41 })
    expect(recipes.map(({ recipe, running }) => ({ recipe, running }))).toEqual([
      { recipe: 'claude', running: 0 }, { recipe: 'fake', running: 40 }, { recipe: 'wide', running: 0 }])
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
    const agencies = agenciesAt([root]), { dir, agency } = agencies[0]!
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
    h.sources.register(intentKind(readRoots([root])))
    const logger = { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
    expect(await new IntentReader(h.context({ kind: 'intent', health: ['intent'] }), readRoots([root]), logger).poll()).toBe(4)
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
    const answer = await estate({ recipes: h.machine.recipes, wip: [], paused: false, store: h.store,
      intents: { source: 'on', agencies }, now: () => new Date('2026-11-26T03:00:00Z') })
    expect(mtimes(dir)).toEqual(before)

    expect(answer.at).toBe('2026-11-26T03:00:00.000Z')
    expect(answer.intents).toMatchObject({ source: 'on', agencies: [{ agency, directory: dir, worked: 1, skipped: 1 }], worked: 1, skipped: 1 })
    expect(answer.intents.open.map(row => [row.slug, row.state])).toEqual([['alpha', 'unread'], ['beta', 'evaluating'], ['delta', 'ended'], ['eps', 'ignore'],
      ['zeta', 'unscoped']])
    const [alpha, beta, ended, eps, zeta] = answer.intents.open
    expect(alpha).toMatchObject({ agency, title: 'Alpha', path: join(dir, 'alpha.md'), modified: '2026-11-01T10:00:00.000Z', thread: `intent:${agency}:alpha` })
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
    const answer = await estate({ recipes: h.machine.recipes, wip: [], paused: true, store: h.store,
      intents: { source: 'off', agencies: agenciesAt([join(directory, 'none')]) } })
    expect(answer).toMatchObject({ paused: true, intents: { source: 'off', open: [], worked: 0, skipped: 0 } })
  })
})
