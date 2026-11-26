// From this repository at 9344f50 (same repository, so no LINEAGE.md row): packages/cli/src/main.ts
// Changed: agency-core entry point: AGENCY_FLOOR_HOME defaults to <state>/agency-core, binName 'agency-core', plugin 'new' scaffolds via @agency/scaffold; no mcp bridge, no verb table, no help text.
import { homedir } from 'node:os'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPlugin, runServe, type Installation } from '@factory-floor/boot'
import { runCli, processIo } from './run.ts'
import { scaffoldPlugin, ScaffoldError } from '@agency/scaffold'

if (!process.env.AGENCY_FLOOR_HOME) {
  process.env.AGENCY_FLOOR_HOME = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'agency-core')
}

const ANCHOR = fileURLToPath(new URL('../package.json', import.meta.url))

function version(): string {
  const manifest = JSON.parse(readFileSync(ANCHOR, 'utf8')) as { version: string }
  return manifest.version
}

const installation: Installation = { anchor: ANCHOR, binName: 'agency-core' }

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
    throw new Error('plugin new needs a name: agency-core plugin new <name> [--kind service|function|bundle] [--dir <path>]')
  }
  return { name, kind, dir }
}

async function main(argv: readonly string[]): Promise<number | undefined> {
  const [verb, ...rest] = argv
  switch (verb) {
    case undefined:
      process.stdout.write(`agency-core ${version()}\n`)
      return 0
    case '--version':
    case '-V':
      process.stdout.write(`agency-core ${version()}\n`)
      return 0
    case 'serve':
      return runServe(rest, installation)
    case '--dump-config':
      return runServe([...rest, '--dump-config'], installation)
    case 'plugin':
      if (rest[0] === 'new') {
        try {
          const { name, kind, dir } = parsePluginNew(rest.slice(1))
          await scaffoldPlugin({ dir, name, kind })
          process.stdout.write(`created ${join(dir, name)}\n`)
          return 0
        } catch (error) {
          if (error instanceof ScaffoldError) {
            process.stderr.write(`agency-core: plugin: ${error.message}\n`)
            return 1
          }
          process.stderr.write(`agency-core: plugin: ${error instanceof Error ? error.message : String(error)}\n`)
          return 2
        }
      }
      return runPlugin(rest, { ...installation, nodeModules: join(dirname(ANCHOR), 'node_modules') })
    default:
      return runCli(argv, processIo(), { binName: 'agency-core', version: version() })
  }
}

const code = await main(process.argv.slice(2))
if (code !== undefined) process.exitCode = code
