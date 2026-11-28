// The agency verbs against F12's real control server and handlers (their strict param schemas, the role gates, the closure
// check) over the F5 fixture floor and FakeHc: what the CLI sends is what the floor takes.
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCli, type CliIo as GenericIo } from '@agency/cli'
import { PersonOutcomeSchema } from '@factory-floor/floor'
import { controlFloor, type ControlFixture } from '../../control/test/floor.ts'
import { runVerbs, type CliIo, type Values } from '../src/cli.ts'
import { usage } from '../src/help.ts'
import { outcomeOf, VERBS } from '../src/verbs.ts'

let f: ControlFixture

beforeEach(async () => { f = await controlFloor() })
afterEach(async () => { await f.close() })

async function agency(argv: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string; json: () => any }> {
  let out = ''
  let err = ''
  const io: CliIo = { env: { AGENCY_FLOOR_SOCKET: f.control.path, ...env }, cwd: '/', out: text => { out += text }, err: text => { err += text },
    run: () => ({ status: 0, signal: null }) }
  const code = await runVerbs(argv, io, VERBS, usage(VERBS))
  return { code, out, err, json: () => JSON.parse(out) }
}

describe('the CLI on the real control server', () => {
  it('reads the floor: status, ps, recipes, views', async () => {
    const status = await agency(['status', '--json'])
    expect(status.err).toBe('')
    expect(status.json()).toMatchObject({ paused: false, hc: { connected: true }, web: { port: 4321 }, workers: { running: expect.any(Number) } })
    expect((await agency(['status'])).out).toMatch(/^web +port 4321$/m)
    expect((await agency(['ps', '--json'])).json()).toEqual([])
    expect((await agency(['recipe', 'ls', '--json'])).json().map((row: { name: string }) => row.name)).toEqual(expect.arrayContaining(['fake', 'claude', 'ghost']))
    expect((await agency(['recipe', 'show', 'fake', '--json'])).json()).toMatchObject({ name: 'fake', harness: 'fake' })
    const check = await agency(['recipe', 'check', 'ghost'])
    expect(check.code).toBe(1)
    expect(check.out).toContain('cwd /nonexistent/ghost is not an existing directory')
    for (const name of ['needs-me', 'running', 'parked', 'held', 'recent']) {
      const view = await agency(['view', name, '--limit', '10', '--json'])
      expect(view.err).toBe('')
      expect(view.json()).toMatchObject({ name, sql: expect.any(String) })
    }
    expect((await agency(['view', 'recent', '--sql'])).out).toMatch(/SELECT/i)
    expect((await agency(['view', 'nonsense'])).code).toBe(6)
    expect((await agency(['pause', '--reason', 'lunch', '--json'])).json()).toEqual({ paused: true })
    expect((await agency(['resume', '--json'])).json()).toEqual({ paused: false })
    expect(f.errors).toEqual([])
  })

  it('a person says, sees the Ticket, notes, blocks, resolves and closes it', async () => {
    const said = await agency(['say', 'tidy', 'the', 'changelog', '--json'])
    expect(said.err).toBe('')
    expect(said.json()).toMatchObject({ trigger: expect.stringMatching(/^direct:/) })
    const ticket = await f.ticket('write the notes', 'write-notes')
    const listed = await agency(['ticket', 'ls', '--open', '--json'])
    expect(listed.json().map((row: { id: string }) => row.id)).toContain(ticket.id)
    expect((await agency(['ticket', 'ls'])).out).toContain(ticket.id)
    expect((await agency(['ticket', 'show', ticket.id, '--json'])).json()).toMatchObject({ ticket: { id: ticket.id } })
    expect((await agency(['ticket', 'note', ticket.id, 'the', 'notes', 'go', 'in', 'docs/'])).code).toBe(0)
    const blocked = await agency(['ticket', 'block', ticket.id, '--on', 'keys', '--why', 'no access'])
    expect(blocked.err).toBe('')
    expect(blocked.out).toBe(`blocked ${ticket.id}: Blocked on keys: no access\n`)
    expect((await agency(['ticket', 'resolve', ticket.id, 'use', 'the', 'spare'])).out).toBe(`resolved ${ticket.id}: Blocked on keys: no access\n`)
    expect((await agency(['ticket', 'close', ticket.id])).code).toBe(6)
    expect((await agency(['ticket', 'close', ticket.id, '--reason', 'superseded'])).code).toBe(6)
    const closed = await agency(['ticket', 'close', ticket.id, '--reason', 'canceled', '--json'])
    expect(closed.err).toBe('')
    expect(closed.json()).toMatchObject({ ticket: ticket.id, ended: expect.anything() })
    expect((await agency(['ticket', 'close', ticket.id, '--reason', 'canceled'])).code).toBe(10)
    expect((await agency(['ticket', 'show', 'no-such-ticket'])).code).toBe(3)
    expect(f.errors).toEqual([])
  })

  it('a worker reports on its own Ticket through its token; the person may not report; a worker may not close', async () => {
    const ticket = await f.ticket()
    const worker = await f.worker(ticket)
    const env = { HC_TERMINAL_ID: worker.address, AGENCY_FLOOR_TOKEN_FILE: join(f.directory, 'tokens', `${worker.assignment}.token`) }
    const whoami = await agency(['whoami', '--json'], env)
    expect(whoami.json()).toMatchObject({ role: 'worker', worker: worker.name, ticket: ticket.id, assignment: worker.assignment })
    const close = await agency(['ticket', 'close', ticket.id, '--reason', 'canceled'], env)
    expect(close.code).toBe(13)
    expect(close.err).toContain('forbidden: command "ticket.close" requires role person or brain; caller is worker')
    const blocked = await agency(['report', 'blocked', 'need', 'keys'], env)
    expect(blocked.code).not.toBe(0)
    const reported = await agency(['report', 'ready', 'the', 'notes', 'are', 'written'], env)
    expect(reported.err).toBe('')
    expect(reported.out).toBe(`reported ready on ticket ${ticket.id}\n`)
    expect((await agency(['report', 'ready', 'x'])).code).toBe(13)
    expect((await agency(['report', 'ready', 'x'], { HC_TERMINAL_ID: worker.address })).code).toBe(13)
    expect(f.errors).toEqual([])
  })

  it('reads and sends to a worker, and attach finds its address through ps', async () => {
    const ticket = await f.ticket()
    const worker = await f.worker(ticket)
    const ps = await agency(['ps', '--json'])
    expect(ps.json()).toEqual([expect.objectContaining({ worker: worker.name, address: worker.address, ticket: ticket.id })])
    expect((await agency(['ps'])).out).toContain(worker.name)
    const read = await agency(['read', worker.name, '--lines', '5', '--json'])
    expect(read.err).toBe('')
    expect(read.json()).toMatchObject({ worker: worker.name, address: worker.address, text: expect.any(String) })
    const sent = await agency(['send', worker.name, 'carry', 'on', '--json'])
    expect(sent.err).toBe('')
    expect(sent.json()).toMatchObject({ worker: worker.name })
    expect((await agency(['read', 'fl-nobody'])).code).toBe(3)
    expect(f.errors).toEqual([])
  })

  it('recipe reload loads a recipe added to floor.jsonc; a broken file exits 6 and recipe ls is unchanged', async () => {
    const names = async () => (await agency(['recipe', 'ls', '--json'])).json().map((row: { name: string }) => row.name)
    const { recipes } = f.configValue
    f.writeConfig({ ...f.configValue, recipes: { ...recipes, 'fake-two': { harness: 'fake', argv: ['node', 'fake-worker.mjs'], use_when: 'a second fake' } } })
    const reload = await agency(['recipe', 'reload'])
    expect(reload.err).toBe('')
    expect(reload.code).toBe(0)
    expect(reload.out).toContain(`reloaded 5 recipes from ${f.configPath}`)
    expect(reload.out).toMatch(/^added +fake-two$/m)
    expect(await names()).toContain('fake-two')
    expect((await agency(['recipe', 'show', 'fake-two', '--json'])).json()).toMatchObject({ name: 'fake-two', use_when: 'a second fake' })
    const loaded = await names()
    f.writeConfig('{ "owner": { "id": "tom" }, "recipes": ')
    const broken = await agency(['recipe', 'reload'])
    expect(broken.code).toBe(6)
    expect(broken.err).toMatch(/^agency recipe reload: invalid_params: .*floor\.jsonc was not loaded: .* is not JSONC: .*; the floor keeps its 5 recipes$/m)
    expect(broken.err).toContain('hint: fix the file and reload again')
    const json = await agency(['recipe', 'reload', '--json'])
    expect(json.code).toBe(6)
    expect(JSON.parse(json.err)).toMatchObject({ error: { kind: 'invalid_params', data: { path: f.configPath, problems: [expect.stringContaining('is not JSONC')] } } })
    expect(await names()).toEqual(loaded)
    expect(f.errors).toEqual([])
  })

  it('the methods no handler answers yet are not_found: exit 3', async () => {
    for (const argv of [['discover'], ['handover', 'fl-brain', '--to', 'b2'], ['up', '--plan'], ['down', '--reason', 'x'], ['adopt', 't', '--as', 'h']]) {
      const ran = await agency(argv)
      expect(ran.code, argv.join(' ')).toBe(3)
      expect(ran.err).toContain('not_found: unknown command')
    }
    // The workflow Source is not installed on this fixture: its methods say so.
    expect((await agency(['workflow', 'ls'])).code).toBe(5)
  })
  it('events.watch on the table streams through the generic client: its answer, then each event row as a JSON line', async () => {
    let out = ''
    let leave: (() => void) | undefined
    const io: GenericIo = { env: { AGENCY_FLOOR_SOCKET: f.control.path }, cwd: '/', out: text => { out += text }, err: text => { out += text },
      watchReader: onGone => { leave = onGone; return () => {} } }
    const running = runCli(['events.watch', '--json'], io, { binName: 'agency', version: '0' })
    await vi.waitFor(() => expect(out).toContain('"since"'))
    expect((await agency(['pause', '--reason', 'watch me'])).code).toBe(0)
    expect((await agency(['resume'])).code).toBe(0)
    await vi.waitFor(() => expect(out).toContain('"type":"floor.resumed"'))
    const rows = out.split('\n').filter(line => line.startsWith('{"seq"')).map(line => JSON.parse(line) as { type: string })
    expect(rows.map(row => row.type)).toEqual(['floor.paused', 'floor.resumed'])
    leave!()
    expect(await running).toBe(0)
  })
})

describe('eval decide', () => {
  it.each<[Values, string | undefined]>([
    [{ accept: true, title: 'hello', scope: 'say hi once', reason: 'Tom asked', recipe: 'fake', name: 'say-hello', note: 'be brief', rule: ['r1'] }, undefined],
    [{ ignore: true, reason: 'noise' }, undefined],
    [{ unavailable: true, reason: 'no worker can' }, undefined],
    [{ stop: 't1', reason: 'done elsewhere' }, undefined],
    // The testkit fake brain with F20's FAKE_BRAIN_OUTCOME merged in.
    [{}, JSON.stringify({ title: 'hello', scope: 'say hi', reason: 'the brain accepts', recipe: 'fake', decision: 'accept' })],
  ])('builds an outcome the floor\'s PersonOutcomeSchema takes: %j %s', (values, raw) => {
    expect(PersonOutcomeSchema.safeParse(outcomeOf(values, raw)).success).toBe(true)
  })
})
