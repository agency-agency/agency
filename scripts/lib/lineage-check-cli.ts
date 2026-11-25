// scripts/lineage-check [ROOT]: run the lineage gate on ROOT (default: the repo root) and exit 1 on any problem.
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkTree } from './lineage-check.ts'

const root = resolve(process.argv[2] ?? resolve(dirname(fileURLToPath(import.meta.url)), '../..'))
const report = checkTree(root)
for (const p of report.problems) {
  process.stderr.write(`${p.file}${p.line ? `:${p.line}` : ''}: ${p.message}\n`)
}
if (report.problems.length > 0) {
  process.stderr.write(`lineage-check: ${report.problems.length} problem(s)\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`lineage-check: ok (${report.files} files, ${report.headers} headers, ${report.rows} rows)\n`)
}
