import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Agencies from '@agency/agencies/service'
import Commands, { type CommandCall, type TableResult } from '@agency/commands'
import * as protocols from '../src/index.ts'
import { sha256 } from '../src/read.ts'

// Invented fixtures: a made-up "tidy" protocol in a made-up agency. Nothing here is copied from a real agency.

let home: string
afterEach(() => {
  if (home) rmSync(home, { recursive: true, force: true })
})

function write(path: string, text: string, modified?: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  if (modified) utimesSync(path, new Date(modified), new Date(modified))
}

const PLAYBOOK = '# Tidy protocol, PLAYBOOK v1\n\nSweep the desk.\n'
const SWEEP = '#!/bin/sh\necho swept\n'
const POLISH = '#!/bin/sh\necho polished\n'
const WORKFLOW = '// workflow\n'

/** The master agency with a protocol `tidy`; a second agency `empty` with no protocols folder at all. */
function fixture(): string {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'protocols-spec-')))
  mkdirSync(join(home, '.agency'), { recursive: true })
  mkdirSync(join(home, 'empty', '.agency'), { recursive: true })
  const dir = join(home, '.agency', 'protocols', 'tidy')
  write(join(dir, 'PLAYBOOK.md'), PLAYBOOK)
  write(join(dir, 'steps', 'sweep'), SWEEP)
  write(join(dir, 'steps', 'polish'), POLISH)
  write(join(dir, 'tidy.workflow.js'), WORKFLOW)
  write(join(dir, 'versions', 'v1-2026-01-01', 'MANIFEST.md'), 'x\n')
  const hashes = `\`\`\`\n${sha256(PLAYBOOK)}  PLAYBOOK.md\n${sha256(SWEEP)}  steps/sweep\n\`\`\`\n`
  write(join(dir, 'receipts', '2026-01-02.md'), `done\n\nSwept the desk with steps/sweep.\n\n${hashes}`, '2026-01-02T10:00:00Z')
  write(join(dir, 'receipts', '2026-01-03.md'), `partial: the drawer stuck\n\n${hashes}`, '2026-01-03T10:00:00Z')
  write(
    join(dir, 'PROPOSALS.md'),
    [
      '# Tidy: proposals',
      '',
      'Entry format:',
      '',
      '```',
      '## P<n>. <title>',
      '- Status: open | accepted',
      '```',
      '',
      '## P1. Promote steps/sweep',
      '- Date, run: 2026-01-02; 2026-01-02.md',
      '- Status: accepted 2026-01-04 by the owner; applied 2026-01-05',
      '',
      '## P2. Polish after sweep',
      '- Date, run: 2026-01-03; 2026-01-03.md',
      '- Status: open',
      '',
      '## P3. Drop the drawer',
      '- Date, run: 2026-01-03; 2026-01-03.md',
      '- Status: accepted 2026-01-04 by the owner',
      '',
      '## P4. Shelve it',
      '- Status: rejected 2026-01-04 (no)',
      '',
      '## P5 — Sweep twice',
      '- Status: accepted and applied 2026-01-06',
      '',
      '## Notes from the owner',
      '- Status: open, but this is a note and no entry',
      '',
    ].join('\n'),
  )
  return dir
}

async function boot() {
  const ctx = new Context()
  await ctx.plugin(Commands)
  await ctx.plugin(Agencies, { home })
  const fiber = ctx.plugin(protocols)
  await fiber
  return { ctx, fiber }
}

const call = (): CommandCall => ({ caller: { role: 'person' }, signal: AbortSignal.timeout(5000), notify: () => false })
const run = (ctx: Context, name: string, params: Record<string, unknown>) => ctx.commands.dispatch(name, params, call())
const table = async (ctx: Context, name: string, params: Record<string, unknown>) => (await run(ctx, name, params)) as TableResult
/** The one row `receipt.check` answers for `key` of `tidy`. */
const checked = async (key: string) => (await table((await boot()).ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key })).rows[0]!

describe('protocol.ls and protocol.show', () => {
  it('lists a protocol with what it holds and the newest receipt outcome', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'protocol.ls', { agency: 'master' })
    expect(t.columns).toEqual(['protocol', 'playbook', 'steps', 'workflows', 'receipts', 'latest', 'proposals', 'open'])
    expect(t.rows).toEqual([['tidy', true, 2, 1, 2, '2026-01-03: partial', 5, 1]])
  })

  it('takes the newest receipt to be the one written last, not the last by name', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'zz-playbook-copy.md'), PLAYBOOK, '2026-01-01T10:00:00Z')
    const { ctx } = await boot()
    expect((await table(ctx, 'protocol.ls', { agency: 'master' })).rows[0]![5]).toBe('2026-01-03: partial')
    write(join(dir, 'receipts', 'aa-latest.md'), 'stopped: out of polish\n', '2026-01-04T10:00:00Z')
    expect((await table(ctx, 'protocol.ls', { agency: 'master' })).rows[0]![5]).toBe('aa-latest: stopped')
  })

  it('shows one protocol with what a receipt hashes, hashed now, and its receipts by key', async () => {
    fixture()
    const { ctx } = await boot()
    const d = (await run(ctx, 'protocol.show', { agency: 'master', protocol: 'tidy' })) as protocols.ProtocolDetail
    expect(d.title).toBe('Tidy protocol, PLAYBOOK v1')
    expect(d.hashes).toEqual([
      { path: 'PLAYBOOK.md', sha256: sha256(PLAYBOOK) },
      { path: 'tidy.workflow.js', sha256: sha256(WORKFLOW) },
      { path: 'steps/polish', sha256: sha256(POLISH) },
      { path: 'steps/sweep', sha256: sha256(SWEEP) },
    ])
    expect(d.workflows).toEqual(['tidy.workflow.js'])
    expect(d.versions).toEqual(['v1-2026-01-01'])
    expect(d.receipts).toEqual(['2026-01-02', '2026-01-03'])
    expect(d.latest).toEqual({ key: '2026-01-03', outcome: 'partial' })
  })

  it('hashes a file larger than one read whole, in show and in a check', async () => {
    const dir = fixture()
    const big = 'swept again\n'.repeat(20_000) + 'end'
    write(join(dir, 'steps', 'big'), big)
    write(join(dir, 'receipts', 'big.md'), `done\n${sha256(PLAYBOOK)}  PLAYBOOK.md\n${sha256(big)}  steps/big\n`)
    const { ctx } = await boot()
    const d = (await run(ctx, 'protocol.show', { agency: 'master', protocol: 'tidy' })) as protocols.ProtocolDetail
    expect(d.hashes.find((h) => h.path === 'steps/big')).toEqual({ path: 'steps/big', sha256: sha256(big) })
    expect(await checked('big')).toEqual(['tidy', 'big', 'done', 'ok', ''])
  })

  it('stops hashing when the caller has gone', async () => {
    fixture()
    const { ctx } = await boot()
    const gone = { ...call(), signal: AbortSignal.abort() }
    await expect(ctx.commands.dispatch('protocol.show', { agency: 'master', protocol: 'tidy' }, gone)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(ctx.commands.dispatch('receipt.check', { agency: 'master' }, gone)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(ctx.commands.dispatch('receipt.check', { agency: 'master', protocol: 'tidy', key: '2026-01-02' }, gone)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('refuses an unknown agency, an unknown protocol and a name that is a path', async () => {
    fixture()
    const { ctx } = await boot()
    await expect(run(ctx, 'protocol.ls', { agency: 'nowhere' })).rejects.toMatchObject({ kind: 'not_found' })
    await expect(run(ctx, 'protocol.show', { agency: 'master', protocol: 'gone' })).rejects.toMatchObject({ kind: 'not_found' })
    await expect(run(ctx, 'protocol.show', { agency: 'master', protocol: '../protocols/tidy' })).rejects.toMatchObject({ kind: 'not_found' })
  })

  it('follows no symbolic link: not as a protocol, a folder of one, or a file', async () => {
    const dir = fixture()
    const root = join(home, '.agency', 'protocols')
    symlinkSync(dir, join(root, 'alias'))
    symlinkSync(join(dir, 'PLAYBOOK.md'), join(dir, 'steps', 'link-to-playbook'))
    write(join(home, 'elsewhere', 'receipts', 'x.md'), 'done\n')
    write(join(home, 'elsewhere', 'steps', 'y'), 'y\n')
    write(join(home, 'elsewhere', 'PLAYBOOK.md'), PLAYBOOK)
    mkdirSync(join(root, 'linked'))
    for (const name of ['receipts', 'steps', 'PLAYBOOK.md']) symlinkSync(join(home, 'elsewhere', name), join(root, 'linked', name))
    const { ctx } = await boot()
    const t = await table(ctx, 'protocol.ls', { agency: 'master' })
    expect(t.rows.map((r) => r.slice(0, 5))).toEqual([
      ['linked', false, 0, 0, 0],
      ['tidy', true, 2, 1, 2],
    ])
    expect(await checked('../../linked/receipts/x')).toEqual(['tidy', '../../linked/receipts/x', '', 'fail', 'no receipt "../../linked/receipts/x" for protocol "tidy"'])
  })
})

describe('receipt.check', () => {
  it('passes a receipt that satisfies its protocol', async () => {
    fixture()
    expect(await checked('2026-01-02')).toEqual(['tidy', '2026-01-02', 'done', 'ok', ''])
  })

  it('keeps a partial receipt partial, and passes its structure', async () => {
    fixture()
    expect(await checked('2026-01-03')).toEqual(['tidy', '2026-01-03', 'partial', 'ok', ''])
  })

  it('names the step a receipt uses but did not hash, at the end of a sentence too, and no longer name that starts with one', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'misses.md'), `done\n\nRan steps/sweeper, then steps/polish.\n\n${sha256(PLAYBOOK)}  PLAYBOOK.md\n`)
    expect(await checked('misses')).toEqual(['tidy', 'misses', 'done', 'fail', 'steps/polish: named in the receipt, no hash for it'])
  })

  it('names a missing PLAYBOOK hash, a changed file and a vanished file', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'broken.md'), `done\n${sha256('old')}  steps/sweep\n${sha256('x')}  steps/gone\n`)
    const row = await checked('broken')
    expect(row[3]).toBe('fail')
    expect(row[4]).toBe(
      'steps/sweep: differs from the hash in the receipt; steps/gone: hashed in the receipt, no such file now; PLAYBOOK.md has no hash in the receipt',
    )
  })

  it('leaves a hash of a file outside the protocol unchecked: not read, shown, and no failure', async () => {
    const dir = fixture()
    write(join(home, '.agency', 'scheduled', 'tidy.jsonc'), '{}\n')
    const outside = `${sha256('anything')}  ../../scheduled/tidy.jsonc\n${sha256('anything')}  ${home}/elsewhere/tool\n`
    write(join(dir, 'receipts', 'outside.md'), `done\n${sha256(PLAYBOOK)}  PLAYBOOK.md\n${outside}`)
    expect(await checked('outside')).toEqual([
      'tidy', 'outside', 'done', 'ok', `not checked, outside the protocol: ../../scheduled/tidy.jsonc, ${home}/elsewhere/tool`,
    ])
  })

  it('reads an absolute path inside the protocol, the binary-mode mark, and a note after the path', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'absolute.md'), `done\n${sha256(PLAYBOOK)}  ${dir}/PLAYBOOK.md\n${sha256(SWEEP)} *steps/sweep (the second step)\n`)
    expect(await checked('absolute')).toEqual(['tidy', 'absolute', 'done', 'ok', ''])
  })

  it('names a path hashed twice with different values, even when one of them matches', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'twice.md'), `done\n${sha256('before')}  PLAYBOOK.md\n${sha256(PLAYBOOK)}  ${dir}/PLAYBOOK.md\n`)
    expect(await checked('twice')).toEqual(['tidy', 'twice', 'done', 'fail', 'PLAYBOOK.md: hashed 2 times in the receipt, with different values'])
  })

  it('fails a changed PLAYBOOK and an invalid first line', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'odd.md'), `finished\n${sha256('older playbook')}  PLAYBOOK.md\n`)
    const row = await checked('odd')
    expect(row[2]).toBe('')
    expect(row[4]).toBe('first line is not "done", "partial" or "stopped: <why>"; PLAYBOOK.md: differs from the hash in the receipt')
  })

  it('shows a missing receipt as missing evidence, never as a pass', async () => {
    const dir = fixture()
    mkdirSync(join(dir, '..', 'bare'), { recursive: true })
    const { ctx } = await boot()
    expect((await table(ctx, 'receipt.check', { agency: 'master', protocol: 'bare' })).rows).toEqual([
      ['bare', '', '', 'fail', 'protocol "bare" has no receipt'],
    ])
    expect(await checked('nope')).toEqual(['tidy', 'nope', '', 'fail', 'no receipt "nope" for protocol "tidy"'])
  })

  it('checks every receipt of every protocol when none is named, and wants a protocol for a key', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master' })
    expect(t.rows.map((r) => [r[0], r[1], r[3]])).toEqual([['tidy', '2026-01-02', 'ok'], ['tidy', '2026-01-03', 'ok']])
    await expect(run(ctx, 'receipt.check', { agency: 'master', key: '2026-01-02' })).rejects.toMatchObject({ kind: 'invalid_params' })
  })

  it('writes nothing', async () => {
    const dir = fixture()
    const before = snapshot(dir)
    const { ctx } = await boot()
    await run(ctx, 'protocol.ls', { agency: 'master' })
    await run(ctx, 'protocol.show', { agency: 'master', protocol: 'tidy' })
    await run(ctx, 'protocol.proposals', { agency: 'master' })
    await run(ctx, 'receipt.check', { agency: 'master' })
    expect(snapshot(dir)).toEqual(before)
  })
})

/** Every file below `dir` with its modification time and bytes. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e)
      if (statSync(p).isDirectory()) walk(p)
      else out[p] = `${statSync(p).mtimeMs}:${readFileSync(p, 'utf8')}`
    }
  }
  walk(dir)
  return out
}

describe('protocol.proposals', () => {
  it('lists every entry with the state its Status line gives; the format block and a heading that is no entry are none', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'protocol.proposals', { agency: 'master' })
    expect(t.rows.map((r) => [r[0], r[1], r[2], r[3]])).toEqual([
      ['tidy', 'P1', 'Promote steps/sweep', 'applied'],
      ['tidy', 'P2', 'Polish after sweep', 'open'],
      ['tidy', 'P3', 'Drop the drawer', 'accepted'],
      ['tidy', 'P4', 'Shelve it', 'rejected'],
      ['tidy', 'P5', 'Sweep twice', 'applied'],
    ])
    expect(t.rows[0]![4]).toBe('2026-01-02; 2026-01-02.md')
    expect(t.rows[3]![4]).toBe('')
  })

  it('narrows to one protocol, and refuses one that is not there', async () => {
    fixture()
    const { ctx } = await boot()
    expect((await table(ctx, 'protocol.proposals', { agency: 'master', protocol: 'tidy' })).rows).toHaveLength(5)
    await expect(run(ctx, 'protocol.proposals', { agency: 'master', protocol: 'gone' })).rejects.toMatchObject({ kind: 'not_found' })
  })
})

describe('an agency with none of these folders', () => {
  it('answers empty, with no error', async () => {
    fixture()
    const { ctx } = await boot()
    expect((await table(ctx, 'protocol.ls', { agency: 'empty' })).rows).toEqual([])
    expect((await table(ctx, 'protocol.proposals', { agency: 'empty' })).rows).toEqual([])
    expect((await table(ctx, 'receipt.check', { agency: 'empty' })).rows).toEqual([])
  })
})

describe('a folder this program may not read', () => {
  it.skipIf(process.getuid?.() === 0)('answers unavailable, naming the agency', async () => {
    fixture()
    const { ctx } = await boot()
    const root = join(home, '.agency', 'protocols')
    chmodSync(root, 0o000)
    try {
      await expect(run(ctx, 'protocol.ls', { agency: 'master' })).rejects.toMatchObject({ kind: 'unavailable', message: expect.stringContaining('agency "master"') })
    } finally {
      chmodSync(root, 0o700)
    }
  })
})

describe('the plugin', () => {
  it('registers its four commands for the person only, and takes them away on dispose', async () => {
    fixture()
    const { ctx, fiber } = await boot()
    const names = ['protocol.ls', 'protocol.show', 'protocol.proposals', 'receipt.check']
    for (const n of names) expect(ctx.commands.has(n), n).toBe(true)
    await expect(ctx.commands.dispatch('protocol.ls', { agency: 'master' }, { ...call(), caller: { role: 'worker' } })).rejects.toMatchObject({ kind: 'forbidden' })
    await fiber.dispose()
    for (const n of names) expect(ctx.commands.has(n), n).toBe(false)
    expect(protocols.Config({})).toEqual({})
  })
})
