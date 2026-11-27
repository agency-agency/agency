// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/agency/cli/src/main.ts
// Changed: `plugin new` lifted out of the agency-core entry point so the one agency entry (packages/cli) can call it.
import { join } from 'node:path'
import { scaffoldPlugin, ScaffoldError } from '@agency/scaffold'

/** Parse `plugin new <name> [--kind service|function|bundle] [--dir <path>]`. */
function parsePluginNew(args: readonly string[]): { name: string; kind: 'service' | 'function' | 'bundle'; dir: string } {
  let name: string | undefined
  let kind: 'service' | 'function' | 'bundle' = 'function'
  let dir = process.cwd()
  let i = 0
  const next = (): string => {
    const value = args[++i]
    if (value === undefined) throw new Error(`missing value for ${args[i - 1]}`)
    return value
  }
  while (i < args.length) {
    const arg = args[i]!
    if (arg === '--kind') {
      const value = next()
      if (value !== 'service' && value !== 'function' && value !== 'bundle') {
        throw new Error(`--kind must be service, function or bundle, got ${JSON.stringify(value)}`)
      }
      kind = value
    } else if (arg.startsWith('--kind=')) {
      const value = arg.slice('--kind='.length)
      if (value !== 'service' && value !== 'function' && value !== 'bundle') {
        throw new Error(`--kind must be service, function or bundle, got ${JSON.stringify(value)}`)
      }
      kind = value
    } else if (arg === '--dir') {
      dir = next()
    } else if (arg.startsWith('--dir=')) {
      dir = arg.slice('--dir='.length)
    } else if (name === undefined && !arg.startsWith('-')) {
      name = arg
    } else {
      throw new Error(`unexpected argument ${JSON.stringify(arg)}`)
    }
    i++
  }
  if (name === undefined) {
    throw new Error('plugin new needs a name: agency plugin new <name> [--kind service|function|bundle] [--dir <path>]')
  }
  return { name, kind, dir }
}


/** `agency plugin new <name> [--kind service|function|bundle] [--dir <path>]`: @returns the exit code. */
export async function runPluginNew(args: readonly string[]): Promise<number> {
  try {
    const { name, kind, dir } = parsePluginNew(args)
    await scaffoldPlugin({ dir, name, kind })
    process.stdout.write(`created ${join(dir, name)}\n`)
    return 0
  } catch (error) {
    if (error instanceof ScaffoldError) {
      process.stderr.write(`agency: plugin: ${error.message}\n`)
      return 1
    }
    process.stderr.write(`agency: plugin: ${error instanceof Error ? error.message : String(error)}\n`)
    return 2
  }
}
