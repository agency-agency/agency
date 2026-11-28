import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Agencies from '@agency/agencies/service'
import Commands, { CommandError, type CommandCall, type TableResult } from '@agency/commands'
import * as protocols from '../src/index.ts'
import { sha256 } from '../src/read.ts'

// Invented fixtures: a made-up "tidy" protocol in a made-up agency. Nothing here is copied from a real agency.

let home: string
afterEach(() => {
  if (home) rmSync(home, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

const PLAYBOOK = '# Tidy protocol, PLAYBOOK v1\n\nSweep the desk.\n'
const SWEEP = '#!/bin/sh\necho swept\n'

/** The master agency with a protocol `tidy`; a second agency `empty` with no protocols folder at all. */
function fixture(): string {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'protocols-spec-')))
  mkdirSync(join(home, '.agency'), { recursive: true })
  mkdirSync(join(home, 'empty', '.agency'), { recursive: true })
  const dir = join(home, '.agency', 'protocols', 'tidy')
  write(join(dir, 'PLAYBOOK.md'), PLAYBOOK)
  write(join(dir, 'steps', 'sweep'), SWEEP)
  write(join(dir, 'steps', 'polish'), '#!/bin/sh\necho polished\n')
  write(join(dir, 'tidy.workflow.js'), '// workflow\n')
  write(join(dir, 'versions', 'v1-2026-01-01', 'MANIFEST.md'), 'x\n')
  const hashes = `\`\`\`\n${sha256(PLAYBOOK)}  PLAYBOOK.md\n${sha256(SWEEP)}  steps/sweep\n\`\`\`\n`
  write(join(dir, 'receipts', '2026-01-02.md'), `done\n\nSwept the desk with steps/sweep.\n\n${hashes}`)
  write(join(dir, 'receipts', '2026-01-03.md'), `partial: the drawer stuck\n\n${hashes}`)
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
      '- Status: accepted 2026-01-04 by Tom; applied 2026-01-05',
      '',
      '## P2. Polish after sweep',
      '- Date, run: 2026-01-03; 2026-01-03.md',
      '- Status: open',
      '',
      '## P3. Drop the drawer',
      '- Date, run: 2026-01-03; 2026-01-03.md',
      '- Status: accepted 2026-01-04 by Tom',
      '',
      '## P4. Shelve it',
      '- Status: rejected 2026-01-04 (no)',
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

describe('protocol.ls and protocol.show', () => {
  it('lists a protocol with what it holds and the newest receipt outcome', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'protocol.ls', { agency: 'master' })
    expect(t.columns).toContain('protocol')
    expect(t.rows).toEqual([['tidy', true, 2, 1, 2, '2026-01-03: partial', 4, 1]])
  })

  it('shows one protocol with its steps hashed and its receipts by key', async () => {
    fixture()
    const { ctx } = await boot()
    const d = (await run(ctx, 'protocol.show', { agency: 'master', protocol: 'tidy' })) as protocols.ProtocolDetail
    expect(d.title).toBe('Tidy protocol, PLAYBOOK v1')
    expect(d.playbookSha256).toBe(sha256(PLAYBOOK))
    expect(d.stepHashes).toEqual([
      { path: 'steps/polish', sha256: sha256('#!/bin/sh\necho polished\n') },
      { path: 'steps/sweep', sha256: sha256(SWEEP) },
    ])
    expect(d.workflows).toEqual(['tidy.workflow.js'])
    expect(d.versions).toEqual(['v1-2026-01-01'])
    expect(d.receiptKeys).toEqual(['2026-01-02', '2026-01-03'])
  })

  it('refuses an unknown agency, an unknown protocol and a name that is a path', async () => {
    fixture()
    const { ctx } = await boot()
    await expect(run(ctx, 'protocol.ls', { agency: 'nowhere' })).rejects.toMatchObject({ kind: 'not_found' })
    await expect(run(ctx, 'protocol.show', { agency: 'master', protocol: 'gone' })).rejects.toMatchObject({ kind: 'not_found' })
    await expect(run(ctx, 'protocol.show', { agency: 'master', protocol: '../tidy' })).rejects.toBeInstanceOf(CommandError)
  })

  it('does not follow a symbolic link as a protocol or as a file', async () => {
    const dir = fixture()
    symlinkSync(dir, join(home, '.agency', 'protocols', 'alias'))
    symlinkSync(join(dir, 'PLAYBOOK.md'), join(home, '.agency', 'protocols', 'tidy', 'steps', 'link-to-playbook'))
    const { ctx } = await boot()
    const t = await table(ctx, 'protocol.ls', { agency: 'master' })
    expect(t.rows.map((r) => r[0])).toEqual(['tidy'])
    expect(t.rows[0]![2]).toBe(2)
  })
})

describe('receipt.check', () => {
  it('passes a receipt that satisfies its protocol', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key: '2026-01-02' })
    expect(t.rows).toEqual([['tidy', '2026-01-02', 'done', 'ok', '']])
  })

  it('keeps a partial receipt partial, and passes its structure', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key: '2026-01-03' })
    expect(t.rows).toEqual([['tidy', '2026-01-03', 'partial', 'ok', '']])
  })

  it('names the step a receipt uses but did not hash', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'misses.md'), `done\n\nRan steps/polish and steps/sweep.\n\n${sha256(PLAYBOOK)}  PLAYBOOK.md\n${sha256(SWEEP)}  steps/sweep\n`)
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key: 'misses' })
    expect(t.rows).toEqual([['tidy', 'misses', 'done', 'fail', 'steps/polish: named in the receipt, no hash for it']])
  })

  it('names a missing PLAYBOOK hash, a changed file, a vanished file and a path outside the protocol', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'broken.md'), `done\n${sha256('old')}  steps/sweep\n${sha256('x')}  steps/gone\n${sha256('x')}  ../secret\n`)
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key: 'broken' })
    const text = t.rows[0]![4] as string
    expect(t.rows[0]![3]).toBe('fail')
    expect(text).toContain('steps/sweep: differs from the hash in the receipt')
    expect(text).toContain('steps/gone: hashed in the receipt, no such file now')
    expect(text).toContain('../secret: not a path inside the protocol')
    expect(text).toContain('PLAYBOOK.md has no hash in the receipt')
  })

  it('reads a hash written with the absolute path of a file inside the protocol, and ignores a note after the path', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'absolute.md'), `done\n${sha256(PLAYBOOK)}  ${dir}/PLAYBOOK.md\n${sha256(SWEEP)}  steps/sweep (the second step)\n`)
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key: 'absolute' })
    expect(t.rows).toEqual([['tidy', 'absolute', 'done', 'ok', '']])
  })

  it('fails a changed PLAYBOOK and an invalid first line', async () => {
    const dir = fixture()
    write(join(dir, 'receipts', 'odd.md'), `finished\n${sha256('older playbook')}  PLAYBOOK.md\n`)
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key: 'odd' })
    expect(t.rows[0]![2]).toBe('')
    expect(t.rows[0]![4]).toContain('first line is not')
    expect(t.rows[0]![4]).toContain('PLAYBOOK.md: differs')
  })

  it('shows a missing receipt as missing evidence, never as a pass', async () => {
    const dir = fixture()
    mkdirSync(join(dir, '..', 'bare'), { recursive: true })
    const { ctx } = await boot()
    expect((await table(ctx, 'receipt.check', { agency: 'master', protocol: 'bare' })).rows).toEqual([
      ['bare', '', '', 'fail', 'protocol "bare" has no receipt'],
    ])
    expect((await table(ctx, 'receipt.check', { agency: 'master', protocol: 'tidy', key: 'nope' })).rows[0]).toEqual([
      'tidy', 'nope', '', 'fail', 'no receipt "nope" for protocol "tidy"',
    ])
  })

  it('checks every receipt of every protocol when none is named', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'receipt.check', { agency: 'master' })
    expect(t.rows.map((r) => [r[0], r[1], r[3]])).toEqual([['tidy', '2026-01-02', 'ok'], ['tidy', '2026-01-03', 'ok']])
  })

  it('writes nothing', async () => {
    const dir = fixture()
    const before = JSON.stringify(await snapshot(dir))
    const { ctx } = await boot()
    await run(ctx, 'receipt.check', { agency: 'master' })
    await run(ctx, 'proposal.ls', { agency: 'master' })
    await run(ctx, 'protocol.show', { agency: 'master', protocol: 'tidy' })
    expect(JSON.stringify(await snapshot(dir))).toBe(before)
  })
})

async function snapshot(dir: string): Promise<Record<string, string>> {
  const { readdirSync, readFileSync, statSync } = await import('node:fs')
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

describe('proposal.ls', () => {
  it('lists every proposal with its state; the entry-format block is not an entry; applied is only what the Status says', async () => {
    fixture()
    const { ctx } = await boot()
    const t = await table(ctx, 'proposal.ls', { agency: 'master' })
    expect(t.rows.map((r) => [r[0], r[1], r[2], r[3]])).toEqual([
      ['tidy', 'P1', 'Promote steps/sweep', 'applied'],
      ['tidy', 'P2', 'Polish after sweep', 'open'],
      ['tidy', 'P3', 'Drop the drawer', 'accepted'],
      ['tidy', 'P4', 'Shelve it', 'rejected'],
    ])
    expect(t.rows[0]![4]).toBe('2026-01-02; 2026-01-02.md')
  })

  it('narrows to one protocol, and refuses one that is not there', async () => {
    fixture()
    const { ctx } = await boot()
    expect((await table(ctx, 'proposal.ls', { agency: 'master', protocol: 'tidy' })).rows).toHaveLength(4)
    await expect(run(ctx, 'proposal.ls', { agency: 'master', protocol: 'gone' })).rejects.toMatchObject({ kind: 'not_found' })
  })
})

describe('an agency with none of these folders', () => {
  it('answers empty, with no error', async () => {
    fixture()
    const { ctx } = await boot()
    expect((await table(ctx, 'protocol.ls', { agency: 'empty' })).rows).toEqual([])
    expect((await table(ctx, 'proposal.ls', { agency: 'empty' })).rows).toEqual([])
    expect((await table(ctx, 'receipt.check', { agency: 'empty' })).rows).toEqual([])
  })
})

describe('the plugin', () => {
  it('registers its four commands for the person only, and takes them away on dispose', async () => {
    fixture()
    const { ctx, fiber } = await boot()
    for (const n of ['protocol.ls', 'protocol.show', 'receipt.check', 'proposal.ls']) expect(ctx.commands.has(n), n).toBe(true)
    await expect(ctx.commands.dispatch('protocol.ls', { agency: 'master' }, { ...call(), caller: { role: 'worker' } })).rejects.toMatchObject({ kind: 'forbidden' })
    await fiber.dispose()
    expect(ctx.commands.has('protocol.ls')).toBe(false)
    expect(protocols.Config({})).toEqual({})
  })
})
