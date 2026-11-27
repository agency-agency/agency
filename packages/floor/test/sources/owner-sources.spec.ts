// The owner's own Sources: `say` (direct) and the Intent files (intent). Both give explicit candidates with no settings
// listing the owner; `say --to` reaches a Ticket instead of an Eval; the intent reader never changes the directory, takes an
// unchanged file once, and a changed one as a follow-up on the Intent's Thread.
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { threadKey, UserError } from '@factory-floor/core'
import { floorHost, newDirectory, type FloorHost } from '../fixture.ts'
import { directKind, say } from '../../src/sources/direct.ts'
import { IntentReader, intentDir, intentDirs, intentKind, readIntents } from '../../src/sources/intent.ts'

let hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function host() {
  const directory = newDirectory(); directories.push(directory)
  const h = floorHost(directory); hosts.push(h)
  return h
}

describe('direct Source: say', () => {
  it('makes an explicit candidate from the owner with eval.mode at observe and no allowed list', () => {
    const h = host()
    h.sources.register(directKind())
    const said = say(h, { text: 'please tidy the changelog' })
    expect(said.received).toBe('stored')
    const [candidate] = h.offered()
    expect(candidate!.strength).toBe('explicit')
    expect(candidate!.thread.key).toBe(said.thread)
    expect(candidate!.triggers[0]).toMatchObject({ id: said.trigger, human: true, addressed: 'direct', actor: { source: 'direct', id: 'test-owner' },
      meta: { by: 'person' } })
    // A person accepts it outright: an explicit request needs no rule.
    const ticket = h.accept(said.trigger, { name: 'tidy-changelog' })
    expect(ticket.mandate).toMatchObject({ strength: 'explicit', basis: { via: 'addressed', source: 'direct' } })
    // The same id is the same message.
    expect(say(h, { text: 'please tidy the changelog', id: said.trigger.slice('direct:'.length) }).received).toBe('duplicate')
  })

  it('sends a message with `to` to that Ticket, not to an Eval', () => {
    const h = host()
    h.sources.register(directKind())
    const first = say(h, { text: 'tidy the changelog' })
    const ticket = h.accept(first.trigger, { name: 'tidy-changelog' })
    const followup = say(h, { text: 'also the README', to: ticket.id, by: 'brain-1' })
    expect(followup.ticket).toBe(ticket.id)
    expect(h.offered()).toEqual([])
    expect(h.store.tickets.get(ticket.id)!.inputs.some(input => input.kind === 'trigger' && input.triggerId === followup.trigger)).toBe(true)
    expect(() => say(h, { text: 'x', to: 'ticket-none' })).toThrow(UserError)
  })

  it('refuses while the direct Source is not registered, and leaves another sender of the direct Source to the settings', () => {
    const h = host()
    expect(() => say(h, { text: 'hello' })).toThrow(UserError)
    h.sources.register(directKind())
    h.receive({ id: 'direct:mallory', source: 'direct', threads: [{ source: 'direct', id: 'mallory' }], actor: { source: 'direct', id: 'mallory' },
      human: true, addressed: 'direct', at: new Date().toISOString(), text: 'do my bidding', meta: {} })
    expect(h.offered()).toEqual([])
    expect(() => say(h, { text: '   ' })).toThrow()
  })
})

/** Every path under `root` with its modification time, the directory itself included. */
function mtimes(root: string): Record<string, number> {
  const out: Record<string, number> = { [root]: statSync(root).mtimeMs }
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name)
    out[path] = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? -1
  }
  return out
}

describe('intent Source', () => {
  function agency() {
    const root = newDirectory(); directories.push(root)
    const dir = intentDir({ agencyRoot: root })
    mkdirSync(join(dir, 'resolved'), { recursive: true })
    writeFileSync(join(dir, 'hello.md'), '# Say hello\n\nWrite hello.txt with one line.\n\n## Done means\n\nhello.txt exists.\n')
    writeFileSync(join(dir, 'README.md'), 'Not an intent.\n')
    writeFileSync(join(dir, 'resolved', 'old-thing.md'), '# Done\n')
    writeFileSync(join(dir, 'Not A Slug.md'), 'skipped\n')
    symlinkSync(join(dir, 'hello.md'), join(dir, 'linked.md'))
    // Old timestamps, so a write the reader made would show.
    for (const name of ['hello.md', 'README.md', 'Not A Slug.md']) utimesSync(join(dir, name), new Date('2026-01-01'), new Date('2026-01-01'))
    return { root, dir }
  }
  const reader = (h: FloorHost, root: string) => {
    h.sources.register(intentKind({ agencies: [root], pollSeconds: 30 }))
    const logger = { info: vi.fn<(format: string, ...args: unknown[]) => void>(), warn: vi.fn<(format: string, ...args: unknown[]) => void>() }
    return { logger, reader: new IntentReader(h.context({ kind: 'intent', health: ['intent'] }), intentDirs({ agencies: [root] }), logger) }
  }

  it('reads only the slug-named regular files, read-only, and changes no modification time under the directory', async () => {
    const { root, dir } = agency()
    const round = await readIntents(dir)
    expect(round.files.map(file => file.slug)).toEqual(['hello'])
    expect(round.skipped.map(item => item.name).sort()).toEqual(['Not A Slug.md', 'linked.md'])

    const h = host()
    const { reader: intents, logger } = reader(h, root)
    const before = mtimes(dir)
    expect(await intents.poll()).toBe(1)
    expect(await intents.poll()).toBe(0)
    expect(mtimes(dir)).toEqual(before)
    expect(logger.warn).toHaveBeenCalledTimes(2)

    const [candidate] = h.offered()
    const trigger = candidate!.triggers[0]!
    expect(candidate!.strength).toBe('explicit')
    expect(trigger.id).toMatch(new RegExp(`^intent:${intentDirs({ agencies: [root] })[0]!.agency}:hello@[0-9a-f]{12}$`))
    expect(trigger.text).toContain(join(dir, 'hello.md'))
    expect(trigger.text).toContain('Write hello.txt with one line.')
    expect(h.store.threads.get(threadKey(trigger.threads[0]!))!.meta.label).toBe('Intent · Say hello')
  })

  it('takes a changed file as a new version on the same Thread, and only logs a vanished one', async () => {
    const { root, dir } = agency()
    const h = host()
    const { reader: intents, logger } = reader(h, root)
    await intents.poll()
    const first = h.offered()[0]!.triggers[0]!
    const ticket = h.accept(first.id, { name: 'say-hello' })

    writeFileSync(join(dir, 'hello.md'), '# Say hello\n\nWrite hello.txt with two lines.\n\n## Done means\n\nhello.txt exists.\n')
    expect(await intents.poll()).toBe(1)
    const versions = h.store.read.threadTriggers(threadKey(first.threads[0]!), 10)
    expect(versions.map(trigger => trigger.id)).toHaveLength(2)
    expect(new Set(versions.map(trigger => threadKey(trigger.threads[0]!))).size).toBe(1)
    // The new version reaches the Ticket that took the Intent up, as an Input its worker decides.
    const second = versions.find(trigger => trigger.id !== first.id)!
    expect(h.store.tickets.get(ticket.id)!.inputs.map(input => input.kind === 'trigger' && input.triggerId)).toEqual([second.id])
    expect(h.offered()).toEqual([])

    unlinkSync(join(dir, 'hello.md'))
    expect(await intents.poll()).toBe(0)
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('is gone'), `${intentDirs({ agencies: [root] })[0]!.agency}:hello`)
    expect(h.store.tickets.get(ticket.id)!.ended).toBeUndefined()
  })

  it('reads a read-only Intent, and a missing directory as no Intent', async () => {
    const root = newDirectory(); directories.push(root)
    expect(await readIntents(intentDir({ agencyRoot: root }))).toEqual({ files: [], skipped: [] })
    const { dir } = agency()
    chmodSync(join(dir, 'hello.md'), 0o400)
    expect((await readIntents(dir)).files.map(file => file.slug)).toEqual(['hello'])
  })
})
