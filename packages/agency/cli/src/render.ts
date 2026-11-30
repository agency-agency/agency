// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/src/render.ts (itself a port of packages/cli/src/format.ts at 9344f50: cell, oneLine, table, fields, plain; and render: a TableResult becomes an aligned table, anything else is two-space JSON, and json always prints JSON).
// Changed: the TableResult type comes from @agency-agency/commands.
import type { TableResult } from '@agency-agency/commands'

/** A value as one table cell: `-` for nothing, compact JSON for anything structured. */
export function cell(value: unknown): string {
  if (value === undefined || value === null || value === '') return '-'
  if (typeof value === 'string') return oneLine(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

/** The first line of `text`, cut to `max` characters with an ellipsis. */
export function oneLine(text: string, max = Infinity): string {
  const first = text.split(/\r?\n/, 1)[0] ?? ''
  const line = first.length < text.trimEnd().length ? `${first}…` : first
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1))}…` : line
}

/** Rows under a header, each column as wide as its widest cell; the last column is not padded. */
export function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map(row => (row[column] ?? '').length)))
  const line = (row: readonly string[]) => row.map((value, column) => column === row.length - 1 ? value : value.padEnd(widths[column]!)).join('  ').trimEnd()
  return [line(header), ...rows.map(line)].join('\n')
}

/** `label  value` lines with the labels aligned; a pair whose value is undefined is left out. */
export function fields(pairs: readonly (readonly [string, string | undefined])[]): string {
  const shown = pairs.filter((pair): pair is readonly [string, string] => pair[1] !== undefined)
  const width = Math.max(0, ...shown.map(([label]) => label.length))
  return shown.map(([label, value]) => `${label.padEnd(width)}  ${value}`.trimEnd()).join('\n')
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Any answer in plain text: an object as aligned fields, a list of objects as a table over their keys, anything else as itself. */
export function plain(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '(none)'
    if (!value.every(isRecord)) return value.map(cell).join('\n')
    const keys = [...new Set(value.flatMap(item => Object.keys(item)))]
    return table(keys, value.map(item => keys.map(key => cell(item[key]))))
  }
  if (isRecord(value)) return fields(Object.entries(value).map(([key, item]) => [key, cell(item)] as const))
  if (value === undefined || value === null) return 'ok'
  return typeof value === 'string' ? value : JSON.stringify(value)
}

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
