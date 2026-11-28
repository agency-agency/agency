// The agency verbs against a stand-in control server on a real socket in a temp dir: each verb's request and both output
// forms, the exit codes of P2 §2.7, the worker identity of `report`, closure checks, `attach`, and docs/cli.md.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { type HelloResult, type StatusResult } from '@factory-floor/control'
import { ControlError, createControlServer, issueToken, type ControlServer } from '@agency/rpc'
import { findVerb, runVerbs, type CliIo, type RunResult } from '../src/cli.ts'
import { cliDocs, startHere, usage } from '../src/help.ts'
import { VERBS } from '../src/verbs.ts'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))

type Identity = { role: 'person' } | { role: 'worker'; terminal: string }
interface Seen { method: string; params: unknown; who: Identity }

const FLOOR = { id: 'm-test', version: '0.1.0' }
const PERSON: HelloResult = { role: 'person', floor: FLOOR }
const WORKER: HelloResult = { role: 'worker', worker: 'fl-hello-t1-a1', ticket: 't1', assignment: 'a1', recipe: 'fake', floor: FLOOR }

const STATUS: StatusResult = {
  paused: false,
  health: [{ name: 'hc', state: 'ready', detail: 'following core-1' }, { name: 'github', state: 'error', detail: '3 consecutive failed polls' }],
  sources: [{ id: 'intent', state: 'ready', detail: '2 Intents read' }, { id: 'github', state: 'error', detail: '3 consecutive failed polls' }, { id: 'direct', state: 'unreported', detail: '' }],
  counts: { open: 2, running: 1, needsMe: 2 },
  workers: { running: 3, held: [{ assignment: 'a-held', ticket: 't3', reason: 'hc is not reachable: the core is down' }] },
  hc: { connected: true, core: 'core-1', version: '0.1.22', why: null },
  needsMe: [{ kind: 'ticket', id: 't2', title: 'Rename the build job', why: ['attention'], question: 'Which branch?' },
    { kind: 'ticket', id: 't4', title: 'Push the fix', why: ['blocked'], ask: { kind: 'permission', msg: 'Bash: git push' } }],
  web: { port: 3182 },
}
const ESTATE = {
  at: '2026-11-26T03:00:00.000Z', paused: false, floor: { running: 3 },
  recipes: [
    { recipe: 'claude', harness: 'claude', running: 0, use_when: 'real work' },
    { recipe: 'fake', harness: 'fake', running: 3, use_when: 'tests' },
  ],
  intents: { source: 'on', worked: 1, skipped: 0,
    agencies: [{ agency: 'master', directory: '/home/me/.agency/intent', worked: 1, skipped: 0 }, { agency: 'design', directory: '/home/me/design/.agency/intent', worked: 0, skipped: 0 }],
    open: [
    { agency: 'master', slug: 'tidy-docs', title: 'Tidy the docs', path: '/home/me/.agency/intent/tidy-docs.md', modified: '2026-11-20T10:00:00.000Z',
      version: 'abcdef012345', thread: 'intent:master:tidy-docs', state: 'unread' },
    { agency: 'design', slug: 'say-hello', path: '/home/me/design/.agency/intent/say-hello.md', modified: '2026-11-21T10:00:00.000Z', version: '0123456789ab',
      thread: 'intent:design:say-hello', state: 'ended', decision: { kind: 'accept', at: '2026-11-21T11:00:00.000Z' },
      last: { ticket: 't9', title: 'Say hello', outcome: 'completed', at: '2026-11-21T12:00:00.000Z' } },
  ] },
}
const LIVE = { worker: 'fl-hello-t1-a1', role: 'worker', agency: 'design', address: 'term-1', core: 'core-1', recipe: 'fake', harness: 'fake', cwd: '/w',
  ticket: 't1', assignment: 'a1', state: 'running', hc: { state: 'live', status: 'working', turn: 2 } }
const RUN = { run_id: 'r1', name: 'three', state: 'running', cwd: '/w', started_at: '2026-11-28T00:00:00.000Z',
  hold: { by: 'the person', at: '2026-11-28T00:05:00.000Z', after: 'plan' }, budget: 1000,
  occurrence: { occurrence: 'nightly-flow@20261128T0000Z', trigger_id: 'scheduled:ab12', agency: 'master', item: 'nightly-flow', kind: 'schedule', due: '2026-11-28T00:00:00.000Z' },
  nodes: [{ node: 'n1', label: 'plan', state: 'done' }, { node: 'n2', state: 'ticket', ticket_id: 't7' }],
  usage: { total: { inputTokens: 120, outputTokens: 404 }, measured_nodes: 1, unmeasured_nodes: 1 } }
const GONE = { ...LIVE, worker: 'fl-old-t0-a1', address: 'term-0', ticket: 't0', assignment: 'a0', hc: null }

/** The stand-in floor's answers, by method; a spec may replace one for its own run. */
const ANSWERS: Record<string, (params: unknown) => unknown> = {
  status: () => STATUS,
  estate: () => ESTATE,
  'scheduled.outcomes': () => ({ at: '2026-11-29T00:00:00.000Z', item: 'nightly', more: true, occurrences: [
    { occurrence: 'a~nightly@20261128T0200Z', trigger_id: 'x1', agency: 'master', item: 'nightly', kind: 'schedule', due: '2026-11-28T02:00:00.000Z', missed: 0, state: 'ended',
      outcome: 'completed', ended_at: '2026-11-28T02:10:00.000Z', became: { kind: 'ticket', id: 't4', title: 'master:nightly' } },
    { occurrence: 'a~nightly@20261127T0200Z', trigger_id: 'x0', agency: 'master', item: 'nightly', kind: 'schedule', due: '2026-11-27T02:00:00.000Z', missed: 2, state: 'refused',
      reason: 'not now' }] }),
  pause: () => ({ paused: true }),
  resume: () => ({ paused: false }),
  up: () => ({ mode: 'plan', workers: [{ worker: 'fl-helper', outcome: 'resumed' }] }),
  down: () => ({ down: ['fl-helper'] }),
  whoami: () => PERSON,
  say: () => ({ trigger: 'direct:abc', thread: 'direct:abc', received: 'new' }),
  view: params => ({ name: (params as { name: string }).name, columns: ['ticket', 'title'], rows: [['t1', 'hello']], sql: 'SELECT id, title FROM ticket', description: 'd' }),
  ps: () => [LIVE, GONE],
  'worker.read': () => ({ worker: LIVE.worker, address: LIVE.address, text: 'line one\nline two' }),
  'worker.send': () => ({ worker: LIVE.worker, address: LIVE.address, sent: true }),
  'approval.answer': params => ({ worker: LIVE.worker, address: LIVE.address, decision: (params as { decision: string }).decision, keys: ['1'], asked: 'Bash: git push' }),
  'worker.adopt': () => ({ worker: 'helper', address: 'abc' }),
  'ticket.ls': () => [{ id: 't1', title: 'hello', agency: 'design', stage: 'working', assignment: { id: 'a1', state: 'running' }, updatedAt: '2026-11-26T01:01:00Z' }],
  'ticket.show': () => ({ ticket: { id: 't1', title: 'hello', assignments: [{ id: 'a1', state: 'running', report: { state: 'progress', summary: 'half' } }] },
    binding: { name: LIVE.worker, address: 'term-1', state: 'running', recipe: 'fake' }, events: [{ seq: 1, at: '2026-11-26T01:00:00Z', type: 'ticket.opened', data: {} }] }),
  'ticket.note': () => ({ ticket: 't1', undelivered: 1 }),
  'ticket.retry': () => ({ ticket: 't1', assignment: 'a2', recipe: 'claude' }),
  'ticket.close': () => ({ ticket: 't1', ended: { at: '2026-11-26T01:02:00Z', reason: 'superseded:t2' } }),
  'ticket.handoff': () => ({ ticket: 't1', assignment: 'a2', recipe: 'codex', closure: 'handed_off_to:codex' }),
  'ticket.block': () => ({ ticket: 't1', attention: { id: 'q1', question: 'Blocked on keys: no access' }, trigger: 'direct:1' }),
  'ticket.resolve': () => ({ ticket: 't1', resolved: 'Blocked on keys: no access', trigger: 'direct:2' }),
  'inbox.leave': () => ({ ticket: 't1', message: 'm1', state: 'queued', reused: false }),
  'inbox.ls': () => [{ ticket: 't1', id: 'm1', seq: 1, from: 'person', at: '2026-11-28T01:00:00Z', state: 'delivered', text: 'use the spare key' },
    { ticket: 't1', id: 'm2', seq: 2, from: 'person', at: '2026-11-28T01:05:00Z', state: 'rung', ringUncertain: true, text: 'and lock the door' }],
  'inbox.read': () => ({ ticket: 't1', messages: [{ id: 'm1', from: 'person', at: '2026-11-28T01:00:00Z', text: 'use the spare key' }] }),
  'inbox.ack': () => ({ ticket: 't1', acknowledged: ['m1'] }),
  report: params => ({ ticket: 't1', state: (params as { state: string }).state, ok: true }),
  'workflow.start': () => ({ run_id: 'r1', state: 'running' }),
  'workflow.status': () => ({ runs: [RUN] }),
  'workflow.ls': () => ({ runs: [RUN, { run_id: 'r0', name: 'old', state: 'failed', started_at: '2026-11-27T09:00:00.000Z', error: 'aborted: wrong', nodes: [] }] }),
  'workflow.trace': () => ({ run_id: 'r1', lines: [{ type: 'launched' }, { type: 'started', key: 'k1', agentId: 'n1', label: 'plan' },
    { type: 'result', key: 'k1', agentId: 'n1', result: { ok: true } }, { type: 'failed', key: 'k2', agentId: 'n2', error: 'boom' }] }),
  'workflow.abort': () => ({ run: { run_id: 'r1', state: 'failed' } }),
  'workflow.hold': () => ({ run: { run_id: 'r1', state: 'running', hold: { by: 'the person', at: '2026-11-28T00:00:00.000Z' } } }),
  'workflow.resume': () => ({ run: { run_id: 'r1', state: 'running' } }),
  'recipe.ls': () => [{ name: 'fake', harness: 'fake', use_when: 'tests', caveat: 'none', default: true }],
  'recipe.show': () => ({ name: 'fake', harness: 'fake', argv: ['node', 'w.mjs'], default: true }),
  'recipe.check': () => [{ name: 'fake', ok: true, problems: [] }],
  'recipe.reload': () => ({ path: '/home/me/.config/agency/factory-floor/floor.jsonc', recipes: ['fake', 'fake-two'], defaultRecipe: 'fake',
    added: ['fake-two'], removed: [], changed: [], notReloaded: ['executor'], note: 'only recipes and defaultRecipe are reloaded',
    orphaned: [{ worker: 'fl-old-t0-a1', recipe: 'gone' }] }),
}

let root: string
let socket: string
let server: ControlServer
let token: { token: string; file: string }
let override: Record<string, (params: unknown) => unknown> = {}
const seen: Seen[] = []
const hellos: Record<string, unknown>[] = []

beforeAll(async () => {
  // Short base: the socket path must stay within 107 bytes whatever TMPDIR is.
  const base = tmpdir().length < 60 ? tmpdir() : '/tmp'
  root = await mkdtemp(join(base, 'ffcli-'))
  socket = join(root, 'agency-floor', 'cli.sock')
  token = await issueToken(join(root, 'tokens'), 'a1')
  server = await createControlServer<Identity>({
    path: socket,
    onHello: params => {
      hellos.push(params)
      if (typeof params.terminal !== 'string') return { identity: { role: 'person' }, result: PERSON }
      if (params.token !== token.token) throw new ControlError('forbidden', `the launch token does not match worker ${params.terminal}`)
      return { identity: { role: 'worker', terminal: params.terminal }, result: WORKER }
    },
    dispatch: (method, params, call) => {
      seen.push({ method, params, who: call.identity })
      if (method === 'whoami' && call.identity.role === 'worker') return WORKER
      const answer = override[method] ?? ANSWERS[method]
      if (!answer) throw new ControlError('not_found', `no control method ${method} on this floor`, { rpcCode: -32601 })
      return answer(params)
    },
  })
})

afterEach(() => {
  seen.length = 0
  hellos.length = 0
  override = {}
})

afterAll(async () => {
  await server.close()
  await rm(root, { recursive: true, force: true })
})

interface Ran { code: number; out: string; err: string; runs: { command: string; args: string[]; env: Record<string, string> }[] }

async function agency(argv: string[], env: Record<string, string> = {}, ran: RunResult = { status: 0, signal: null }): Promise<Ran> {
  const result: Ran = { code: -1, out: '', err: '', runs: [] }
  const io: CliIo = {
    env: { AGENCY_FLOOR_SOCKET: socket, ...env },
    cwd: '/work/here',
    out: text => { result.out += text },
    err: text => { result.err += text },
    run: (command, args, childEnv) => { result.runs.push({ command, args: [...args], env: childEnv }); return ran },
  }
  result.code = await runVerbs(argv, io, VERBS, usage(VERBS))
  return result
}

/** Each verb that is one call: its command line, the method and the params the floor must receive. */
const REQUESTS: [string[], string, unknown][] = [
  [['status'], 'status', undefined],
  [['status', '--estate'], 'estate', undefined],
  [['scheduled', 'outcomes'], 'scheduled.outcomes', {}],
  [['scheduled', 'outcomes', 'nightly', '--agency', 'master', '--limit', '5'], 'scheduled.outcomes', { item: 'nightly', agency: 'master', limit: 5 }],
  [['pause', '--reason', 'lunch'], 'pause', { reason: 'lunch' }],
  [['resume'], 'resume', {}],
  [['up'], 'up', { mode: 'existing' }],
  [['up', '--plan'], 'up', { mode: 'plan' }],
  [['down', '--reason', 'night'], 'down', { reason: 'night' }],
  [['whoami'], 'whoami', undefined],
  [['say', 'hello', 'floor', '--to', 't1'], 'say', { text: 'hello floor', to: 't1' }],
  [['say', 'hello', 'floor', '--recipe', 'fake'], 'say', { text: 'hello floor', recipe: 'fake' }],
  [['view', 'needs-me', '--limit', '5'], 'view', { name: 'needs-me', limit: 5 }],
  [['view', 'recent', '--sql'], 'view', { name: 'recent', sql: true }],
  [['ps', '--all'], 'ps', { all: true }],
  [['ps', '--agency', 'design'], 'ps', { agency: 'design' }],
  [['read', 'fl-w', '--lines', '20'], 'worker.read', { worker: 'fl-w', lines: 20 }],
  [['send', 'fl-w', 'go', 'on', '--if', 'idle', '--wait', '--timeout', '30'], 'worker.send', { worker: 'fl-w', text: 'go on', wait: true, if: 'idle', timeout: 30 }],
  [['approve', 'fl-w'], 'approval.answer', { worker: 'fl-w', decision: 'approve' }],
  [['deny', 'fl-w'], 'approval.answer', { worker: 'fl-w', decision: 'deny' }],
  [['adopt', 'abc', '--as', 'helper'], 'worker.adopt', { terminal: 'abc', as: 'helper' }],
  [['adopt', 'abc', '--as', 'helper', '--role', 'worker', '--recipe', 'claude', '--force'], 'worker.adopt',
    { terminal: 'abc', as: 'helper', role: 'worker', recipe: 'claude', force: true }],
  [['ticket', 'ls', '--open', '--limit', '7'], 'ticket.ls', { open: true, limit: 7 }],
  [['ticket', 'ls', '--agency', 'design'], 'ticket.ls', { agency: 'design' }],
  [['ticket', 'show', 't1'], 'ticket.show', { id: 't1' }],
  [['ticket', 'note', 't1', 'the', 'key', 'is', 'blue'], 'ticket.note', { id: 't1', text: 'the key is blue' }],
  [['ticket', 'retry', 't1', '--recipe', 'claude'], 'ticket.retry', { id: 't1', recipe: 'claude' }],
  [['ticket', 'close', 't1', '--reason', 'superseded', '--target', 't2'], 'ticket.close', { id: 't1', reason: 'superseded', target: 't2' }],
  [['ticket', 'close', 't1', '--reason', 'canceled'], 'ticket.close', { id: 't1', reason: 'canceled' }],
  [['ticket', 'handoff', 't1', '--to', 'codex'], 'ticket.handoff', { id: 't1', to: 'codex' }],
  [['ticket', 'block', 't1', '--on', 'keys', '--why', 'no access'], 'ticket.block', { id: 't1', on: 'keys', why: 'no access' }],
  [['ticket', 'resolve', 't1', 'use', 'the', 'spare'], 'ticket.resolve', { id: 't1', text: 'use the spare' }],
  [['ticket', 'resolve', 't1'], 'ticket.resolve', { id: 't1' }],
  [['inbox', 'leave', 't1', 'use', 'the', 'spare', 'key', '--message', 'k1'], 'inbox.leave', { id: 't1', text: 'use the spare key', message: 'k1' }],
  [['inbox', 'ls'], 'inbox.ls', {}],
  [['inbox', 'ls', 't1'], 'inbox.ls', { id: 't1' }],
  [['workflow', 'start', 'flows/three.js', '--args', '{"n":3}', '--recipe', 'fake', '--max-agents', '9'], 'workflow.start',
    { script: '/work/here/flows/three.js', cwd: '/work/here', args: { n: 3 }, recipe: 'fake', max_agents: 9 }],
  [['workflow', 'start', 'flows/three.js', '--budget', '40000'], 'workflow.start',
    { script: '/work/here/flows/three.js', cwd: '/work/here', budget: 40000 }],
  [['workflow', 'start', '/abs/flow.js', '--cwd', 'sub'], 'workflow.start', { script: '/abs/flow.js', cwd: '/work/here/sub' }],
  [['workflow', 'status', 'r1'], 'workflow.status', { run: 'r1' }],
  [['workflow', 'status'], 'workflow.status', {}],
  [['workflow', 'ls'], 'workflow.ls', undefined],
  [['workflow', 'trace', 'r1'], 'workflow.trace', { run: 'r1' }],
  [['workflow', 'abort', 'r1', '--reason', 'wrong'], 'workflow.abort', { run: 'r1', reason: 'wrong' }],
  [['workflow', 'hold', 'r1', '--reason', 'later'], 'workflow.hold', { run: 'r1', reason: 'later' }],
  [['workflow', 'hold', 'r1'], 'workflow.hold', { run: 'r1' }],
  [['workflow', 'resume', 'r1'], 'workflow.resume', { run: 'r1' }],
  [['recipe', 'ls'], 'recipe.ls', undefined],
  [['recipe', 'show', 'fake'], 'recipe.show', { name: 'fake' }],
  [['recipe', 'check'], 'recipe.check', {}],
  [['recipe', 'reload'], 'recipe.reload', undefined],
]

describe('each verb', () => {
  it.each(REQUESTS)('%j sends its request and prints text, or the answer as JSON', async (argv, method, params) => {
    const text = await agency(argv)
    expect(text.err).toBe('')
    expect(text.code).toBe(0)
    expect(seen).toEqual([{ method, params, who: { role: 'person' } }])
    expect(text.out.trim()).not.toBe('')
    expect(text.out.trimStart()[0]).not.toMatch(/[[{]/)
    seen.length = 0
    const json = await agency([...argv, '--json'])
    expect(json.code).toBe(0)
    expect(seen.map(item => item.method)).toEqual([method])
    expect(JSON.parse(json.out)).toEqual(JSON.parse(JSON.stringify((ANSWERS[method]!)(params))))
  })

  it('takes --json and --socket before the verb too', async () => {
    const ran = await agency(['--json', '--socket', socket, 'status'], { AGENCY_FLOOR_SOCKET: '/nowhere/floor.sock' })
    expect(ran.code).toBe(0)
    expect(JSON.parse(ran.out)).toEqual(STATUS)
  })

  it('reads every word after `--` as the verb\'s own, a global flag\'s name included', async () => {
    const ran = await agency(['say', '--', '--json', 'is', 'broken'])
    expect(ran.code).toBe(0)
    expect(seen).toEqual([{ method: 'say', params: { text: '--json is broken' }, who: { role: 'person' } }])
    expect(ran.out.trimStart()[0]).not.toMatch(/[[{]/)
  })

  it('covers every verb of the table that is one call', () => {
    const tested = new Set(REQUESTS.map(([argv]) => findVerb(VERBS, argv)?.verb.name))
    const special = new Set(['attach', 'report', 'inbox read', 'inbox ack', 'discover', 'handover', 'relay'])
    expect(VERBS.map(verb => verb.name).filter(name => !tested.has(name) && !special.has(name))).toEqual([])
  })
})

describe('human output', () => {
  it('recipe reload prints what changed, what waits for a restart, and a worker of a removed recipe', async () => {
    const { out } = await agency(['recipe', 'reload'])
    expect(out).toMatch(/^reloaded 2 recipes from \/home\/me\/\.config\/agency\/factory-floor\/floor\.jsonc$/m)
    expect(out).toMatch(/^added +fake-two$/m)
    expect(out).toMatch(/^not reloaded +executor \(a restart applies them\)$/m)
    expect(out).toContain('worker fl-old-t0-a1 still runs under the removed recipe gone; a relaunch of it is refused')
  })

  it('approve and deny print the worker and what its prompt asked', async () => {
    expect((await agency(['approve', 'fl-w'])).out).toBe(`approved ${LIVE.worker}: Bash: git push\n`)
    expect((await agency(['deny', 'fl-w'])).out).toBe(`denied ${LIVE.worker}: Bash: git push\n`)
  })

  it('status prints a held launch with why it waits', async () => {
    const { out } = await agency(['status'])
    expect(out).toMatch(/^held +a-held \(ticket t3\) held: hc is not reachable: the core is down$/m)
    expect(out).toMatch(/^workers +3 running$/m)
    expect(out).toMatch(/^hc +connected, core core-1 \(hc 0\.1\.22\)$/m)
  })

  it('status prints one honest screen: state, hc, the Sources that are on with their health, Tickets, workers, what needs a person, problems', async () => {
    const { out } = await agency(['status'])
    expect(out).toBe([
      'state      running',
      'hc         connected, core core-1 (hc 0.1.22)',
      'web        port 3182',
      'sources',
      '           intent ready: 2 Intents read',
      '           github error: 3 consecutive failed polls',
      '           direct unreported',
      'tickets    2 open',
      'workers    3 running',
      'held       a-held (ticket t3) held: hc is not reachable: the core is down',
      'needs you',
      '           ticket t2 Rename the build job: attention (Which branch?)',
      '           ticket t4 Push the fix: blocked [permission: Bash: git push]',
      'problem    github error: 3 consecutive failed polls',
      ''].join('\n'))
    expect(out).not.toMatch(/brain/i)
  })

  it('status says what is quiet: paused, no Source on, nothing needs a person', async () => {
    override.status = () => ({ ...STATUS, paused: true, sources: [], needsMe: [], counts: { open: 0, running: 0, needsMe: 0 }, workers: { running: 0, held: [] },
      health: [], hc: { connected: false, core: null, version: null, why: 'no socket' } })
    const { out } = await agency(['status'])
    expect(out).toMatch(/^state +paused: Sources record, nothing is admitted or launched until agency resume$/m)
    expect(out).toMatch(/^hc +not connected: no socket$/m)
    expect(out).toMatch(/^sources +none on$/m)
    expect(out).toMatch(/^needs you +nothing$/m)
  })

  it('status --estate prints the work in process of each recipe and the open Intents with where they stand', async () => {
    const { out, code } = await agency(['status', '--estate'])
    expect(code).toBe(0)
    expect(out).toMatch(/^floor +3 in process$/m)
    expect(out).toMatch(/^intents +source on: 2 with no live Ticket, 1 worked on$/m)
    expect(out).toMatch(/^ +master +\/home\/me\/\.agency\/intent$/m)
    expect(out).toMatch(/^ +design +\/home\/me\/design\/\.agency\/intent$/m)
    expect(out).toMatch(/^RECIPE +HARNESS +RUNNING +USE WHEN$/m)
    expect(out).toMatch(/^claude +claude +0 +real work$/m)
    expect(out).toMatch(/^fake +fake +3 +tests$/m)
    expect(out).toMatch(/^master +tidy-docs +unread +2026-11-20T10:00:00\.000Z +Tidy the docs$/m)
    expect(out).toMatch(/^design +say-hello +ended completed \(t9\) +2026-11-21T10:00:00\.000Z +-$/m)
    expect(out.split('\n').every(line => line === line.trimEnd())).toBe(true)
  })

  it('scheduled outcomes is a table of each occurrence with the due ones it missed, what it became and how it ended, and says older ones exist', async () => {
    const { out, code } = await agency(['scheduled', 'outcomes', 'nightly'])
    expect(code).toBe(0)
    expect(out).toMatch(/^DUE +AGENCY +ITEM +MISSED +STATE +OUTCOME +BECAME +WHY$/m)
    expect(out).toMatch(/^2026-11-28T02:00:00\.000Z +master +nightly +0 +ended +completed +ticket t4 +-$/m)
    expect(out).toMatch(/^2026-11-27T02:00:00\.000Z +master +nightly +2 +refused +- +- +not now$/m)
    expect(out).toContain('older occurrences exist; --limit shows more')
    expect(out.split('\n').every(line => line === line.trimEnd())).toBe(true)
  })

  it('ps is an aligned table; a worker hc no longer shows reads gone', async () => {
    const { out } = await agency(['ps'])
    const lines = out.trimEnd().split('\n')
    expect(lines[0]).toMatch(/^WORKER\s+AGENCY\s+ROLE\s+STATE\s+HC\s+TICKET\s+RECIPE\s+FOLDER\s+ADDRESS$/)
    expect(lines[1]).toMatch(/^fl-hello-t1-a1\s+design\s+worker\s+running\s+working\s+t1\s+fake\s+\/w\s+term-1$/)
    expect(lines[2]).toMatch(/^fl-old-t0-a1\s+design\s+worker\s+running\s+gone\s+t0\s+fake\s+\/w\s+term-0$/)
    expect(lines.every(line => line === line.trimEnd())).toBe(true)
  })

  it('workflow ls, status and trace print tables and text, and --json keeps the answer', async () => {
    const ls = (await agency(['workflow', 'ls'])).out.trimEnd().split('\n')
    expect(ls[0]).toMatch(/^RUN\s+NAME\s+STATE\s+NODES\s+STARTED\s+OCCURRENCE\s+ERROR$/)
    expect(ls[1]).toMatch(/^r1\s+three\s+held\s+2\s+2026-11-28T00:00:00\.000Z\s+nightly-flow@20261128T0000Z\s+-$/)
    expect(ls[2]).toMatch(/^r0\s+old\s+failed\s+0\s+2026-11-27T09:00:00\.000Z\s+-\s+aborted: wrong$/)
    expect((await agency(['workflow', 'status'])).out).toMatch(/^RUN +NAME +STATE/)
    const one = (await agency(['workflow', 'status', 'r1'])).out
    expect(one).toMatch(/^run +r1$/m)
    expect(one).toMatch(/^held +by the person at 2026-11-28T00:05:00\.000Z after plan$/m)
    expect(one).toMatch(/^occurrence +nightly-flow@20261128T0000Z \(item nightly-flow of agency master, due 2026-11-28T00:00:00\.000Z\)$/m)
    expect(one).toMatch(/^budget +1000 output tokens$/m)
    expect(one).toMatch(/^tokens +404 output and 120 input tokens over 1 node; 1 node not measured$/m)
    expect(one).toMatch(/^NODE +LABEL +STATE +TICKET +WHY$/m)
    expect(one).toMatch(/^n2 +- +ticket +t7 +-$/m)
    const trace = (await agency(['workflow', 'trace', 'r1'])).out.trimEnd().split('\n')
    expect(trace[0]).toMatch(/^TYPE\s+KEY\s+AGENT\s+DETAIL$/)
    expect(trace[1]).toMatch(/^launched\s+-\s+-\s+-$/)
    expect(trace[2]).toMatch(/^started\s+k1\s+n1\s+plan$/)
    expect(trace[3]).toMatch(/^result\s+k1\s+n1\s+\{"ok":true\}$/)
    expect(trace[4]).toMatch(/^failed\s+k2\s+n2\s+boom$/)
    for (const [argv, method] of [[['workflow', 'ls'], 'workflow.ls'], [['workflow', 'status', 'r1'], 'workflow.status'], [['workflow', 'trace', 'r1'], 'workflow.trace']] as const) {
      expect(JSON.parse((await agency([...argv, '--json'])).out), method).toEqual(ANSWERS[method]!(undefined))
    }
  })

  it('inbox ls prints where each message stands, and a doorbell whose answer was lost as unconfirmed', async () => {
    expect((await agency(['inbox', 'ls', 't1'])).out).toBe('t1  m1  delivered  person  2026-11-28T01:00:00Z  use the spare key\n'
      + 't1  m2  rung (unconfirmed)  person  2026-11-28T01:05:00Z  and lock the door\n')
  })

  it('view --sql prints the query; there is no eval verb: a request is admitted by rule', async () => {
    expect((await agency(['view', 'recent', '--sql'])).out).toBe('SELECT id, title FROM ticket\n')
    for (const argv of [['eval', 'ls'], ['eval', 'decide', 'e1', '--ignore', '--reason', 'x']]) {
      const ran = await agency(argv)
      expect(ran.code, argv.join(' ')).not.toBe(0)
    }
    expect(seen.map(item => item.method)).toEqual(['view'])
  })
})

describe('exit codes', () => {
  const KINDS: [string, number][] = [['not_found', 3], ['unavailable', 5], ['invalid_params', 6], ['blocked', 9], ['conflict', 10],
    ['forbidden', 13], ['internal', 1], ['later', 1]]

  it.each(KINDS)('an error of kind %s exits %i, with its hint', async (kind, code) => {
    override['ticket.show'] = () => { throw new ControlError(kind, 'it did not work', { hint: 'try the other one' }) }
    const text = await agency(['ticket', 'show', 't1'])
    expect(text.code).toBe(code)
    expect(text.out).toBe('')
    expect(text.err).toBe(`agency ticket show: ${kind}: it did not work\n  hint: try the other one\n`)
    const json = await agency(['ticket', 'show', 't1', '--json'])
    expect(json.code).toBe(code)
    expect(JSON.parse(json.err)).toEqual({ error: { kind, message: 'it did not work', hint: 'try the other one' } })
  })

  it('ticket show prints the pull request a Ticket claimed and what it follows', async () => {
    override['ticket.show'] = () => ({ ticket: { id: 't1', title: 'hello', assignments: [],
      follows: [{ thread: 'github:42', own: true }, { thread: 'github:9', own: false, closed: { at: '2026-11-28T00:00:00Z', outcome: 'merged' } }] }, events: [] })
    const ran = await agency(['ticket', 'show', 't1'])
    expect(ran.out).toContain('claimed')
    expect(ran.out).toMatch(/claimed\s+github:42 \(open\)/)
    expect(ran.out).toMatch(/follows\s+github:42 \(open\), github:9 \(merged\)/)
  })

  it('a handler that throws something else is internal: exit 1', async () => {
    override.status = () => { throw new Error('boom') }
    expect((await agency(['status'])).code).toBe(1)
  })

  it('no floor on the socket is unavailable: exit 5', async () => {
    const ran = await agency(['status'], { AGENCY_FLOOR_SOCKET: join(root, 'nobody.sock') })
    expect(ran.code).toBe(5)
    expect(ran.err).toContain('no floor listens at')
  })

  it('discover and handover reach methods no handler answers yet: not_found, exit 3', async () => {
    expect((await agency(['discover'])).code).toBe(3)
    expect((await agency(['handover', 'fl-helper', '--to', 'helper-2'])).code).toBe(3)
    expect(seen.map(item => [item.method, item.params])).toEqual([['worker.discover', undefined], ['worker.handover', { worker: 'fl-helper', to: 'helper-2' }]])
  })

  it.each([
    [['frobnicate']], [[]], [['ticket', 'ls', '--bogus']], [['ticket', 'show']], [['status', 'extra']], [['pause']],
    [['ticket', 'ls', '--limit', '0']], [['read', 'w', '--lines', 'many']], [['send', 'w', 'x', '--if', 'sometimes']], [['up', '--plan', '--fresh']],
    [['workflow', 'start', 'f.js', '--args', '{nope']], [['workflow', 'start', 'f.js', '--budget', '0']], [['workflow', 'start', 'f.js', '--budget', '1e4']],
    [['adopt', 'abc']], [['adopt', 'abc', '--as', 'x', '--role', 'boss']], [['adopt', 'abc', '--as', 'x', '--role', 'brain']],
    [['ps', '--socket']], [['ps', '--profile']],
  ])('%j is a usage error: exit 2, nothing sent', async argv => {
    const ran = await agency(argv)
    expect(ran.code).toBe(2)
    expect(ran.err).toContain('usage: agency')
    expect(seen).toEqual([])
  })

  it('--help prints the verb\'s usage and exits 0 without connecting', async () => {
    const ran = await agency(['ticket', 'close', '--help'])
    expect(ran.code).toBe(0)
    expect(ran.out).toContain('usage: agency ticket close <id> --reason <reason> [--target <t>]')
    expect(seen).toEqual([])
  })
})

describe('ticket close', () => {
  it.each([
    [[], 'a closure reason is required'],
    [['--reason', 'bored'], 'unknown closure reason "bored"'],
    [['--reason', 'superseded'], 'superseded needs a target'],
  ])('refuses %j before asking the floor: invalid_params, exit 6', async (flags, message) => {
    const ran = await agency(['ticket', 'close', 't1', ...flags])
    expect(ran.code).toBe(6)
    expect(ran.err).toContain(`agency ticket close: invalid_params: ${message}`)
    expect(seen).toEqual([])
  })

  it('a closure the floor refuses is exit 6 as well', async () => {
    override['ticket.close'] = () => { throw new ControlError('invalid_params', 'a closure target may be at most 200 characters', { data: { code: 'invalid_target' } }) }
    expect((await agency(['ticket', 'close', 't1', '--reason', 'canceled'])).code).toBe(6)
  })
})

describe('identity', () => {
  it('report outside a worker terminal exits 13 without connecting', async () => {
    const ran = await agency(['report', 'ready', 'all', 'done'])
    expect(ran.code).toBe(13)
    expect(ran.err).toContain('agency report: forbidden: agency report runs inside a worker\'s terminal: HC_TERMINAL_ID is not set')
    expect(hellos).toEqual([])
    expect(seen).toEqual([])
  })

  it('report says hello with its terminal and launch token first, then reports on its own Ticket', async () => {
    const ran = await agency(['report', 'blocked', 'need', 'the', 'keys', '--human-action', 'hand over the keys', '--reply-to', 'direct:x'],
      { HC_TERMINAL_ID: 'term-1', AGENCY_FLOOR_TOKEN_FILE: token.file })
    expect(ran.err).toBe('')
    expect(ran.code).toBe(0)
    expect(hellos).toEqual([{ terminal: 'term-1', token: token.token }])
    expect(seen).toEqual([{ method: 'report', params: { state: 'blocked', summary: 'need the keys', human_action: 'hand over the keys',
      reply_to_trigger_id: 'direct:x' }, who: { role: 'worker', terminal: 'term-1' } }])
    expect(ran.out).toBe('reported blocked on ticket t1\n')
  })

  it('inbox read and inbox ack say hello as the worker, read its messages, and acknowledge them by id or all of them', async () => {
    const env = { HC_TERMINAL_ID: 'term-1', AGENCY_FLOOR_TOKEN_FILE: token.file }
    const read = await agency(['inbox', 'read'], env)
    expect(read.code).toBe(0)
    expect(read.out).toBe('m1 (person, 2026-11-28T01:00:00Z):\nuse the spare key\n')
    expect((await agency(['inbox', 'ack', 'm1'], env)).out).toBe('acknowledged 1 message\n')
    expect((await agency(['inbox', 'ack'], env)).code).toBe(0)
    expect(seen.map(call => call.method)).toEqual(['inbox.read', 'inbox.ack', 'inbox.ack'])
    expect(seen[1]!.params).toEqual({ ids: ['m1'] })
    expect(seen[2]!.params ?? {}).toEqual({})
    expect((await agency(['inbox', 'read'])).code).toBe(13)
  })

  it('report --pr names the pull request of the work; anything but a number is a usage error', async () => {
    const env = { HC_TERMINAL_ID: 'term-1', AGENCY_FLOOR_TOKEN_FILE: token.file }
    expect((await agency(['report', 'ready', 'opened', 'it', '--pr', '42'], env)).code).toBe(0)
    expect(seen.at(-1)).toMatchObject({ method: 'report', params: { state: 'ready', summary: 'opened it', pr_number: 42 } })
    const before = seen.length
    const bad = await agency(['report', 'ready', 'opened', 'it', '--pr', 'forty'], env)
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('--pr takes a pull request number')
    expect(seen).toHaveLength(before)
  })

  it('report names the worker by AGENCY_WORKER when hc set no terminal id', async () => {
    const ran = await agency(['report', 'ready', 'done'], { AGENCY_WORKER: 'fl-hello-t1-a1', AGENCY_FLOOR_TOKEN_FILE: token.file })
    expect(ran.code).toBe(0)
    expect(hellos).toEqual([{ terminal: 'fl-hello-t1-a1', token: token.token }])
  })

  it('report finds its token under AGENCY_FLOOR_LAUNCH_FILE when a harness scrubbed AGENCY_FLOOR_TOKEN_FILE (dsh)', async () => {
    const ran = await agency(['report', 'ready', 'done'], { HC_TERMINAL_ID: 'term-1', AGENCY_FLOOR_LAUNCH_FILE: token.file })
    expect(ran.err).toBe('')
    expect(ran.code).toBe(0)
    expect(hellos).toEqual([{ terminal: 'term-1', token: token.token }])
  })

  it('a wrong token, a missing token or an unreadable token file is forbidden: exit 13', async () => {
    const wrong = join(root, 'tokens', 'wrong.token')
    await issueToken(join(root, 'tokens'), 'wrong')
    expect((await agency(['report', 'ready', 'x'], { HC_TERMINAL_ID: 'term-1', AGENCY_FLOOR_TOKEN_FILE: wrong })).code).toBe(13)
    expect((await agency(['report', 'ready', 'x'], { HC_TERMINAL_ID: 'term-1' })).code).toBe(13)
    const missing = await agency(['report', 'ready', 'x'], { HC_TERMINAL_ID: 'term-1', AGENCY_FLOOR_TOKEN_FILE: join(root, 'tokens', 'none.token') })
    expect(missing.code).toBe(13)
    expect(missing.err).toContain('cannot read the launch token')
    expect(seen).toEqual([])
  })

  it('inside a floor-launched terminal every verb says who it is; in a person\'s own hc terminal it is the person', async () => {
    const worker = await agency(['whoami', '--json'], { HC_TERMINAL_ID: 'term-1', AGENCY_FLOOR_TOKEN_FILE: token.file })
    expect(JSON.parse(worker.out)).toEqual(WORKER)
    expect(hellos).toEqual([{ terminal: 'term-1', token: token.token }])
    hellos.length = 0
    const person = await agency(['whoami', '--json'], { HC_TERMINAL_ID: 'term-tom' })
    expect(JSON.parse(person.out)).toEqual(PERSON)
    expect(hellos.filter(hello => hello.terminal !== undefined)).toEqual([])
  })
})

describe('attach', () => {
  const env = { HC_BIN: '/opt/hc/herdr-core', HOME: '/home/t', HC_SOCKET: '/run/x/default.sock', PATH: '/bin', ANTHROPIC_API_KEY: 'sk-no',
    SSH_AUTH_SOCK: '/tmp/agent' }

  it('finds the worker through ps and runs hc attach on its address with a cleaned environment', async () => {
    const ran = await agency(['attach', 'fl-hello-t1-a1', '--read-only'], env)
    expect(ran.code).toBe(0)
    expect(seen.map(item => item.method)).toEqual(['ps'])
    expect(ran.runs).toEqual([{ command: '/opt/hc/herdr-core', args: ['attach', 'term-1', '--observe'],
      env: { HOME: '/home/t', HC_SOCKET: '/run/x/default.sock', PATH: '/bin' } }])
  })

  it('takes the terminal id too, defaults to herdr-core, and exits with hc\'s code or 128 + its signal', async () => {
    const plain = await agency(['attach', 'term-1'], {}, { status: 4, signal: null })
    expect(plain.runs[0]!.command).toBe('herdr-core')
    expect(plain.runs[0]!.args).toEqual(['attach', 'term-1'])
    expect(plain.code).toBe(4)
    expect((await agency(['attach', 'term-1'], {}, { status: null, signal: 'SIGTERM' })).code).toBe(143)
  })

  it('a worker the floor does not have, or whose terminal is gone, is not_found and runs nothing', async () => {
    const unknown = await agency(['attach', 'fl-nobody'], env)
    expect(unknown.code).toBe(3)
    const gone = await agency(['attach', 'fl-old-t0-a1'], env)
    expect(gone.code).toBe(3)
    expect(gone.err).toContain('is not on the core the floor follows')
    expect([...unknown.runs, ...gone.runs]).toEqual([])
  })

  it('a missing hc binary is unavailable: exit 5', async () => {
    const error = Object.assign(new Error('spawn herdr-core ENOENT'), { code: 'ENOENT' })
    expect((await agency(['attach', 'term-1'], {}, { status: null, signal: null, error })).code).toBe(5)
  })
})

describe('the binaries and docs', () => {
  const node = { ...process.env, AGENCY_NODE: process.execPath }

  it('bin/agency --help lists every verb', () => {
    const ran = spawnSync(join(REPO, 'bin/agency'), ['--help'], { env: node, encoding: 'utf8' })
    expect(ran.status).toBe(0)
    for (const verb of VERBS) expect(ran.stdout).toContain(`agency ${verb.name}`)
    for (const verb of ['serve', '--dump-config', 'mcp', '--version']) expect(ran.stdout).toContain(`agency ${verb}`)
  })

  it('bin/floor-say is agency say', () => {
    const ran = spawnSync(join(REPO, 'bin/floor-say'), ['--help'], { env: node, encoding: 'utf8' })
    expect(ran.status).toBe(0)
    expect(ran.stdout).toContain('usage: agency say <text>... [--to <ticket>]')
  })

  it('docs/cli.md is the verb table as it is now (regenerate with packages/cli/scripts/docs.ts)', () => {
    expect(readFileSync(join(REPO, 'docs/cli.md'), 'utf8')).toBe(cliDocs(VERBS))
  })

  // The words after `agency` in a line of text name a verb of the floor's table, one main.ts runs itself, or a command
  // of the core, which main.ts hands to the generic client (@agency/cli) as a call on the socket.
  const PROCESS_WORDS = new Set(['serve', 'plugin', 'mcp', '--dump-config', '--version', '--help', 'help'])
  const CORE_COMMANDS = new Set(['commands', 'tree', 'agencies'])
  const verbsNamed = (text: string) => [...text.matchAll(/(?:^|[\s(])agency((?: [a-z-]+)+)/gm)].map(match => match[1]!.trim().split(' '))
  const unknown = (lines: string[][]) => lines.filter(words => !PROCESS_WORDS.has(words[0]!) && !CORE_COMMANDS.has(words[0]!) && !findVerb(VERBS, words))
  const shBlocks = (page: string) => [...page.matchAll(/^```sh\n([\s\S]*?)^```/gm)].map(match => match[1]!).join('\n')

  it('bin/agency with no arguments prints the ten-line start here, naming docs/getting-started.md, and exits 0', () => {
    const ran = spawnSync(join(REPO, 'bin/agency'), [], { env: node, encoding: 'utf8' })
    expect(ran.status).toBe(0)
    expect(ran.stderr).toBe('')
    const lines = ran.stdout.trimEnd().split('\n')
    expect(lines).toHaveLength(10)
    expect(lines[0]).toContain('Start here')
    expect(ran.stdout).toContain(join(REPO, 'docs/getting-started.md'))
    expect(existsSync(join(REPO, 'docs/getting-started.md'))).toBe(true)
    expect(ran.stdout).toBe(`${startHere(join(REPO, 'docs/getting-started.md'))}\n`)
    expect(unknown(verbsNamed(ran.stdout))).toEqual([])
  })

  it('every agency command in docs/getting-started.md names a verb (scripts/demo runs the page\'s steps)', () => {
    const named = verbsNamed(shBlocks(readFileSync(join(REPO, 'docs/getting-started.md'), 'utf8')))
    expect(named.length).toBeGreaterThan(30)
    expect(unknown(named)).toEqual([])
    expect(existsSync(join(REPO, 'scripts/demo'))).toBe(true)
  })

  it('every agency command in the README\'s start block names a verb', () => {
    const named = verbsNamed(shBlocks(readFileSync(join(REPO, 'README.md'), 'utf8')))
    expect(named.map(words => words[0])).toEqual(expect.arrayContaining(['status', 'say', 'ps']))
    expect(unknown(named)).toEqual([])
  })
})
