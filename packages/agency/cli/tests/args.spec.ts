// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/test/cli.spec.ts (findCommand 47-76 and argvToParams 77-148, as written).
// Changed: the descriptor helper has no roles or stream; new: `--no-<name>` gives false, and a boolean flag is true when given.
import { describe, expect, it } from 'vitest'
import type { CommandDescriptor, ParamSpec } from '@agency-agency/commands'
import { findCommand, argvToParams, UsageError } from '../src/args.ts'

function cmd(name: string, params: Record<string, ParamSpec> = {}): CommandDescriptor {
  return { name, summary: `summary of ${name}`, params }
}

describe('findCommand', () => {
  const commands = [cmd('agencies.ls'), cmd('agencies.ls.close'), cmd('cats.show')]

  it('matches a dotted name and reports the words it used', () => {
    const found = findCommand(commands, ['agencies', 'ls', 'x'])
    expect(found).toMatchObject({ used: 2 })
    expect(found?.descriptor.name).toBe('agencies.ls')
  })

  it('lets the longest dotted match win', () => {
    const found = findCommand(commands, ['agencies', 'ls', 'close'])
    expect(found?.used).toBe(3)
    expect(found?.descriptor.name).toBe('agencies.ls.close')
  })

  it('matches a single-word command', () => {
    const found = findCommand([cmd('ls')], ['ls', '-l'])
    expect(found).toMatchObject({ used: 1 })
  })

  it('returns undefined when the words are a partial name', () => {
    expect(findCommand(commands, ['agencies'])).toBeUndefined()
  })

  it('returns undefined when nothing matches', () => {
    expect(findCommand(commands, ['no.such'])).toBeUndefined()
    expect(findCommand(commands, [])).toBeUndefined()
  })
})

describe('argvToParams', () => {
  const base = cmd('t.v')

  it('reads a string flag', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n' } }), ['--name', 'Mia'])).toEqual({ name: 'Mia' })
  })

  it('reads a short flag', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', short: 'n' } }), ['-n', 'Mia'])).toEqual({ name: 'Mia' })
  })

  it('reads a boolean flag', () => {
    expect(argvToParams(cmd('t.v', { dry: { type: 'boolean', description: 'd' } }), ['--dry'])).toEqual({ dry: true })
  })

  it('parses a number flag', () => {
    expect(argvToParams(cmd('t.v', { count: { type: 'number', description: 'c' } }), ['--count', '3'])).toEqual({ count: 3 })
  })

  it('throws UsageError for an empty number', () => {
    expect(() => argvToParams(cmd('t.v', { count: { type: 'number', description: 'c' } }), ['--count', ''])).toThrow(UsageError)
  })

  it('throws UsageError for a non-number', () => {
    expect(() => argvToParams(cmd('t.v', { count: { type: 'number', description: 'c' } }), ['--count', 'not'])).toThrow(UsageError)
  })

  it('parses a json flag', () => {
    expect(argvToParams(cmd('t.v', { meta: { type: 'json', description: 'm' } }), ['--meta', '{"a":1}'])).toEqual({ meta: { a: 1 } })
  })

  it('throws UsageError for invalid json', () => {
    expect(() => argvToParams(cmd('t.v', { meta: { type: 'json', description: 'm' } }), ['--meta', '{bad'])).toThrow(UsageError)
  })

  it('accumulates a many flag', () => {
    expect(argvToParams(cmd('t.v', { tag: { type: 'string', description: 't', many: true } }), ['--tag', 'a', '--tag', 'b'])).toEqual({ tag: ['a', 'b'] })
  })

  it('parses each element of a many number flag', () => {
    expect(argvToParams(cmd('t.v', { score: { type: 'number', description: 's', many: true } }), ['--score', '2', '--score', '3'])).toEqual({ score: [2, 3] })
  })

  it('fills a single positional', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', positional: true } }), ['Mia'])).toEqual({ name: 'Mia' })
  })

  it('fills two positionals in declaration order', () => {
    expect(argvToParams(cmd('t.v', { first: { type: 'string', description: 'f', positional: true }, second: { type: 'string', description: 's', positional: true } }), ['a', 'b'])).toEqual({ first: 'a', second: 'b' })
  })

  it('lets a many positional swallow the rest', () => {
    expect(argvToParams(cmd('t.v', { rest: { type: 'string', description: 'r', positional: true, many: true } }), ['a', 'b', 'c'])).toEqual({ rest: ['a', 'b', 'c'] })
  })

  it('throws UsageError for excess positionals', () => {
    expect(() => argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', positional: true } }), ['a', 'b'])).toThrow(UsageError)
  })

  it('throws UsageError for a missing required param', () => {
    expect(() => argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', required: true } }), [])).toThrow(UsageError)
  })

  it('accepts a present required param', () => {
    expect(argvToParams(cmd('t.v', { name: { type: 'string', description: 'n', required: true } }), ['--name', 'Mia'])).toEqual({ name: 'Mia' })
  })

  it('throws UsageError for an unknown flag', () => {
    expect(() => argvToParams(base, ['--bogus'])).toThrow(UsageError)
  })
})


describe('argvToParams, a boolean flag', () => {
  const enabled = cmd('t.v', { enabled: { type: 'boolean', description: 'e' } })

  it('is false when given as --no-<name>', () => {
    expect(argvToParams(enabled, ['--no-enabled'])).toEqual({ enabled: false })
  })

  it('is true when given, and absent when not', () => {
    expect(argvToParams(enabled, ['--enabled'])).toEqual({ enabled: true })
    expect(argvToParams(enabled, [])).toEqual({})
  })

  it('does not take a value: a word after it is a positional', () => {
    expect(() => argvToParams(enabled, ['--enabled', 'false'])).toThrow(UsageError)
  })
})
