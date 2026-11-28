// What a standing worker that takes Tickets is told about ending one. A real Claude Code standing worker, told only of
// `agency report`, ran it, found no such command in its terminal, and reached the report through its MCP tool after a
// detour (measured, R2): the note names the tool first, as the worker brief does.
import { describe, expect, it } from 'vitest'
import { TAKES_NOTE } from '../src/standing-plugin.ts'

describe('the note of a standing worker that takes Tickets', () => {
  it('names the report tool, and the CLI as the alternative', () => {
    expect(TAKES_NOTE).toContain('orchestrator_report')
    expect(TAKES_NOTE).toContain('`agency report <state> <summary>`')
  })
})
