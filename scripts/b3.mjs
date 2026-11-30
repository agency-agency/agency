// scripts/b3.mjs: the rule of VENDORED.md B3 (project references), shared by scripts/apply-b3,
// which applies it, and scripts/lineage-check, which proves a lifted tsconfig.json differs from dsh
// by it alone. No donor (dsh's scripts/rescope-vendor.ts regenerates the vendored set's tsconfig
// files and drops nothing).
//
// A `references` entry is dropped when its path names a project that is not in this repository.
// Nothing else in the text changes, and the layout of the entries that stay is kept (one line each,
// or expanded, as the file had it).
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

function target(file, ref) {
  const path = resolve(dirname(file), ref)
  return path.endsWith('.json') ? path : join(path, 'tsconfig.json')
}

// Finds `"references": [ ... ]` and returns [start of '[', end after ']'].
function span(text) {
  const key = text.indexOf('"references"')
  if (key < 0) return null
  const start = text.indexOf('[', key)
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '[') depth++
    else if (text[i] === ']' && --depth === 0) return [start, i + 1]
  }
  throw new Error('unbalanced references array')
}

/**
 * Apply B3 to the text of one tsconfig.json.
 * @param text - the file's text.
 * @param file - the file's absolute path in the repository; references resolve against it.
 * @returns the new text with how many references were dropped of how many, or null when the
 *   file has no `references`.
 */
export function dropMissingReferences(text, file) {
  const at = span(text)
  if (!at) return null
  const refs = JSON.parse(text.slice(...at))
  const kept = refs.filter((r) => existsSync(target(file, r.path)))
  if (kept.length === refs.length) return { text, dropped: 0, total: refs.length }
  const compact = /\{ "path"/.test(text.slice(...at))
  const indent = text.slice(0, at[0]).split('\n').pop().match(/^\s*/)[0]
  const item = (r) => compact
    ? `${indent}  { "path": ${JSON.stringify(r.path)} }`
    : `${indent}  {\n${indent}    "path": ${JSON.stringify(r.path)}\n${indent}  }`
  const body = kept.length === 0 ? '[]' : `[\n${kept.map(item).join(',\n')}\n${indent}]`
  return { text: text.slice(0, at[0]) + body + text.slice(at[1]), dropped: refs.length - kept.length, total: refs.length }
}
