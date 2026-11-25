// Harness identity (identity.ts, ported from Ovis server/agent-identity.ts): the 7501 app first, then the foreground,
// then the launcher only while its pid is the one in front.
import { describe, expect, it } from 'vitest'
import { agentOf, baseName, processAgent, reportedAgent } from '../src/identity.ts'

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
    expect(baseName('/a/b/')).toBe('b')
  })

  it('prefers the report, then the foreground, then the launcher only while it is in front', () => {
    expect(agentOf({ reported: 'claude-code', foreground: ['codex'] })).toBe('claude')
    expect(agentOf({ foreground: ['codex'], launcher: { argv: ['claude'], pid: 7 } })).toBe('codex')
    expect(agentOf({ foreground: null, foregroundPid: 7, launcher: { argv: ['claude'], pid: 7 } })).toBe('claude')
    expect(agentOf({ foreground: null, foregroundPid: 8, launcher: { argv: ['claude'], pid: 7 } })).toBeNull()
    expect(agentOf({})).toBeNull()
  })
})
