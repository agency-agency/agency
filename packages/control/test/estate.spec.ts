// `estate` on a real socket: the person and the brain read idle capacity per recipe beside the open Intents; a worker may
// not. With the intent Source installed it reads that Source's directory; with it off, the Source's default directory.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Estate } from '@factory-floor/floor/estate'
import { intentDir, intentKind } from '@factory-floor/floor/sources/intent'
import { newDirectory } from '../../floor/test/fixture.ts'
import { ControlError } from '../src/index.ts'
import { controlFloor, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
const directories: string[] = []
const home = process.env.HOME
afterEach(async () => {
  process.env.HOME = home
  const errors = fx?.errors ?? []
  await fx?.close(); fx = undefined
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  expect(errors).toEqual([])
})

/** An agency root with one scoped Intent file. */
function agency(slug: string): string {
  const root = newDirectory(); directories.push(root)
  mkdirSync(intentDir({ agencyRoot: root }), { recursive: true })
  writeFileSync(join(intentDir({ agencyRoot: root }), `${slug}.md`), `# ${slug}\n\n## Done means\n\nIt is done.\n`)
  return root
}

describe('estate', () => {
  it('counts each recipe\'s running workers against its cap and the floor\'s, and reads the default intent directory while the Source is off', async () => {
    const f = (fx = await controlFloor())
    // The intent Source's default is the home directory's agency: a temporary one here.
    process.env.HOME = agency('tidy-docs')
    const ticket = await f.ticket()
    await f.worker(ticket)
    const person = await f.connect()
    const answer = await person.call<Estate>('estate')
    expect(answer.floor).toEqual({ max: 4, running: 1, idle: 3 })
    const byName = Object.fromEntries(answer.recipes.map(row => [row.recipe, row]))
    expect(byName.fake).toMatchObject({ cap: 1, running: 1, idle: 0, limit: 'recipe' })
    expect(byName.claude).toMatchObject({ cap: null, running: 0, idle: 3, limit: 'floor' })
    expect(answer.intents).toMatchObject({ source: 'off', directory: intentDir({ agencyRoot: process.env.HOME }), worked: 0 })
    expect(answer.intents.open.map(row => [row.slug, row.state])).toEqual([['tidy-docs', 'unread']])
  })

  it('reads the installed intent Source\'s directory, takes no params, and is the person\'s and the brain\'s only', async () => {
    const f = (fx = await controlFloor())
    const root = agency('say-hello')
    f.h.sources.register(intentKind({ agencies: [root], pollSeconds: 30 }))
    const person = await f.connect()
    const answer = await person.call<Estate>('estate')
    expect(answer.intents).toMatchObject({ source: 'on', directory: intentDir({ agencyRoot: root }) })
    expect(answer.intents.open.map(row => row.slug)).toEqual(['say-hello'])
    const bogus = await person.call('estate', { all: true }).then(() => undefined, (error: unknown) => error)
    expect(bogus).toBeInstanceOf(ControlError)
    expect((bogus as ControlError).kind).toBe('invalid_params')

    const b = await f.brain()
    const brain = await f.connect({ terminal: b.address, token: b.token })
    expect((await brain.call<Estate>('estate')).intents.source).toBe('on')

    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    const refused = await worker.call('estate').then(() => undefined, (error: unknown) => error)
    expect((refused as ControlError).kind).toBe('forbidden')
  })

  it('gives the brain the same answer as orchestrator_estate over tools.call; a worker has no such tool', async () => {
    const f = (fx = await controlFloor())
    const root = agency('ship-notes')
    f.h.sources.register(intentKind({ agencies: [root], pollSeconds: 30 }))
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const b = await f.brain()
    const brain = await f.connect({ terminal: b.address, token: b.token })
    type Called = { content: { text: string }[]; isError?: boolean }
    const listed = await brain.call<{ tools: { name: string }[] }>('tools.list')
    expect(listed.tools.map(tool => tool.name)).toContain('orchestrator_estate')
    const called = await brain.call<Called>('tools.call', { name: 'orchestrator_estate', arguments: {} })
    expect(called.isError).toBeUndefined()
    const { at: _tool, ...fromTool } = JSON.parse(called.content[0]!.text) as Estate
    const { at: _method, ...fromMethod } = await brain.call<Estate>('estate')
    expect(fromTool).toEqual(fromMethod)
    expect(fromTool.floor).toEqual({ max: 4, running: 1, idle: 3 })
    expect(fromTool.intents.open.map(row => [row.slug, row.state])).toEqual([['ship-notes', 'unread']])

    const worker = await f.connect({ terminal: w.address, token: w.token })
    expect((await worker.call<{ tools: { name: string }[] }>('tools.list')).tools.map(tool => tool.name)).not.toContain('orchestrator_estate')
    expect((await worker.call<Called>('tools.call', { name: 'orchestrator_estate', arguments: {} })).isError).toBe(true)
  })
})
