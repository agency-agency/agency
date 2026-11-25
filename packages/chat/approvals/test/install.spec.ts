// No global hook install (plan P3 rule 7, Tom: "no hook installer"): a whole launch, hold and answer writes nothing
// outside the hub's own folder, with HOME pointed at an empty folder that must stay empty.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ChatApprovals } from '../src/approvals.ts'
import { ask, relayEnv, tempRoot, type CommandHook } from './helpers.ts'

/** Every file and folder under `root`, relative to it. */
function walk(root: string): string[] {
  const out: string[] = []
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      out.push(relative(root, path))
      if (entry.isDirectory()) visit(path)
    }
  }
  visit(root)
  return out.sort()
}

describe('no global hook install', () => {
  let savedHome: string | undefined
  let home: string
  beforeEach(() => {
    savedHome = process.env['HOME']
    home = tempRoot('ffh-')
    process.env['HOME'] = home
  })
  afterEach(() => {
    if (savedHome === undefined) delete process.env['HOME']
    else process.env['HOME'] = savedHome
  })

  it('writes nothing outside the hub folder through a launch, a held request and its answer', async () => {
    expect(homedir()).toBe(home)
    const state = tempRoot('ffs-')
    const dir = join(state, 'approvals')
    let changed = 0
    const approvals = new ChatApprovals({ dir, runtimeDir: null, log: () => undefined, onChange: () => { changed++ } })
    try {
      const plan = await approvals.decorateLaunch(
        { argv: ['claude', '--session-id', '00000000-0000-4000-8000-000000000009'], env: { HOME: home }, cwd: home },
        { worker: 'w1', version: '2.1.331' },
      )
      expect(plan.argv.slice(0, 2)).toEqual(['claude', '--settings'])
      expect(plan.argv.slice(3)).toEqual(['--session-id', '00000000-0000-4000-8000-000000000009'])
      const settingsPath = plan.argv[2]!
      expect(settingsPath.startsWith(`${dir}/`)).toBe(true)
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as { hooks: { PermissionRequest: { hooks: CommandHook[] }[] } }
      const hook = settings.hooks.PermissionRequest.at(-1)!.hooks[0]!
      let resolveHeld!: () => void
      const holding = new Promise<void>((resolve) => { resolveHeld = resolve })
      const timer = setInterval(() => { if (approvals.cards('w1').length > 0) resolveHeld() }, 10)
      const asked = ask(hook, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', cwd: home, tool_input: { command: 'echo hi' } },
        { cwd: home, env: relayEnv({ HOME: home }) })
      await holding
      clearInterval(timer)
      const [card] = approvals.cards('w1')
      expect(approvals.answer('w1', card!.id, 'allow')).toBe(true)
      expect(await asked.answer()).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'allow' } } })
      expect(changed).toBe(2)
      // HOME is as it was: no .claude, no settings, nothing at all
      expect(walk(home)).toEqual([])
      // the state folder holds the hub folder alone, and that only the hub's own files
      expect(readdirSync(state)).toEqual(['approvals'])
      const own = walk(dir)
      expect(own.every((name) => /^(?:[0-9a-f]{64}\.(?:json|key)|hub\.sock)$/.test(name)), own.join(' ')).toBe(true)
      for (const name of own.filter((name) => name !== 'hub.sock')) expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600)
    } finally {
      approvals.stop()
    }
    expect(walk(home)).toEqual([])
  })

  it('names no user settings file anywhere in the package\'s source', () => {
    const src = new URL('../src/', import.meta.url)
    const bin = new URL('../bin/', import.meta.url)
    const pattern = /\.claude(-work)?\/settings\.json/
    for (const folder of [src, bin]) {
      for (const name of readdirSync(folder)) {
        expect(pattern.test(readFileSync(new URL(name, folder), 'utf8')), name).toBe(false)
      }
    }
  })
})
