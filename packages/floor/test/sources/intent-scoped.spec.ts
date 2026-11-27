// The intent Source reads only the Intent folders of the agencies it is configured with, offers only scoped Intents (this
// user's file with a "Done means" section) and gives each a Trigger carrying its agency; an unscoped file is listed with why.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { floorHost, newDirectory, type FloorHost } from '../fixture.ts'
import { agencyIdOf, doneMeans, IntentReader, intentDirs, intentKind, intentThread, Config } from '../../src/sources/intent.ts'

let hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const SCOPED = '# Tidy the docs\n\nThe README is out of date.\n\n## Done means\n\nREADME names every command, and the link check passes.\n'
const UNSCOPED = '# A bag of things\n\nSome day: fix the printer, the nas, the docs.\n'

/** A floor host, and agencies with Intent folders under one temporary directory. */
function setup(names: string[] = ['alpha']) {
  const directory = newDirectory(); directories.push(directory)
  const h = floorHost(directory); hosts.push(h)
  const roots = Object.fromEntries(names.map(name => [name, join(directory, name)]))
  for (const root of Object.values(roots)) mkdirSync(join(root, '.agency', 'intent'), { recursive: true })
  const write = (name: string, slug: string, text: string) => writeFileSync(join(roots[name]!, '.agency', 'intent', `${slug}.md`), text)
  const logger = { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
  const reader = (agencies: string[]) => {
    h.sources.register(intentKind({ agencies, pollSeconds: 30 }))
    return new IntentReader(h.context({ kind: 'intent', health: ['intent'] }), intentDirs({ agencies }), logger)
  }
  return { h, roots, write, reader, logger }
}

describe('intent Source: scoped files of configured agencies', () => {
  it('turns a scoped Intent into one candidate that carries its agency, and a new version of the file into one new Trigger, never a second for one version', async () => {
    const { h, roots, write, reader } = setup()
    write('alpha', 'tidy-docs', SCOPED)
    const intents = reader([roots.alpha!])
    expect(await intents.poll()).toBe(1)
    expect(await intents.poll()).toBe(0)
    const [candidate] = h.offered()
    expect(h.offered()).toHaveLength(1)
    const trigger = candidate!.triggers[0]!
    const agency = agencyIdOf(roots.alpha!)
    expect(trigger.id).toMatch(new RegExp(`^intent:${agency}:tidy-docs@[0-9a-f]{12}$`))
    expect(trigger.threads).toEqual([intentThread(agency, 'tidy-docs')])
    expect(trigger.meta).toMatchObject({ slug: 'tidy-docs', agency, agencyRoot: roots.alpha, cwd: roots.alpha, scoped: true })

    // An edit is a new version on the same Thread; the same bytes written again are the same version.
    write('alpha', 'tidy-docs', `${SCOPED}\nAlso the changelog.\n`)
    expect(await intents.poll()).toBe(1)
    const versions = h.store.read.threadTriggers(`intent:${agency}:tidy-docs`, 10)
    expect(versions).toHaveLength(2)
    expect(new Set(versions.map(version => version.id)).size).toBe(2)
    write('alpha', 'tidy-docs', `${SCOPED}\nAlso the changelog.\n`)
    expect(await intents.poll()).toBe(0)
    expect(h.store.read.threadTriggers(`intent:${agency}:tidy-docs`, 10)).toHaveLength(2)
  })

  it('offers no candidate for an unscoped file, lists it with its reason, and offers it once the owner adds Done means', async () => {
    const { h, roots, write, reader, logger } = setup()
    write('alpha', 'bag', UNSCOPED)
    write('alpha', 'empty-done', '# Empty\n\n## Done means\n\n## Notes\n\nx\n')
    write('alpha', 'fenced', '# Fenced\n\n```\n## Done means\nnot a heading\n```\n')
    const intents = reader([roots.alpha!])
    expect(await intents.poll()).toBe(0)
    expect(h.offered()).toEqual([])
    const agency = agencyIdOf(roots.alpha!)
    expect(intents.unscoped().map(item => [item.agency, item.name, item.why])).toEqual([
      [agency, 'bag.md', 'no "Done means" section'], [agency, 'empty-done.md', 'no "Done means" section'], [agency, 'fenced.md', 'no "Done means" section']])
    expect(logger.warn).toHaveBeenCalledTimes(3)
    expect(await intents.poll()).toBe(0)
    expect(logger.warn).toHaveBeenCalledTimes(3)

    write('alpha', 'bag', `${UNSCOPED}\n### Done means:\n\nThe three are each filed and closed.\n`)
    expect(await intents.poll()).toBe(1)
    expect(intents.unscoped().map(item => item.name)).toEqual(['empty-done.md', 'fenced.md'])
  })

  it('reads only the folders it is configured with: none by default, never an unnamed agency, never the master folder unless named', async () => {
    expect(intentDirs(Config({}))).toEqual([])
    const { h, roots, write, reader } = setup(['alpha', 'beta'])
    write('alpha', 'tidy-docs', SCOPED)
    write('beta', 'beta-work', SCOPED)
    const none = reader([])
    expect(await none.poll()).toBe(0)
    expect(h.offered()).toEqual([])

    const intents = new IntentReader(h.context({ kind: 'intent', health: ['intent'] }), intentDirs({ agencies: [roots.alpha!] }), { info: vi.fn(), warn: vi.fn() })
    expect(await intents.poll()).toBe(1)
    expect(h.offered().map(candidate => candidate.triggers[0]!.meta.slug)).toEqual(['tidy-docs'])
    expect(h.store.read.threadTriggers(`intent:${agencyIdOf(roots.beta!)}:beta-work`, 10)).toEqual([])
  })

  it('keeps two agencies\' files of one name apart', async () => {
    const { h, roots, write, reader } = setup(['alpha', 'beta'])
    write('alpha', 'tidy-docs', SCOPED)
    write('beta', 'tidy-docs', SCOPED)
    const intents = reader([roots.alpha!, roots.beta!])
    expect(await intents.poll()).toBe(2)
    expect(h.offered().map(candidate => candidate.triggers[0]!.meta.agency).sort()).toEqual([agencyIdOf(roots.alpha!), agencyIdOf(roots.beta!)].sort())
    utimesSync(join(roots.alpha!, '.agency', 'intent', 'tidy-docs.md'), new Date(), new Date())
    expect(await intents.poll()).toBe(0)
  })

  it('names home as master and any agency below it by its path', () => {
    expect(agencyIdOf('/home/me', '/home/me')).toBe('master')
    expect(agencyIdOf('/home/me/agency/communications', '/home/me')).toBe('agency/communications')
    expect(agencyIdOf('/srv/work', '/home/me')).toBe('srv/work')
  })

  it('finds a Done means section only under a heading of that name', () => {
    expect(doneMeans('# T\n\n## Done means\n\nthe thing\n\n## Later\nx')).toBe('the thing')
    expect(doneMeans('Done means: it works\n')).toBeUndefined()
    expect(doneMeans('# T\n## done means:\n   \n')).toBeUndefined()
  })
})
