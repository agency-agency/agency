// agency: the factory-floor CLI entry, run by bin/agency.
// F4 dispatches --version, serve and --dump-config (the launcher lives in @factory-floor/boot); F13 adds mcp, the MCP
// bridge a harness starts; F32 adds plugin, which edits a profile's bundle list locally; every other verb is a call on the floor's control socket (cli.ts, verbs.ts; F15).
// With no arguments it prints the ten-line "start here" that points at docs/getting-started.md (G4).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPlugin, runServe, type Installation } from '@factory-floor/boot'
import { processIo, runVerbs } from './cli.ts'
import { startHere, usage } from './help.ts'
import { VERBS } from './verbs.ts'

const ANCHOR = fileURLToPath(new URL('../package.json', import.meta.url))
const GUIDE = fileURLToPath(new URL('../../../docs/getting-started.md', import.meta.url))

function version(): string {
  const manifest = JSON.parse(readFileSync(ANCHOR, 'utf8')) as { version: string }
  return manifest.version
}

/** @returns the exit code of a finished command, or `undefined` while `serve` runs. */
async function main(argv: readonly string[]): Promise<number | undefined> {
  const [verb, ...rest] = argv
  const installation: Installation = { anchor: ANCHOR, binName: 'agency' }
  switch (verb) {
    case undefined:
      process.stdout.write(`${startHere(GUIDE)}\n`)
      return 0
    case '--version':
    case '-V':
      process.stdout.write(`agency ${version()}\n`)
      return 0
    case '--help':
    case '-h':
    case 'help':
      process.stdout.write(`${usage(VERBS).all()}\n`)
      return 0
    case 'serve':
      return runServe(rest, installation)
    case '--dump-config':
      return runServe([...rest, '--dump-config'], installation)
    case 'plugin':
      return runPlugin(rest, { ...installation, nodeModules: join(dirname(ANCHOR), 'node_modules') })
    case 'mcp':
      return (await import('@factory-floor/mcp')).runBridge(rest, { version: version() })
    default:
      return runVerbs(argv, processIo(), VERBS, usage(VERBS))
  }
}

const code = await main(process.argv.slice(2))
if (code !== undefined) process.exitCode = code
