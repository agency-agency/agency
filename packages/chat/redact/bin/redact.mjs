#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { outPathRefusal, redactJsonl } from '../src/redact.ts'

const USAGE = 'usage: redact.mjs <in> <out> --seed <s>\n'

const argv = process.argv.slice(2)
const positional = []
let seed
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === '--seed') {
    seed = argv[index + 1]
    index += 1
  } else if (arg !== undefined && arg.startsWith('--seed=')) {
    seed = arg.slice('--seed='.length)
  } else if (arg !== undefined) {
    positional.push(arg)
  }
}

const inPath = positional[0]
const outPath = positional[1]

if (inPath === undefined || outPath === undefined || seed === undefined || seed === '') {
  process.stderr.write(USAGE)
  process.exit(2)
}

const refusal = outPathRefusal(inPath, outPath)
if (refusal !== null) {
  process.stderr.write(`redact: refused: ${refusal}\n`)
  process.exit(2)
}

const input = readFileSync(inPath, 'utf8')
const output = redactJsonl(input, { seed })

try {
  writeFileSync(outPath, output, { flag: 'wx' })
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`redact: ${message}\n`)
  process.exit(1)
}

const lineCount = output === '' ? 0 : output.split('\n').length - (output.endsWith('\n') ? 1 : 0)
process.stderr.write(`redact: wrote ${lineCount} lines\n`)
