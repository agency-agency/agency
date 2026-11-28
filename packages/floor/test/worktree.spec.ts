// A worktree per Ticket (`worktree: true` on a recipe): the hc executor makes a git checkout through hc's worktree facet
// (`machine.exec` argv git, here run on the real git in a temporary repository) before a worker launches, and removes it once the
// Ticket and its workers ended. Over FakeHc and the real Store and Engine.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import { createHcWorktrees, type HcExec } from '@factory-floor/hc'
import { KV } from '@factory-floor/store'
import { Standing } from '../src/app/standing.ts'
import { SOURCE, message } from './fixture.ts'
import { AGENT, MASTER, hcFloor, type HcFloor } from './hc-harness.ts'

let floors: HcFloor[] = []
let base: string
let repo: string
let checkouts: string
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'agency-worktree-spec-')))
  repo = join(base, 'fixture')
  checkouts = join(base, 'checkouts')
  mkdirSync(repo)
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.email', 't@example.invalid'], ['config', 'user.name', 't'], ['commit', '-q', '--allow-empty', '-m', 'first']]) git(repo, args)
})
afterEach(async () => {
  for (const f of floors) { await f.stop().catch(() => {}); f.remove() }
  floors = []
  rmSync(base, { recursive: true, force: true })
})

function git(cwd: string, args: string[]) { return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }) }
const localExec: HcExec = async req => {
  const done = spawnSync(req.argv![0]!, req.argv!.slice(1), { cwd: req.cwd, env: { ...process.env, ...req.env }, encoding: 'buffer' })
  return { code: done.status, signal: null, stdout: new Uint8Array(done.stdout), stderr: new Uint8Array(done.stderr), ms: 1, timedOut: false, truncated: false }
}
const WORKTREE_AGENT = { ...AGENT, worktree: true, cwd: undefined }

/** A floor whose recipe `agent` asks for a worktree (or not), over the temporary repository. */
function floorOf(options: { worktree?: boolean; directory?: string; hc?: HcFloor['hc']; clock?: { now: number }; root?: string } = {}) {
  const worktrees = createHcWorktrees(localExec)
  const f = hcFloor({ ...options.directory ? { directory: options.directory } : {}, ...options.hc ? { hc: options.hc } : {}, ...options.clock ? { clock: options.clock } : {},
    recipes: { agent: options.worktree === false ? { ...AGENT } : { ...WORKTREE_AGENT } }, tunables: { stopGraceSeconds: 0, resumeDelaySeconds: 0 },
    extra: { worktrees, worktreeRoot: options.root ?? checkouts } })
  floors.push(f)
  return f
}
const here = (cwd = repo) => ({ cwd })
const listed = () => git(repo, ['worktree', 'list', '--porcelain']).stdout.split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9))
const eventsOf = (f: HcFloor, ticket: string, type: string): unknown[] =>
  (f.store.db.prepare('SELECT value FROM event WHERE ticket = ? AND type = ?').all(ticket, type) as { value: string }[]).map(row => JSON.parse(row.value))
const cwdOf = (f: HcFloor, ticketId: string): string => f.binding(ticketId)!.cwd!

describe('a recipe with worktree: true', () => {
  it('gives each of two Tickets its own checkout, and removes both once they ended; the branches stay', async () => {
    const f = floorOf()
    const one = await f.ticket('1', { name: 'fix-one', meta: here() })
    const two = await f.ticket('2', { name: 'fix-two', meta: here() })
    const [a, b] = [cwdOf(f, one.id), cwdOf(f, two.id)]
    expect(a).not.toBe(b)
    expect(a).toBe(join(checkouts, 'fixture', one.execution!.name))
    expect(b).toBe(join(checkouts, 'fixture', two.execution!.name))
    expect(f.launches.map(launch => launch.cwd)).toEqual([a, b])
    expect(listed()).toEqual([repo, a, b])
    expect(git(a, ['branch', '--show-current']).stdout.trim()).toBe(`agency/${one.execution!.name}`)
    expect(git(b, ['branch', '--show-current']).stdout.trim()).toBe(`agency/${two.execution!.name}`)
    // Work in one is invisible to the other.
    writeFileSync(join(a, 'one.txt'), 'one\n'); git(a, ['add', '.']); git(a, ['commit', '-q', '-m', 'one'])
    expect(existsSync(join(b, 'one.txt'))).toBe(false)
    await f.report(one.id, 'ready', 'one done')
    await f.settle()
    expect(existsSync(a)).toBe(false)
    expect(existsSync(b)).toBe(true)
    await f.report(two.id, 'ready', 'two done')
    await f.settle()
    expect(listed()).toEqual([repo])
    expect(f.store.get(KV.hc.worktree(one.id))).toMatchObject({ path: a, removedAt: expect.any(String) })
    expect(git(repo, ['log', '--format=%s', `agency/${one.execution!.name}`]).stdout.split('\n')).toContain('one')
    expect(eventsOf(f, one.id, 'worktree.removed')).toEqual([{ path: a, branch: `agency/${one.execution!.name}`, repo }])
  })

  it('tells the worker its checkout as the Ticket\'s directory, in its brief and in AGENCY_TICKET_DIR, never the shared repository', async () => {
    const f = floorOf()
    const t = await f.ticket('12', { meta: here() })
    const path = cwdOf(f, t.id)
    expect(f.launches[0]!.env.AGENCY_TICKET_DIR).toBe(path)
    expect(f.launches[0]!.argv.at(-1)).toContain(path)
    expect(f.launches[0]!.argv.at(-1)).not.toContain(repo)
  })

  it('makes the checkout again from its branch when a person\'s message resumes the Ticket after it ended', async () => {
    const f = floorOf()
    const t = await f.ticket('13', { meta: here() })
    const path = cwdOf(f, t.id)
    writeFileSync(join(path, 'first.txt'), 'first\n'); git(path, ['add', '.']); git(path, ['commit', '-q', '-m', 'first turn'])
    await f.report(t.id, 'ready', 'done')
    expect(existsSync(path)).toBe(false)
    f.engine.receive(message('13b', 'one more thing', { at: new Date(f.clock.now + 1000).toISOString(), threads: [{ source: SOURCE, id: 'thread-13' }] }))
    await f.settle()
    expect(f.get(t.id).assignments).toHaveLength(2)
    expect(f.binding(t.id)).toMatchObject({ state: 'running', cwd: path })
    expect(existsSync(join(path, 'first.txt'))).toBe(true)
    expect(f.store.get(KV.hc.worktree(t.id))?.removedAt).toBeUndefined()
    await f.report(t.id, 'ready', 'done again')
    expect(existsSync(path)).toBe(false)
    expect(eventsOf(f, t.id, 'worktree.removed')).toHaveLength(2)
  })

  it('records the checkout where git has it when the folder of checkouts is reached through a symlink, so it is found and removed', async () => {
    const real = join(base, 'real'); mkdirSync(real)
    const link = join(base, 'link'); symlinkSync(real, link)
    const f = floorOf({ root: link })
    const t = await f.ticket('14', { meta: here() })
    const path = cwdOf(f, t.id)
    expect(path).toBe(join(real, 'fixture', t.execution!.name))
    await f.report(t.id, 'failed', 'broke')
    f.engine.retryTicket(t.id)
    await f.settle()
    expect(f.binding(t.id)).toMatchObject({ state: 'running', cwd: path })
    await f.report(t.id, 'ready', 'done')
    expect(listed()).toEqual([repo])
    expect(existsSync(path)).toBe(false)
  })

  it('is off by default: a recipe without it works in the directory itself, and git is never called', async () => {
    const f = floorOf({ worktree: false })
    const t = await f.ticket('3', { meta: here() })
    expect(cwdOf(f, t.id)).toBe(repo)
    expect(f.store.get(KV.hc.worktree(t.id))).toBeUndefined()
    expect(listed()).toEqual([repo])
  })

  it('uses the recipe\'s own cwd as the repository when the Ticket names none', async () => {
    const f = floorOf()
    f.machine.recipes.agent = { ...WORKTREE_AGENT, cwd: repo }
    const t = await f.ticket('4')
    expect(cwdOf(f, t.id)).toBe(join(checkouts, 'fixture', t.execution!.name))
  })

  it('refuses a launch whose directory is no repository, and says so on the Ticket', async () => {
    const f = floorOf()
    const plain = join(base, 'plain'); mkdirSync(plain)
    const t = await f.ticket('5', { meta: here(plain) })
    expect(f.binding(t.id)).toBeUndefined()
    expect(f.store.get(KV.hc.worktree(t.id))).toBeUndefined()
    expect(JSON.stringify(f.get(t.id))).toContain('is not in a git worktree')
  })

  it('refuses when the floor has no hc worktree support', async () => {
    const f = hcFloor({ recipes: { agent: { ...WORKTREE_AGENT } } })
    floors.push(f)
    const t = await f.ticket('6', { meta: here() })
    expect(f.binding(t.id)).toBeUndefined()
    expect(JSON.stringify(f.get(t.id))).toContain('no hc worktree support')
  })

  it('leaves a checkout that holds uncommitted work, says why on the Ticket, and removes nothing else', async () => {
    const f = floorOf()
    const t = await f.ticket('7', { meta: here() })
    const path = cwdOf(f, t.id)
    writeFileSync(join(path, 'loose.txt'), 'not committed\n')
    await f.report(t.id, 'ready', 'done')
    await f.settle()
    expect(existsSync(join(path, 'loose.txt'))).toBe(true)
    expect(f.store.get(KV.hc.worktree(t.id))).toMatchObject({ path, kept: expect.stringContaining('untracked') })
    expect(f.warnings.join('\n')).toContain('was left')
    expect(eventsOf(f, t.id, 'worktree.kept')).toEqual([{ path, branch: `agency/${t.execution!.name}`, repo, why: expect.stringContaining('untracked') }])
    // It is not tried again.
    await f.advance(120_000)
    expect(f.store.get(KV.hc.worktree(t.id))?.removedAt).toBeUndefined()
  })

  it('finds the checkout again after a restart, with the worker adopted, and removes it when the Ticket ends afterwards', async () => {
    const clock = { now: Date.parse('2026-11-26T01:00:00.000Z') }
    const f = floorOf({ clock })
    const t = await f.ticket('8', { meta: here() })
    const path = cwdOf(f, t.id)
    const { directory, hc } = f
    await f.stop(); floors = floors.filter(item => item !== f)
    const g = floorOf({ directory, hc, clock })
    await g.settle()
    expect(g.boot).toEqual([{ adopted: 1, relaunched: 0, cut: 0, swept: 0 }])
    expect(g.binding(t.id)!.cwd).toBe(path)
    expect(existsSync(path)).toBe(true)
    await g.report(t.id, 'ready', 'done')
    await g.settle()
    expect(existsSync(path)).toBe(false)
    expect(listed()).toEqual([repo])
  })

  it('removes the checkout of a Ticket that ended while no floor ran, at the next start', async () => {
    const clock = { now: Date.parse('2026-11-26T01:00:00.000Z') }
    const f = floorOf({ clock })
    const t = await f.ticket('9', { meta: here() })
    const path = cwdOf(f, t.id)
    const { directory, hc } = f
    // The Ticket ends and its worker is gone, but the removal effect never ran.
    f.engine.report(t.id, { state: 'ready', summary: 'done' })
    await f.stop(); floors = floors.filter(item => item !== f)
    expect(existsSync(path)).toBe(true)
    const g = floorOf({ directory, hc, clock })
    await g.settle()
    expect(existsSync(path)).toBe(false)
    expect(g.store.get(KV.hc.worktree(t.id))?.removedAt).toBeDefined()
  })

  it('never lends a standing worker to a Ticket that needs a checkout of its own', async () => {
    const f = floorOf()
    f.machine.standing = [{ name: 'helper', role: 'worker', recipe: 'agent', cwd: repo, takesTickets: true }]
    await new Standing({ store: f.store, machine: f.machine, masterId: MASTER, hc: f.hc, socket: join(f.directory, 'control.sock'),
      brief: () => 'brief', launch: (launch, run) => run(launch), log: { info: () => {}, warn: () => {} } }).up('fresh')
    const t = await f.ticket('11', { meta: here() })
    expect(f.binding(t.id)).toMatchObject({ state: 'running', cwd: join(checkouts, 'fixture', t.execution!.name) })
    expect(f.binding(t.id)!.name).not.toBe('helper')
  })

  it('makes the checkout again on a relaunch after its folder was emptied, as a boot that clears the temporary directory does', async () => {
    const f = floorOf()
    const t = await f.ticket('15', { meta: here() })
    const path = cwdOf(f, t.id)
    git(path, ['commit', '-q', '--allow-empty', '-m', 'before the boot'])
    await f.report(t.id, 'failed', 'broke')
    rmSync(path, { recursive: true })
    f.engine.retryTicket(t.id)
    await f.settle()
    expect(f.binding(t.id)).toMatchObject({ state: 'running', cwd: path })
    expect(git(path, ['log', '-1', '--format=%s']).stdout.trim()).toBe('before the boot')
  })

  it('a retried Ticket\'s next worker works in the same checkout', async () => {
    const f = floorOf()
    const t = await f.ticket('10', { meta: here() })
    const path = cwdOf(f, t.id)
    await f.report(t.id, 'failed', 'broke')
    f.engine.retryTicket(t.id)
    await f.settle()
    expect(latestAssignment(f.get(t.id))!.id).not.toBe(f.get(t.id).assignments[0]!.id)
    expect(cwdOf(f, t.id)).toBe(path)
    expect(listed()).toEqual([repo, path])
  })
})
