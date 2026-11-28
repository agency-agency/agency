// The intent Source reads the Intent directories of the agencies the core's `agencies` service finds (its row only narrows
// which), offers only scoped Intents (this user's file with a "Done means" section), and gives each a Trigger carrying its
// agency; an unscoped file is listed with its reason.
// HOME is a temporary directory in every case, so the master agency's folder is never the person's own.
import { chmodSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { discoverAgencies } from '@agency/agencies'
import Agencies from '@agency/agencies/service'
import * as intent from '../../src/sources/intent.ts'
import { doneMeans, IntentReader, intentKind, intentThread, NOT_SCOPED, readAgencies, readIntents } from '../../src/sources/intent.ts'
import { floorHost, newDirectory, type FloorHost } from '../fixture.ts'
import { agenciesAt, readRoots } from '../intent-agencies.ts'
import { until } from './workflow-host.ts'

let fibers: Fiber[] = [], hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const fiber of fibers.splice(0)) await fiber.dispose()
  for (const host of hosts.splice(0)) await host.stop()
  vi.unstubAllEnvs()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const SCOPED = '# Tidy the docs\n\nThe README is out of date.\n\n## Done means\n\nREADME names every command, and the link check passes.\n'
const UNSCOPED = '# A bag of things\n\nSome day: fix the printer, the backups, the docs.\n'

/** A floor host and, under a temporary HOME, agencies with Intent directories: `master` is HOME itself. */
function setup(names: string[] = ['alpha']) {
  const home = newDirectory(); directories.push(home)
  vi.stubEnv('HOME', home)
  const h = floorHost(join(home, 'state')); hosts.push(h)
  const roots = Object.fromEntries(names.map(name => [name, name === 'master' ? home : join(home, name)]))
  for (const root of Object.values(roots)) mkdirSync(join(root, '.agency', 'intent'), { recursive: true })
  const write = (name: string, slug: string, text: string) => writeFileSync(join(roots[name]!, '.agency', 'intent', `${slug}.md`), text)
  const logger = { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
  const reader = (agencies: string[]) => {
    h.sources.register(intentKind(readRoots(agencies)))
    return new IntentReader(h.context({ kind: 'intent', health: ['intent'] }), readRoots(agencies), logger)
  }
  return { h, home, roots, write, reader, logger }
}

describe('intent Source: scoped files of the agencies the core finds', () => {
  it('turns a scoped Intent into one candidate carrying its agency and cwd, an edit into one new version, and the same bytes into none', async () => {
    const { h, roots, write, reader } = setup()
    write('alpha', 'tidy-docs', SCOPED)
    const intents = reader([roots.alpha!])
    expect(await intents.poll()).toBe(1)
    expect(await intents.poll()).toBe(0)
    expect(h.offered()).toHaveLength(1)
    const trigger = h.offered()[0]!.triggers[0]!
    expect(trigger.id).toMatch(/^intent:alpha:tidy-docs@[0-9a-f]{12}$/)
    expect(trigger.threads).toEqual([intentThread('alpha', 'tidy-docs')])
    expect(trigger.meta).toMatchObject({ slug: 'tidy-docs', agency: 'alpha', cwd: roots.alpha, scoped: true })

    // An edit is a new version on the same Thread; the same bytes written again are the same version.
    write('alpha', 'tidy-docs', `${SCOPED}\nAlso the changelog.\n`)
    expect(await intents.poll()).toBe(1)
    const versions = h.store.read.threadTriggers('intent:alpha:tidy-docs', 10)
    expect(new Set(versions.map(version => version.id)).size).toBe(2)
    write('alpha', 'tidy-docs', `${SCOPED}\nAlso the changelog.\n`)
    expect(await intents.poll()).toBe(0)
    expect(h.store.read.threadTriggers('intent:alpha:tidy-docs', 10)).toHaveLength(2)
  })

  it('offers no candidate for an unscoped file, lists it with its reason, and offers it once the owner adds Done means', async () => {
    const { h, roots, write, reader, logger } = setup()
    write('alpha', 'bag', UNSCOPED)
    write('alpha', 'empty-done', '# Empty\n\n## Done means\n\n## Notes\n\nx\n')
    write('alpha', 'fenced', '# Fenced\n\n```\n## Done means\nnot a heading\n```\n')
    write('alpha', 'Not A Slug', SCOPED)
    const intents = reader([roots.alpha!])
    expect(await intents.poll()).toBe(0)
    expect(h.offered()).toEqual([])
    // Listed with why: in the read (which the estate shows as `unscoped`) and in the Source's health; the log counts them.
    const { dir } = agenciesAt([roots.alpha!])[0]!
    expect((await readIntents(dir, 'alpha', roots.alpha)).files.map(file => [file.slug, file.unscoped]))
      .toEqual([['bag', NOT_SCOPED], ['empty-done', NOT_SCOPED], ['fenced', NOT_SCOPED]])
    expect(h.board.all.intent).toMatchObject({ state: 'ready', detail: expect.stringContaining(
      `3 not offered, ${NOT_SCOPED} (alpha/bag.md, alpha/empty-done.md, alpha/fenced.md); 1 skipped (alpha/Not A Slug.md: not a slug)`) })
    // One summary line for the three, not one each; the reasons are where a person lists them (the estate).
    expect(logger.info).toHaveBeenCalledTimes(1)
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('--estate'), 3, 's', NOT_SCOPED)
    expect(await intents.poll()).toBe(0)
    expect(logger.info).toHaveBeenCalledTimes(1)

    write('alpha', 'bag', `${UNSCOPED}\n### Done means:\n\nThe three are each filed and closed.\n`)
    expect(await intents.poll()).toBe(1)
    expect(h.offered().map(candidate => candidate.thread.key)).toEqual(['intent:alpha:bag'])
    expect(h.board.all.intent!.detail).toContain('2 not offered')
    expect(logger.info).toHaveBeenCalledTimes(1)
    write('alpha', 'loose', UNSCOPED)
    expect(await intents.poll()).toBe(0)
    expect(logger.info).toHaveBeenLastCalledWith(expect.stringContaining('--estate'), 1, '', NOT_SCOPED)
  })

  /** The Source as a plugin beside the core's real `agencies` service, which finds the agencies under the temporary HOME. */
  async function plugin(h: FloorHost, home: string, config: Record<string, unknown>) {
    const ctx = new Context()
    ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', { ...h, ready: Promise.resolve() }) } })
    fibers.push(ctx.plugin(Agencies, { home }))
    const fiber = ctx.plugin(intent, { pollSeconds: 2, ...config }); fibers.push(fiber)
    await fiber
    // After the first poll: `ready`, or `error` when the row names an agency the core does not find.
    await until(() => ['ready', 'error'].includes(h.board.all.intent?.state ?? ''))
  }

  it('with its default row reads every agency the core\'s agencies service finds, the master agency\'s included', async () => {
    const { h, home, write } = setup(['master', 'alpha', 'beta'])
    write('master', 'home-work', SCOPED)
    write('alpha', 'tidy-docs', SCOPED)
    write('beta', 'beta-work', SCOPED)
    await plugin(h, home, {})
    expect(h.offered().map(candidate => candidate.thread.key).sort()).toEqual(['intent:alpha:tidy-docs', 'intent:beta:beta-work', 'intent:master:home-work'])
    expect(h.board.all.intent!.detail).toContain('3 agencies')
  })

  it('narrows to the agencies its row names by id, and says which name the core does not know', async () => {
    const { h, home, write } = setup(['master', 'alpha', 'beta'])
    write('master', 'home-work', SCOPED)
    write('alpha', 'tidy-docs', SCOPED)
    write('beta', 'beta-work', SCOPED)
    await plugin(h, home, { agencies: ['alpha', 'nowhere'] })
    expect(h.offered().map(candidate => candidate.thread.key)).toEqual(['intent:alpha:tidy-docs'])
    expect(h.board.all.intent).toMatchObject({ state: 'error', detail: expect.stringContaining('1 agency; 1 scoped intents') })
    expect(h.board.all.intent!.detail).toContain('not found by the core: nowhere')
  })

  it('reports that the core finds no agency, and reads no folder', async () => {
    const { h, home } = setup([])
    await plugin(h, home, {})
    expect(h.offered()).toEqual([])
    expect(h.board.all.intent!.detail).toBe('The core finds no agency, so no Intent directory is read')
  })

  it('asks the core again on each poll: an agency made after the Source started is read on the next poll, with no remount', async () => {
    const { h, home, roots, write, logger } = setup(['alpha'])
    write('alpha', 'tidy-docs', SCOPED)
    const read = () => readAgencies({ list: async () => (await discoverAgencies({ home })).agencies }, { agencies: [] })
    h.sources.register(intentKind(read))
    const intents = new IntentReader(h.context({ kind: 'intent', health: ['intent'] }), read, logger)
    expect(await intents.poll()).toBe(1)
    mkdirSync(join(home, 'design', '.agency', 'intent'), { recursive: true })
    writeFileSync(join(home, 'design', '.agency', 'intent', 'new-logo.md'), SCOPED)
    expect(await intents.poll()).toBe(1)
    expect(h.offered().map(candidate => [candidate.thread.key, candidate.triggers[0]!.meta.cwd]).sort())
      .toEqual([['intent:alpha:tidy-docs', roots.alpha], ['intent:design:new-logo', join(home, 'design')]])
  })

  it('reads the agencies its read names and no other', async () => {
    const { h, roots, write, reader } = setup(['master', 'alpha', 'beta'])
    write('master', 'home-work', SCOPED)
    write('alpha', 'tidy-docs', SCOPED)
    write('beta', 'beta-work', SCOPED)
    expect(await reader([roots.alpha!]).poll()).toBe(1)
    expect(h.offered().map(candidate => candidate.thread.key)).toEqual(['intent:alpha:tidy-docs'])
  })

  it('keeps one slug in two agencies, the master agency included, as two Intents, each with its agency\'s root as cwd, except the home folder\'s', async () => {
    const { h, roots, write, reader } = setup(['master', 'alpha'])
    write('master', 'tidy-docs', SCOPED)
    write('alpha', 'tidy-docs', SCOPED)
    const intents = reader([roots.master!, roots.alpha!])
    expect(await intents.poll()).toBe(2)
    expect(h.offered().map(candidate => [candidate.thread.key, candidate.triggers[0]!.meta.cwd]).sort())
      .toEqual([['intent:alpha:tidy-docs', roots.alpha], ['intent:master:tidy-docs', undefined]])
    utimesSync(join(roots.alpha!, '.agency', 'intent', 'tidy-docs.md'), new Date(), new Date())
    expect(await intents.poll()).toBe(0)
  })

  it('names no cwd for an Intent of the master agency, whose root is the home folder, and says in its text where that folder is', async () => {
    const { h, home, roots, write, reader } = setup(['master', 'alpha'])
    write('master', 'tidy-docs', SCOPED)
    write('alpha', 'tidy-docs', SCOPED)
    expect(await reader([roots.master!, roots.alpha!]).poll()).toBe(2)
    const triggers = Object.fromEntries(h.offered().map(candidate => [candidate.triggers[0]!.meta.agency as string, candidate.triggers[0]!]))
    // With no cwd the executor starts the worker in its Ticket's own folder; the Trigger keeps the agency and its root.
    expect(triggers.master!.meta).not.toHaveProperty('cwd')
    expect(triggers.master!.meta).toMatchObject({ agency: 'master', agencyRoot: home })
    expect(triggers.master!.text.split('\n')[2]).toBe(`Agency folder: ${home} (the home folder; you are started in a folder of your own instead)`)
    // Any other agency is unchanged: its worker starts in its root, and its text names no other folder.
    expect(triggers.alpha!.meta).toMatchObject({ agency: 'alpha', cwd: roots.alpha, agencyRoot: roots.alpha })
    expect(triggers.alpha!.text).not.toContain('Agency folder:')
  })

  it('knows the master agency by the id the core gives it, so a home folder spelled through a link names no cwd either', async () => {
    const { h, home, write } = setup(['master'])
    write('master', 'tidy-docs', SCOPED)
    // HOME is a link to the home folder: the core's agencies service finds the master agency at the folder's real path.
    const link = `${home}-link`
    symlinkSync(home, link); directories.push(link)
    vi.stubEnv('HOME', link)
    await plugin(h, link, {})
    const [trigger] = h.offered().map(candidate => candidate.triggers[0]!)
    expect(trigger!.meta).toMatchObject({ agency: 'master', agencyRoot: home })
    expect(trigger!.meta).not.toHaveProperty('cwd')
  })

  it('goes on with the other agencies when one directory cannot be read, and does not take its Intents as gone', async () => {
    const { h, roots, write, reader, logger } = setup(['alpha', 'beta'])
    write('alpha', 'tidy-docs', SCOPED)
    write('beta', 'beta-work', SCOPED)
    const intents = reader([roots.alpha!, roots.beta!])
    expect(await intents.poll()).toBe(2)
    const locked = join(roots.alpha!, '.agency', 'intent')
    chmodSync(locked, 0o000)
    try {
      write('beta', 'beta-work', `${SCOPED}\nAnd the index.\n`)
      expect(await intents.poll()).toBe(1)
      expect(h.board.all.intent).toMatchObject({ state: 'error', detail: expect.stringContaining('unreadable: alpha: ') })
      expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('is gone'), 'alpha:tidy-docs')
    } finally { chmodSync(locked, 0o700) }
  })

  it('names each agency as the core\'s agencies service does, and narrows by id', async () => {
    const found = [{ id: 'master', root: '/home/me', dir: '/home/me/.agency' },
      { id: 'agency/communications', root: '/home/me/agency/communications', dir: '/home/me/agency/communications/.agency' }]
    const service = { list: async () => found }
    expect(await readAgencies(service, { agencies: [] })).toEqual({ missing: [], agencies: [
      { agency: 'master', agencyRoot: '/home/me', dir: '/home/me/.agency/intent' },
      { agency: 'agency/communications', agencyRoot: '/home/me/agency/communications', dir: '/home/me/agency/communications/.agency/intent' }] })
    expect(await readAgencies(service, { agencies: ['agency/communications', 'gone'] })).toEqual({ missing: ['gone'], agencies: [
      { agency: 'agency/communications', agencyRoot: '/home/me/agency/communications', dir: '/home/me/agency/communications/.agency/intent' }] })
  })

  it('finds a Done means section only under a heading of that name, with text under it', () => {
    expect(doneMeans('# T\n\n## Done means\n\nthe thing\n\n## Later\nx')).toBe('the thing')
    expect(doneMeans('# T\n\n  ## DONE MEANS:\n- it builds\n')).toBe('- it builds')
    expect(doneMeans('Done means: it works\n')).toBeUndefined()
    expect(doneMeans('# T\n## done means:\n   \n')).toBeUndefined()
    expect(doneMeans('# T\n~~~\n## Done means\nx\n~~~\n')).toBeUndefined()
  })
})
