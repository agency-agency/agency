// Harness identity is hc-client's (agent-identity.ts, ported from Ovis server/agent-identity.ts; orchestrator resolution
// 14): the 7501 app first, then the foreground, then the launcher only while its pid is the one in front. These cases
// check that it names chat's harness ids, and that a card's harness follows the same order.
import { describe, expect, it } from 'vitest'
import { AGENT_BINARIES, paneAgent, processAgent, reportedAgent } from '../src/index.ts'
import { harnessOf, stateOf } from '../src/worker.ts'
import { term } from './helpers.ts'

describe('identity', () => {
  it('maps the reported 7501 app to a harness id', () => {
    expect([reportedAgent('claude-code'), reportedAgent('antigravity'), reportedAgent('codex'), reportedAgent(''), reportedAgent(null)]).toEqual(['claude', 'agy', 'codex', null, null])
  })

  it('names a harness from a binary or the script an interpreter runs, never a look-alike file', () => {
    expect(processAgent(['/home/u/.local/bin/claude', '--session-id', 'x'])).toBe('claude')
    expect(processAgent(['node', '/nix/store/abc/bin/codex'])).toBe('codex')
    expect(processAgent(['node', '--enable-source-maps', '/x/dsh-tui'])).toBe('dsh')
    expect(processAgent(['node', '/x/pi.js'])).toBeNull()
    expect(processAgent(['node', '-e', 'claude'])).toBeNull()
    expect(processAgent(['sh', '-c', 'claude'])).toBeNull()
    expect(processAgent([])).toBeNull()
    expect(Object.keys(AGENT_BINARIES)).toEqual(expect.arrayContaining(['claude', 'codex', 'dsh', 'pi', 'agy', 'grok', 'opencode']))
  })

  it('prefers the report, then the foreground, then the launcher only while it is in front', () => {
    expect(paneAgent({ reported: 'claude-code', foreground: ['codex'] })).toBe('claude')
    expect(paneAgent({ foreground: ['codex'], launcher: { argv: ['claude'], pid: 7 } })).toBe('codex')
    expect(paneAgent({ foreground: null, foregroundPid: 7, launcher: { argv: ['claude'], pid: 7 } })).toBe('claude')
    expect(paneAgent({ foreground: null, foregroundPid: 8, launcher: { argv: ['claude'], pid: 7 } })).toBeNull()
    expect(paneAgent({})).toBeNull()
  })

  it('a card names the harness by the same order, the sticky app first', () => {
    const codex = stateOf(term('t1', { argv: ['claude'], pid: 7, foreground: { pid: 9, name: 'codex', argv: ['codex'], cwd: '/w' }, status: null }))!
    expect(harnessOf(codex)).toBe('codex')
    expect(harnessOf({ ...codex, app: 'claude-code' })).toBe('claude')
    expect(harnessOf({ ...codex, foreground: null, pid: 7 })).toBeNull()
  })
})
