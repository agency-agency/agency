// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/skill-files.ts
// Changed: no bundled skills; files resolve from this package's root by module URL (not a package-name lookup); a leading HTML comment (the lineage header) is not prompt text.
/** Loads the packaged prompt templates from disk. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** The `@factory-floor/floor` package directory, two levels above this module. */
const ROOT = new URL('../../', import.meta.url)
/** Leading HTML comment lines, such as a lineage header, which the prompt text does not include. */
const COMMENTS = /^(?:<!--[\s\S]*?-->[ \t]*\n)+/
/**
 * Reads a packaged text file with normalized Unix line endings.
 * @throws Naming the file when it is missing or whitespace-only, because the floor cannot load without it.
 */
function packaged(...parts: string[]): { path: string; text: string } {
  const path = fileURLToPath(new URL(parts.join('/'), ROOT))
  let text: string
  try { text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n').replace(COMMENTS, '') }
  catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`Missing packaged file: ${path}`, { cause: error }) : error
  }
  if (!text.trim()) throw new Error(`Empty packaged file: ${path}`)
  return { path, text }
}
/**
 * Loads a built-in prompt file (`prompts/<name>.md`). Source `.md` files are written one sentence per line for
 * readable diffs; `promptFile` joins lines within each paragraph with spaces while keeping blank-line paragraph breaks.
 */
export function promptFile(name: string): string {
  const paragraphs = packaged('prompts', `${name}.md`).text.trim().split(/\n(?:[ \t]*\n)+/)
  return paragraphs.map(paragraph => paragraph.split('\n').map(line => line.trim()).join(' ')).join('\n')
}
/**
 * Reads a packaged prompt template (`prompts/<name>.md`) with its lines as written: unlike `promptFile`, which joins a
 * paragraph's lines into one, a template holds headings and lists whose line breaks matter. `fillTemplate` fills its
 * `{name}` placeholders.
 */
export function promptTemplate(name: string): string {
  return packaged('prompts', `${name}.md`).text.trim()
}
/**
 * `template` with each `{name}` that `values` holds replaced, in one pass, so text filled in is not read for placeholders
 * again; a placeholder without a value stays as written.
 */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => Object.hasOwn(values, name) ? values[name]! : match)
}
