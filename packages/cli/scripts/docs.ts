// Rewrites docs/cli.md from the verb table: `scripts/with-node node --experimental-transform-types packages/cli/scripts/docs.ts`.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cliDocs } from '../src/help.ts'
import { VERBS } from '../src/verbs.ts'

const target = fileURLToPath(new URL('../../../docs/cli.md', import.meta.url))
writeFileSync(target, cliDocs(VERBS))
process.stdout.write(`wrote ${target}\n`)
