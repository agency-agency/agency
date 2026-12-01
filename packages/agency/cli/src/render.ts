// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/src/render.ts (itself a port of packages/cli/src/format.ts at 9344f50: cell, oneLine, table; and render: a TableResult becomes an aligned table, anything else is two-space JSON, and json always prints JSON).
// Changed: the TableResult type comes from @agency-agency/commands; `fields`, `plain` and `oneLine`'s `max`, which nothing here calls, are not carried; `isRecord` is exported for the rest of the package.
import type { TableResult } from '@agency-agency/commands'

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

/** `result` as text: an aligned table for `TableResult`, two-space JSON otherwise; `json` always prints JSON. */
export function render(result: unknown, options: { json: boolean }): string {
  if (options.json === true) return JSON.stringify(result, null, 2)
  if (isTableResult(result)) return table(result.columns, result.rows.map(row => row.map(cell)))
  return JSON.stringify(result, null, 2)
}
