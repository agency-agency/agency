// Derived from devswha/ovis@741a7f1d (MIT), scripts/hc-types.ts
// Changed: node script (no bun); every method of the schema (36 in hc 0.1.22), not Ovis's 17; a per-method error-kind union; external $refs typed as records; Apache-2.0 header line for the lineage gate.
/**
 * TypeScript types for the herdr-core (`hc`) API, generated from hc's own OpenRPC document
 * (`packages/hc-client/schema/hc.openrpc.json`, herdr-core schema/hc.openrpc.json at v0.1.22, Apache-2.0).
 * - String enums widen with `(string & {})`: hc grows its vocabulary between releases, and a word from
 *   a newer core must still flow through.
 *
 *   node packages/hc-client/scripts/gen-types.ts           writes src/hc-api.generated.ts
 *   node packages/hc-client/scripts/gen-types.ts --check   exits 1 when the file is not what the schema gives
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

type Json = Record<string, any>

const REF_PREFIX = '#/components/schemas/'

function refName(ref: string): string {
  if (!ref.startsWith(REF_PREFIX)) throw new Error(`unsupported $ref: ${ref}`)
  return ref.slice(REF_PREFIX.length)
}

/** A $ref outside the document (rpc.discover's `https://meta.open-rpc.org/`): typed as an open record. */
const external = (ref: string) => /^[a-z]+:\/\//.test(ref)

export function methodTypeName(method: string): string {
  return method.split(/[._]/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
}

function walkRefs(node: unknown, onRef: (name: string) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walkRefs(item, onRef)
    return
  }
  if (!node || typeof node !== 'object') return
  for (const [key, value] of Object.entries(node as Json)) {
    if (key === '$ref' && typeof value === 'string') {
      if (!external(value)) onRef(refName(value))
    } else walkRefs(value, onRef)
  }
}

function tsType(def: unknown, indent: string): string {
  // `true` (and `{}`) is JSON Schema for "any value"
  if (def === true || !def || typeof def !== 'object' || Object.keys(def).length === 0) return 'unknown'
  const node = def as Json
  if (Object.hasOwn(node, 'const')) return JSON.stringify(node.const)
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/$defs/')) return node.$ref.slice(8)
  if (typeof node.$ref === 'string' && external(node.$ref)) return 'Record<string, unknown>'
  if (node.$ref) return refName(node.$ref)
  if (node.enum) {
    const literals = [...node.enum].sort().map((value: unknown) => JSON.stringify(value))
    return `${literals.join(' | ')} | (string & {})`
  }
  if (node.anyOf || node.oneOf) {
    const variants: unknown[] = node.anyOf ?? node.oneOf
    const rendered = [...new Set(variants.map((variant) => tsType(variant, indent)))]
    return rendered.includes('unknown') ? 'unknown' : rendered.join(' | ')
  }
  const types: string[] = Array.isArray(node.type) ? node.type : node.type ? [node.type] : []
  const nullable = types.includes('null')
  const primary = types.filter((type) => type !== 'null')
  if (primary.length === 0) return nullable ? 'null' : 'unknown'
  const render = (kind: string): string => {
    switch (kind) {
      case 'string':
        return 'string'
      case 'integer':
      case 'number':
        return 'number'
      case 'boolean':
        return 'boolean'
      case 'array': {
        const item = tsType(node.items, indent)
        if (typeof node.minItems === 'number' && node.minItems === node.maxItems && node.minItems > 0 && node.minItems <= 4) {
          return `[${Array.from({ length: node.minItems }, () => item).join(', ')}]`
        }
        return /[|&]/.test(item) ? `(${item})[]` : `${item}[]`
      }
      case 'object':
        if (node.properties) return renderObject(node, indent)
        if (node.additionalProperties && node.additionalProperties !== true) return `Record<string, ${tsType(node.additionalProperties, indent)}>`
        return 'Record<string, unknown>'
      default:
        return 'unknown'
    }
  }
  const body = primary.map(render).join(' | ')
  return nullable ? `${body} | null` : body
}

function propertyKey(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key)
}

function renderFields(fields: { key: string; required: boolean; schema: unknown }[], indent: string): string {
  if (fields.length === 0) return 'Record<string, never>'
  const inner = `${indent}  `
  const lines = [...fields]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((field) => `${inner}${propertyKey(field.key)}${field.required ? '' : '?'}: ${tsType(field.schema, inner)};`)
  return `{\n${lines.join('\n')}\n${indent}}`
}

function renderObject(def: Json, indent: string): string {
  const required: string[] = def.required ?? []
  const properties: Json = def.properties ?? {}
  return renderFields(Object.keys(properties).map((key) => ({ key, required: required.includes(key), schema: properties[key] })), indent)
}

function declaration(name: string, def: Json): string {
  if (def.type === 'object' && def.properties) return `export interface ${name} ${renderObject(def, '')}`
  return `export type ${name} = ${tsType(def, '')};`
}

/** The error kinds a method's schema lists (`errors[].data.kind`), as a string union; `never` for none. */
function errorKinds(spec: Json): string {
  const kinds = [...new Set(((spec.errors ?? []) as Json[]).map((error) => error.data?.kind).filter((kind): kind is string => typeof kind === 'string'))].sort()
  return kinds.length === 0 ? 'never' : kinds.map((kind) => JSON.stringify(kind)).join(' | ')
}

export function generateHcTypes(schema: Json): string {
  const methods: Json[] = schema.methods ?? []
  const records: Json = schema.components?.schemas ?? {}
  const found = new Set<string>()
  const visit = (name: string): void => {
    if (found.has(name)) return
    const def = records[name]
    if (!def) throw new Error(`missing schema ${name}`)
    found.add(name)
    walkRefs(def, visit)
  }

  const declarations = new Map<string, string>()
  const entries: string[] = []
  const names: string[] = []
  for (const spec of methods) {
    const method: string = spec.name
    names.push(method)
    const params: Json[] = spec.params ?? []
    walkRefs(params.map((param) => param.schema), visit)
    walkRefs(spec.result?.schema, visit)
    const base = methodTypeName(method)
    const paramsName = `${base}Params`
    if (records[paramsName]) throw new Error(`${paramsName} would shadow hc's own schema of that name`)
    declarations.set(paramsName, params.length === 0
      ? `export type ${paramsName} = Record<string, never>;`
      : `export interface ${paramsName} ${renderFields(params.map((param) => ({ key: param.name, required: param.required === true, schema: param.schema })), '')}`)
    entries.push(`  ${JSON.stringify(method)}: { params: ${paramsName}; result: ${tsType(spec.result?.schema, '  ')}; errors: ${errorKinds(spec)} };`)
  }
  for (const name of found) declarations.set(name, declaration(name, records[name]))

  const body = [...declarations.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, text]) => text)

  const header = [
    '// Derived from herdrdev/herdr-core@v0.1.22 (Apache-2.0), schema/hc.openrpc.json',
    '// GENERATED by packages/hc-client/scripts/gen-types.ts from packages/hc-client/schema/hc.openrpc.json; do not edit.',
    '/**',
    ` * herdr-core (hc) OpenRPC schema, hc ${schema.info?.version}, ${schema.info?.license?.name ?? 'unknown license'}.`,
    ' * Regenerate with: scripts/with-node node packages/hc-client/scripts/gen-types.ts',
    ' * Verify freshness with: scripts/with-node node packages/hc-client/scripts/gen-types.ts --check',
    ' */',
    '',
  ].join('\n')
  const map = [
    `/** The hc version the types were generated from. */`,
    `export const HC_SCHEMA_VERSION = ${JSON.stringify(schema.info?.version ?? '')};`,
    '',
    '/** Every method of hc, in the schema\'s order. */',
    'export const HC_METHODS = [',
    ...names.map((name) => `  ${JSON.stringify(name)},`),
    '] as const;',
    '',
    '/** Every hc method, with its params, its result and the error kinds its schema lists. */',
    'export interface HcMethods {',
    ...entries,
    '}',
    '',
    'export type HcMethod = keyof HcMethods;',
  ].join('\n')
  return `${header}\n${body.join('\n\n')}\n\n${map}\n`
}

const here = dirname(fileURLToPath(import.meta.url))
export const SCHEMA_PATH = join(here, '..', 'schema', 'hc.openrpc.json')
export const GENERATED_PATH = join(here, '..', 'src', 'hc-api.generated.ts')

function main(argv: string[]): number {
  const check = argv.includes('--check')
  const text = generateHcTypes(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as Json)
  if (check) {
    let current = ''
    try {
      current = readFileSync(GENERATED_PATH, 'utf8')
    } catch {
      // a missing file is stale
    }
    if (current !== text) {
      process.stderr.write(`gen-types: ${GENERATED_PATH} is stale; run scripts/with-node node packages/hc-client/scripts/gen-types.ts\n`)
      return 1
    }
    process.stdout.write('gen-types: up to date\n')
    return 0
  }
  writeFileSync(GENERATED_PATH, text)
  process.stdout.write(`gen-types: wrote ${GENERATED_PATH}\n`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2))
