// Concept from Anmulzhao/DSH-AGINT@ed0add8 bin/check-boundary.mjs, bin/check-wiring.mjs, bin/verify-manifests.mjs (declared against used, forbidden boundary); no code taken, LINEAGE.md row mode concept
// Reads the source of one plugin package and reports facts about it; judging them is index.ts's job. Nothing here runs plugin code.
import ts from 'typescript'

export interface Line {
  readonly file: string
  readonly line: number
}

/** What the entry module declares, read from its syntax. */
export interface EntryFacts {
  /** `function` has an exported `apply`; `service` has an exported class extending `Service`. */
  readonly shape: 'function' | 'service' | 'unknown'
  /** Function plugin: the string literal of `export const name`; `null` when the export exists but is not a literal. */
  readonly name: string | null | undefined
  readonly hasConfig: boolean
  /** The Config value is annotated `Schema<...>` or built by `Schema.…`. */
  readonly configTyped: boolean
  /** `absent`: nothing declared. `unreadable`: declared but not a literal list. */
  readonly inject: { readonly state: 'absent' | 'unreadable' | 'literal'; readonly services: readonly string[] }
  /** Service plugin: the key its constructor passes to `super(ctx, key)`; `null` when not a literal. */
  readonly serviceKey: string | null | undefined
  /** The entry re-exports with `export *`, so its exports cannot all be read. */
  readonly starExport: boolean
}

/** What one source file does, for the checks that look at every file of the package. */
export interface FileFacts {
  readonly file: string
  readonly imports: readonly (Line & { readonly specifier: string })[]
  /** `ctx.<name>` and `this.ctx.<name>` reads. */
  readonly ctxUses: readonly (Line & { readonly name: string })[]
  /** Resources acquired without an owner, such as `setInterval(` or `server.listen(`. */
  readonly resources: readonly (Line & { readonly call: string })[]
  /** The file hands something to Cordis to dispose: `ctx.effect`, `ctx.on('dispose')`, `ctx.collect`, `Symbol.dispose`. */
  readonly owns: boolean
  readonly commands: readonly (Line & { readonly name: string })[]
  /** Keys declared in `interface Context { key: ... }` inside `declare module`. */
  readonly contextKeys: readonly string[]
  /** Keys passed to `ctx.provide('key')`. */
  readonly provided: readonly string[]
}

const RESOURCE_CALLS = new Set(['setInterval', 'setTimeout', 'setImmediate'])
const RESOURCE_METHODS = new Set(['listen', 'watch', 'addEventListener'])

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
}

function stringOf(node: ts.Node | undefined): string | undefined {
  return node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current) || ts.isTypeAssertionExpression(current)) {
    current = current.expression
  }
  return current
}

function stringList(node: ts.Expression): string[] | undefined {
  const value = unwrap(node)
  if (!ts.isArrayLiteralExpression(value)) return undefined
  const items = value.elements.map(stringOf)
  return items.every((item): item is string => item !== undefined) ? items : undefined
}

/** `['a']`, `{ required: ['a'], optional: ['b'] }` and the same under `as const`. */
function injectList(node: ts.Expression): string[] | undefined {
  const value = unwrap(node)
  const flat = stringList(value)
  if (flat !== undefined) return flat
  if (!ts.isObjectLiteralExpression(value)) return undefined
  const services: string[] = []
  for (const member of value.properties) {
    if (!ts.isPropertyAssignment(member)) return undefined
    const list = stringList(member.initializer)
    if (list === undefined) return undefined
    services.push(...list)
  }
  return services
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some(m => m.kind === kind) ?? false)
}

/** A Config is typed when it is annotated `Schema<...>` (under any import name) or built by a builder call such as `Schema.object(...)`. */
function isSchemaValue(type: ts.TypeNode | undefined, init: ts.Expression | undefined, sf: ts.SourceFile): boolean {
  if (type !== undefined) return ts.isTypeReferenceNode(type) && (type.typeArguments?.length ?? 0) > 0
  if (init === undefined) return false
  const value = unwrap(init)
  if (ts.isIdentifier(value)) {
    // `static Config = config`: judge the module-level `const config` it names.
    for (const statement of sf.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === value.text) return isSchemaValue(declaration.type, declaration.initializer, sf)
      }
    }
    return false
  }
  return ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)
}

/** Read the declarations of an entry module. */
export function readEntry(file: string, text: string): EntryFacts {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  let hasApply = false
  let name: string | null | undefined
  let hasConfig = false
  let configTyped = false
  let inject: EntryFacts['inject'] = { state: 'absent', services: [] }
  let serviceClass: ts.ClassDeclaration | undefined
  let starExport = false
  const setInject = (init: ts.Expression): void => {
    const services = injectList(init)
    inject = services === undefined ? { state: 'unreadable', services: [] } : { state: 'literal', services }
  }
  for (const statement of sf.statements) {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword)
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause === undefined) starExport = true
      else if (ts.isNamedExports(statement.exportClause)) {
        for (const specifier of statement.exportClause.elements) {
          if (specifier.name.text === 'apply') hasApply = true
          if (specifier.name.text === 'Config') hasConfig = true
          if (specifier.name.text === 'inject') inject = { state: 'unreadable', services: [] }
          if (specifier.name.text === 'name') name = null
        }
      }
      continue
    }
    if (!exported) continue
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === 'apply') hasApply = true
    if (ts.isFunctionDeclaration(statement) && hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) hasApply = true
    if (ts.isClassDeclaration(statement)) {
      const extendsService = statement.heritageClauses?.some(clause =>
        clause.token === ts.SyntaxKind.ExtendsKeyword && clause.types.some(t => /(?:^|\.)Service$/u.test(t.expression.getText(sf)))) ?? false
      if (extendsService) serviceClass = statement
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue
        const id = declaration.name.text
        const init = declaration.initializer
        if (id === 'name') name = stringOf(init === undefined ? undefined : unwrap(init)) ?? null
        if (id === 'Config') { hasConfig = true; configTyped = isSchemaValue(declaration.type, init, sf) }
        if (id === 'inject' && init !== undefined) setInject(init)
        if (id === 'apply') hasApply = true
      }
    }
  }
  for (const statement of sf.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const value = unwrap(statement.expression)
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) hasApply = true
      if (ts.isClassExpression(value)) serviceClass ??= value as unknown as ts.ClassDeclaration
      if (ts.isIdentifier(value)) {
        const target = sf.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === value.text)
        if (target?.heritageClauses?.some(c => c.types.some(t => /(?:^|\.)Service$/u.test(t.expression.getText(sf))))) serviceClass = target
      }
    }
    if (ts.isClassDeclaration(statement) && hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
      const extendsService = statement.heritageClauses?.some(c => c.types.some(t => /(?:^|\.)Service$/u.test(t.expression.getText(sf)))) ?? false
      if (extendsService) serviceClass = statement
    }
  }
  let serviceKey: string | null | undefined
  if (serviceClass !== undefined) {
    for (const member of serviceClass.members) {
      if (ts.isPropertyDeclaration(member) && hasModifier(member, ts.SyntaxKind.StaticKeyword) && ts.isIdentifier(member.name)) {
        if (member.name.text === 'Config') { hasConfig = true; configTyped = isSchemaValue(member.type, member.initializer, sf) }
        if (member.name.text === 'inject' && member.initializer !== undefined) setInject(member.initializer)
      }
      if (ts.isConstructorDeclaration(member) && member.body !== undefined) {
        const visit = (node: ts.Node): void => {
          if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword) serviceKey = stringOf(node.arguments[1]) ?? null
          ts.forEachChild(node, visit)
        }
        visit(member.body)
      }
    }
  }
  const shape = serviceClass !== undefined ? 'service' : hasApply ? 'function' : 'unknown'
  return { shape, name, hasConfig, configTyped, inject, serviceKey, starExport }
}

function ctxName(node: ts.Expression): string | undefined {
  // `ctx.x` or `this.ctx.x`: the receiver's last identifier must be `ctx`.
  if (!ts.isPropertyAccessExpression(node)) return undefined
  const receiver = node.expression
  const isCtx = (ts.isIdentifier(receiver) && receiver.text === 'ctx') ||
    (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'ctx' && receiver.expression.kind === ts.SyntaxKind.ThisKeyword)
  return isCtx ? node.name.text : undefined
}

/** Read what one source file imports, uses from the context, acquires and hands to Cordis to dispose. */
export function readFile(file: string, text: string): FileFacts {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const imports: (Line & { specifier: string })[] = []
  const ctxUses: (Line & { name: string })[] = []
  const resources: (Line & { call: string })[] = []
  const commands: (Line & { name: string })[] = []
  const contextKeys: string[] = []
  const provided: string[] = []
  let owns = false
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push({ file, line: lineOf(sf, node), specifier: node.moduleSpecifier.text })
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const spec = stringOf(node.moduleReference.expression)
      if (spec !== undefined) imports.push({ file, line: lineOf(sf, node), specifier: spec })
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const first = stringOf(node.arguments[0])
      if ((callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) && first !== undefined) {
        imports.push({ file, line: lineOf(sf, node), specifier: first })
      }
      if (ts.isIdentifier(callee) && RESOURCE_CALLS.has(callee.text)) resources.push({ file, line: lineOf(sf, node), call: callee.text })
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text
        if (RESOURCE_METHODS.has(method) && ctxName(callee) === undefined) resources.push({ file, line: lineOf(sf, node), call: method })
        if (ts.isIdentifier(callee.expression) && callee.expression.text === 'process' && (method === 'on' || method === 'once')) {
          resources.push({ file, line: lineOf(sf, node), call: `process.${method}` })
        }
        if (ctxName(callee) === 'effect' || ctxName(callee) === 'collect') owns = true
        if (ctxName(callee) === 'on' && first === 'dispose') owns = true
        if (ctxName(callee) === 'provide' && first !== undefined) provided.push(first)
        if (/(?:^|\.)commands$/u.test(callee.expression.getText(sf)) && method === 'register') {
          const arg = node.arguments[0]
          if (arg !== undefined && ts.isObjectLiteralExpression(arg)) {
            for (const member of arg.properties) {
              const value = ts.isPropertyAssignment(member) && member.name.getText(sf) === 'name' ? stringOf(member.initializer) : undefined
              if (value !== undefined) commands.push({ file, line: lineOf(sf, node), name: value })
            }
          }
        }
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const used = ctxName(node)
      if (used !== undefined) ctxUses.push({ file, line: lineOf(sf, node), name: used })
    }
    if ((ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) && node.name.getText(sf).includes('Symbol.dispose')) owns = true
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name) && node.body !== undefined && ts.isModuleBlock(node.body)) {
      for (const inner of node.body.statements) {
        if (ts.isInterfaceDeclaration(inner) && inner.name.text === 'Context') {
          for (const member of inner.members) {
            if (ts.isPropertySignature(member) && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) contextKeys.push(member.name.text)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { file, imports, ctxUses, resources, owns, commands, contextKeys, provided }
}
