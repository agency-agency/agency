// agency: the factory-floor CLI entry, run by bin/agency.
// F0 dispatches only --version; F4 adds serve and --dump-config, F15 the verbs.
import { readFileSync } from 'node:fs'

const USAGE = 'usage: agency --version'

function version(): string {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  return manifest.version
}

function main(argv: readonly string[]): number {
  const [verb] = argv
  if (verb === '--version' || verb === '-V') {
    process.stdout.write(`agency ${version()}\n`)
    return 0
  }
  if (verb === '--help' || verb === '-h') {
    process.stdout.write(`${USAGE}\n`)
    return 0
  }
  process.stderr.write(`${USAGE}\n`)
  return 2
}

process.exitCode = main(process.argv.slice(2))
