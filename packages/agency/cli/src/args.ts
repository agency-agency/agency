// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/src/args.ts (UsageError, findCommand over dotted command names with the longest match winning, argvToParams building a parseArgs config from the descriptor's params: flags, positionals, number, json, many, required).
// Changed: the types come from @agency-agency/commands; `allowNegative` is on, so a boolean flag can be given as `--no-<name>` and `--enabled` / `--no-enabled` say on and off (the command map left this unchecked); `coerce` reads the false that `--no-<name>` gives as false; the exit-code remark is dropped: every error exits 1.
import { parseArgs, type ParseArgsOptionDescriptor, type ParseArgsConfig, type ParseArgsOptionsConfig } from 'node:util'
import type { CommandDescriptor, ParamSpec } from '@agency-agency/commands'

/** A command line the CLI cannot run as given. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

/** The longest dotted command name that is a prefix of `words`; `used` counts the words it ate. */
export function findCommand(descriptors: readonly CommandDescriptor[], words: readonly string[]): { descriptor: CommandDescriptor; used: number } | undefined {
  let best: { descriptor: CommandDescriptor; used: number } | undefined
  for (const descriptor of descriptors) {
    const parts = descriptor.name.split('.')
    if (parts.length === 0 || parts.length > words.length) continue
    let matched = true
    for (let i = 0; i < parts.length; i++) {
      if (words[i] !== parts[i]) { matched = false; break }
    }
    if (matched && (best === undefined || parts.length > best.used)) {
      best = { descriptor, used: parts.length }
    }
  }
  return best
}

function optionOf(spec: ParamSpec): ParseArgsOptionDescriptor {
  return {
    type: spec.type === 'boolean' ? 'boolean' : 'string',
    ...(spec.many ? { multiple: true } : {}),
    ...(spec.short === undefined ? {} : { short: spec.short }),
  }
}

function parseScalar(spec: ParamSpec, raw: string): unknown {
  if (spec.type === 'string') return raw
  if (spec.type === 'boolean') return true
  if (spec.type === 'number') {
    const n = Number(raw)
    if (raw === '' || !Number.isFinite(n)) throw new UsageError(`expected a number, got ${JSON.stringify(raw)}`)
    return n
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw new UsageError(`invalid JSON: ${JSON.stringify(raw)}`)
  }
}

function coerce(spec: ParamSpec, raw: unknown): unknown {
  // `--no-<name>` gives false, which a string conversion would turn back into a present flag.
  if (spec.type === 'boolean' && !Array.isArray(raw)) return raw !== false
  if (Array.isArray(raw)) return raw.map(value => parseScalar(spec, String(value)))
  return parseScalar(spec, String(raw))
}

/** Turn `argv` into params for `descriptor`: flags by name, positionals in declaration order. */
export function argvToParams(descriptor: CommandDescriptor, argv: readonly string[]): Record<string, unknown> {
  const params = descriptor.params
  const options: ParseArgsOptionsConfig = {}
  for (const [name, spec] of Object.entries(params)) {
    options[name] = optionOf(spec)
  }
  let parsed: { values: Record<string, unknown>; positionals: string[] }
  try {
    parsed = parseArgs({ args: [...argv], options, strict: true, allowPositionals: true, allowNegative: true } as ParseArgsConfig)
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
  const result: Record<string, unknown> = {}
  for (const [name, spec] of Object.entries(params)) {
    if (spec.positional) continue
    const raw = parsed.values[name]
    if (raw === undefined) continue
    result[name] = coerce(spec, raw)
  }
  const positionals = parsed.positionals
  const positionalParams = Object.entries(params).filter(([, spec]) => spec.positional)
  let at = 0
  for (const [name, spec] of positionalParams) {
    if (spec.many) {
      result[name] = positionals.slice(at).map(value => coerce(spec, value))
      at = positionals.length
    } else if (at < positionals.length) {
      result[name] = coerce(spec, positionals[at]!)
      at++
    }
  }
  if (at < positionals.length) {
    throw new UsageError(`unexpected positional arguments: ${positionals.slice(at).join(' ')}`)
  }
  for (const [name, spec] of Object.entries(params)) {
    if (spec.required === true && result[name] === undefined) {
      throw new UsageError(`missing required parameter ${JSON.stringify(name)}`)
    }
  }
  return result
}
