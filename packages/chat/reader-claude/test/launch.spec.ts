// Launch decoration and the HarnessReader face of the package.
import { describe, expect, it } from 'vitest'
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { claudeReader, claudeStream, createClaudeReader } from '../src/index.ts'
import { decorateClaudeLaunch, namesSession } from '../src/launch.ts'

const fixed = () => '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

describe('decorateLaunch', () => {
  it('adds --session-id after argv0 and returns the transcript it will write', () => {
    const out = decorateClaudeLaunch({ argv: ['claude', '--model', 'opus'], env: { CLAUDE_CONFIG_DIR: '/home/t/.claude-work' }, cwd: '/w/x' }, { uuid: fixed })
    expect(out.plan.argv).toEqual(['claude', '--session-id', fixed(), '--model', 'opus'])
    expect(out.ref).toEqual({ harness: 'claude', path: `/home/t/.claude-work/projects/-w-x/${fixed()}.jsonl`, sessionId: fixed(), configDir: '/home/t/.claude-work', cwd: '/w/x' })
  })

  it('uses ~/.claude when the launch exports no config dir, and accepts an absolute claude path', () => {
    const out = decorateClaudeLaunch({ argv: ['/nix/store/abc-claude/bin/claude'], env: {}, cwd: '/w' }, { uuid: fixed, home: '/home/t' })
    expect(out.plan.argv).toEqual(['/nix/store/abc-claude/bin/claude', '--session-id', fixed()])
    expect(out.ref?.configDir).toBe('/home/t/.claude')
  })

  it('leaves a launch that names, resumes or continues a session unchanged', () => {
    for (const argv of [['claude', '--session-id', 'x'], ['claude', '--session-id=x'], ['claude', '--resume'], ['claude', '-r', 'id'], ['claude', '--continue'], ['claude', '-c']]) {
      const plan = { argv, env: {}, cwd: '/w' }
      const out = decorateClaudeLaunch(plan, { uuid: fixed })
      expect(out.plan).toBe(plan)
      expect(out.ref).toBeUndefined()
    }
    expect(namesSession(['claude', '--', '-c'])).toBe(false)
  })

  it('leaves another program alone, and never throws', () => {
    const plan = { argv: ['codex'], env: {}, cwd: '/w' }
    expect(decorateClaudeLaunch(plan).plan).toBe(plan)
    const boom = decorateClaudeLaunch({ argv: ['claude'], env: {}, cwd: '/w' }, { uuid: () => { throw new Error('no entropy') } })
    expect(boom.plan.argv).toEqual(['claude'])
  })
})

describe('claudeReader', () => {
  it('is a HarnessReader for claude with source claude-jsonl that echoes no client id', () => {
    const r: HarnessReader = claudeReader
    expect([r.harness, r.source, r.echoesClientId]).toEqual(['claude', 'claude-jsonl', false])
  })

  it('detects Claude by its OSC 7501 app word or by argv0', () => {
    expect(claudeReader.detect({ worker: 'w', id: 't1', app: 'claude-code' })).toBe(true)
    expect(claudeReader.detect({ worker: 'w', id: 't1', argv: ['/usr/bin/claude', '-c'] })).toBe(true)
    expect(claudeReader.detect({ worker: 'w', id: 't1', argv: ['fish'] })).toBe(false)
    expect(claudeReader.detect({ worker: 'w', id: 't1', app: 'codex' })).toBe(false)
  })

  it('makes a decoder on the session stream (a subagent file on its own stream) and resumes one', () => {
    const r = createClaudeReader({ uuid: fixed })
    const d = r.createDecoder(undefined, { harness: 'claude', path: '/c/projects/-w/s.jsonl', sessionId: 'S' })
    expect(d.checkpoint().stream).toBe(claudeStream('S'))
    const sub = r.createDecoder(undefined, { harness: 'claude', path: '/c/projects/-w/S/subagents/workflows/wf_1/agent-a9.jsonl', sessionId: 'S' })
    expect(sub.checkpoint().stream).toBe('claude:S/agent-a9')
    d.feed(Buffer.from('{"type":"user","uuid":"u","origin":{"kind":"human"},"message":{"role":"user","content":"hi"}}\n'))
    expect(r.createDecoder(d.checkpoint()).checkpoint()).toEqual(d.checkpoint())
  })

  it('decorates through the reader interface with the injected uuid', () => {
    const out = createClaudeReader({ uuid: fixed, home: '/h' }).decorateLaunch?.({ argv: ['claude'], env: {}, cwd: '/w' }, { worker: 'w1' })
    expect(out?.plan.argv).toEqual(['claude', '--session-id', fixed()])
    expect(out?.ref?.path).toBe(`/h/.claude/projects/-w/${fixed()}.jsonl`)
  })
})
