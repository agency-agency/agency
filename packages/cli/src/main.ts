// agency: the factory-floor CLI entry, run by bin/agency.
// F4 dispatches --version, serve and --dump-config (the launcher lives in @factory-floor/boot); F13 adds mcp, the MCP
// bridge a harness starts; F15 adds the verbs.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runServe, SERVE_USAGE, type Installation } from '@factory-floor/boot'

const USAGE = `usage: agency --version
       ${SERVE_USAGE.replace(/^usage: /, '')}
       agency --dump-config --profile <name|dir> [--patch <file>]...
       agency mcp [--profile <name>] [--socket <path>]`

const ANCHOR = fileURLToPath(new URL('../package.json', import.meta.url))

function version(): string {
  const manifest = JSON.parse(readFileSync(ANCHOR, 'utf8')) as { version: string }
  return manifest.version
}

/** @returns the exit code of a finished command, or `undefined` while `serve` runs. */
async function main(argv: readonly string[]): Promise<number | undefined> {
  const [verb, ...rest] = argv
  const installation: Installation = { anchor: ANCHOR, binName: 'agency' }
  switch (verb) {
    case '--version':
    case '-V':
      process.stdout.write(`agency ${version()}\n`)
      return 0
    case '--help':
    case '-h':
      process.stdout.write(`${USAGE}\n`)
      return 0
    case 'serve':
      return runServe(rest, installation)
    case '--dump-config':
      return runServe([...rest, '--dump-config'], installation)
    case 'mcp':
      return (await import('@factory-floor/mcp')).runBridge(rest, { version: version() })
    default:
      process.stderr.write(`${USAGE}\n`)
      return 2
  }
}

const code = await main(process.argv.slice(2))
if (code !== undefined) process.exitCode = code
