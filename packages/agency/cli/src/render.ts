// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/src/render.ts (itself a port of packages/cli/src/format.ts at 9344f50: cell, oneLine, table; and render: a TableResult becomes an aligned table, anything else is two-space JSON, and json always prints JSON).
// Changed: the TableResult type comes from @agency-agency/commands; `fields`, `plain` and `oneLine`'s `max`, which nothing here calls, are not carried; `isRecord` is exported for the rest of the package. What render prints, and every other line the client prints from the core, goes through `terminalText`: JSON.stringify writes C0 controls as `\uXXXX` but leaves C1 controls, bidi overrides and U+2028/U+2029 raw, which act on a terminal; they are written the same way, which JSON reads back as the same characters.
import type { TableResult } from '@agency-agency/commands'

/**
 * `text` with every control, format and separator character but the newline and the tab (an escape sequence, a C1 control, a
 * bidi override, a line separator) written as JSON writes a character, `\uXXXX` (two for one beyond U+FFFF), so text from
 * outside cannot act on the terminal; inside a JSON string the form reads back as the same character.
 */
export function terminalText(text: string): string {
  return text.replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, found =>
    Array.from({ length: found.length }, (_, unit) => `\\u${found.charCodeAt(unit).toString(16).padStart(4, '0')}`).join(''))
}

/** A value as one table cell: `-` for nothing, compact JSON for anything structured. */
export function cell(value: unknown): string {
  if (value === undefined || value === null || value === '') return '-'
  if (typeof value === 'string') return oneLine(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

/** The first line of `text`, with an ellipsis when more follows. */
export function oneLine(text: string): string {
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  return first.length < text.trimEnd().length ? `${first}…` : first
}

/** Rows under a header, each column as wide as its widest cell; the last column is not padded. */
export function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map(row => (row[column] ?? '').length)))
  const line = (row: readonly string[]) => row.map((value, column) => column === row.length - 1 ? value : value.padEnd(widths[column]!)).join('  ').trimEnd()
  return [line(header), ...rows.map(line)].join('\n')
}

/** A plain object or a class instance, not an array or null. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function isTableResult(value: unknown): value is TableResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const columns = (value as TableResult).columns
  const rows = (value as TableResult).rows
  return Array.isArray(columns) && columns.every((item): item is string => typeof item === 'string') && Array.isArray(rows)
}

/** `result` as text: an aligned table for `TableResult`, two-space JSON otherwise; `json` always prints JSON; either through `terminalText`. */
export function render(result: unknown, options: { json: boolean }): string {
  if (isTableResult(result) && options.json !== true) return table(result.columns.map(terminalText), result.rows.map(row => row.map(value => terminalText(cell(value)))))
  // An answer is JSON from the wire, never undefined: the client renders only an answer it has.
  return terminalText(JSON.stringify(result, null, 2) ?? '')
}
