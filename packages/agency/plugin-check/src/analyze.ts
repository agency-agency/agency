// Concept from Anmulzhao/DSH-AGINT@ed0add8 bin/check-boundary.mjs, bin/check-wiring.mjs, bin/plugin-check.sh (declared against used, forbidden boundary, a timer without a disposer); no code taken, LINEAGE.md row mode concept
// Reads one plugin package's source into facts; index.ts judges them. Nothing here runs plugin code. The plugin forms
// are Cordis 4.1.0's: the loader takes a module's default export when it has one, otherwise the module itself.
import ts from 'typescript'

export interface Line {
  readonly file: string
  readonly line: number
}

/** The parsed module an import specifier names, relative to the importing file; `undefined` when it was not read. */
export type ModuleLoader = (from: ts.SourceFile, specifier: string) => ts.SourceFile | undefined

/** How a plugin declares `inject`, read the way Cordis 4.1 reads it: a list of service names or a map keyed by them. */
export interface InjectFacts {
  /**
   * `legacy` is the Cordis 3 `{ required: [...], optional: [...] }` form: 4.1 reads it as two services named
   * `required` and `optional`, so the plugin waits for them forever.
   */
  readonly state: 'absent' | 'unreadable' | 'legacy' | 'listed'
  readonly services: readonly string[]
}

/** What the plugin module declares, read from its syntax. */
export interface EntryFacts {
  /**
   * `service`: the default export is a class extending `Service`. `function`: no default export, and an exported
   * `apply`. These are the scaffold's two forms; anything else is `unknown`.
   */
  readonly shape: 'function' | 'service' | 'unknown'
  /** The module that declares the plugin: the entry, or the module its default export is re-exported from. */
  readonly file: string
  /** Function plugin: `export const name`; `null` when it is not a string. */
  readonly name: string | null | undefined
  /**
   * `typed`: the Config value is built from, or annotated with, an imported binding (`Schema.object(…)`, `z<T>`).
   * `not-taken`: a service declares no Config and its constructor has no config parameter, so there is nothing to validate.
   */
  readonly config: 'absent' | 'not-taken' | 'typed' | 'untyped'
  readonly inject: InjectFacts
  /** Service plugin: the key its constructor passes to `super(ctx, key)`; `null` when it is not a string. */
  readonly serviceKey: string | null | undefined
  /** Reads of the plugin's own context: `apply`'s first parameter, or a service's `this.ctx` and constructor parameter. */
  readonly ctxUses: readonly (Line & { readonly name: string })[]
}

/** What one source file does, for the checks that look at every file of the package. */
export interface FileFacts {
  readonly file: string
  readonly imports: readonly (Line & { readonly specifier: string })[]
  /** `ctx.<name>` and `this.ctx.<name>` reads. */
  readonly ctxUses: readonly (Line & { readonly name: string })[]
  /** Resources acquired outside Cordis, such as `setInterval(` or `server.listen(`. */
  readonly resources: readonly (Line & { readonly call: string })[]
  /**
   * The file releases what it acquires: a `ctx.effect` call, a function returned from `apply` or `[Service.init]`
   * (Cordis 4.1 runs both on dispose), or a `[Symbol.dispose]` member.
   */
  readonly owns: boolean
  /** `ctx.on('dispose', …)`: a Cordis 3 hook. Cordis 4.1 emits no `dispose` event, so the listener never runs. */
  readonly disposeListeners: readonly Line[]
  readonly commands: readonly (Line & { readonly name: string })[]
  /** Keys declared in `interface Context` inside `declare module '@deepseek-ai/cordis'`. */
  readonly contextKeys: readonly string[]
  /** Keys passed to `ctx.provide('key')`. */
  readonly provided: readonly string[]
}

/** How many re-exports, imports and constant names the reader follows before it gives up. */
const MAX_HOPS = 8
const RESOURCE_CALLS = new Set(['setInterval', 'setTimeout', 'setImmediate'])
const RESOURCE_METHODS = new Set(['listen', 'watch', 'addEventListener'])
const ABSENT: InjectFacts = { state: 'absent', services: [] }
const UNREADABLE: InjectFacts = { state: 'unreadable', services: [] }

/** Parse one source file, with parent links so that lines and texts can be read from any node. */
export function parseSource(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
}

function lineOf(node: ts.Node): number {
  const sf = node.getSourceFile()
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current) || ts.isTypeAssertionExpression(current)) {
    current = current.expression
  }
  return current
}

function literalText(node: ts.Node): string | undefined {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some(m => m.kind === kind) ?? false)
}

function extendsService(node: ts.ClassLikeDeclaration): boolean {
  return node.heritageClauses?.some(clause => clause.token === ts.SyntaxKind.ExtendsKeyword &&
    clause.types.some(type => /(?:^|\.)Service$/u.test(type.expression.getText()))) ?? false
}

/** The leftmost identifier of `a.b(c).d` or `A.B<T>`. */
function rootName(node: ts.Node): string | undefined {
  let current = node
  while (ts.isPropertyAccessExpression(current) || ts.isCallExpression(current) || ts.isQualifiedName(current)) {
    current = ts.isQualifiedName(current) ? current.left : current.expression
  }
  return ts.isIdentifier(current) ? current.text : undefined
}

function hasDefaultExport(sf: ts.SourceFile): boolean {
  return sf.statements.some(statement =>
    (ts.isExportAssignment(statement) && statement.isExportEquals !== true) ||
    (hasModifier(statement, ts.SyntaxKind.ExportKeyword) && hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) ||
    (ts.isExportDeclaration(statement) && statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause) &&
      statement.exportClause.elements.some(element => element.name.text === 'default')))
}

type Declaration = ts.VariableDeclaration | ts.ClassDeclaration | ts.FunctionDeclaration

/** A module-level declaration and the file that holds it. */
interface Binding {
  readonly sf: ts.SourceFile
  readonly node: Declaration
}

/** Follows names across the package's modules: local constants, imports, re-exports and `export *`. */
class Resolver {
  constructor(private readonly load: ModuleLoader) {}

  /** The declaration a module-level name refers to in `sf`, following an import into the module it names. */
  local(sf: ts.SourceFile, name: string, hops = 0): Binding | undefined {
    if (hops > MAX_HOPS) return undefined
    for (const statement of sf.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return { sf, node: declaration }
        }
      } else if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) && statement.name?.text === name) {
        return { sf, node: statement }
      } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.importClause !== undefined) {
        const { name: defaultName, namedBindings } = statement.importClause
        const element = namedBindings !== undefined && ts.isNamedImports(namedBindings) ? namedBindings.elements.find(e => e.name.text === name) : undefined
        const imported = defaultName?.text === name ? 'default' : element === undefined ? undefined : (element.propertyName ?? element.name).text
        if (imported !== undefined) return this.exported(this.load(sf, statement.moduleSpecifier.text), imported, hops + 1)
      }
    }
    return undefined
  }

  /** The declaration a module exports under `name` (`'default'` included). */
  exported(sf: ts.SourceFile | undefined, name: string, hops = 0): Binding | undefined {
    if (sf === undefined || hops > MAX_HOPS) return undefined
    const stars: string[] = []
    for (const statement of sf.statements) {
      if (ts.isExportDeclaration(statement)) {
        const from = statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined
        if (statement.exportClause === undefined) {
          if (from !== undefined) stars.push(from)
        } else if (ts.isNamedExports(statement.exportClause)) {
          const element = statement.exportClause.elements.find(e => e.name.text === name)
          if (element !== undefined) {
            const local = (element.propertyName ?? element.name).text
            return from === undefined ? this.local(sf, local, hops + 1) : this.exported(this.load(sf, from), local, hops + 1)
          }
        }
      } else if (ts.isExportAssignment(statement) && statement.isExportEquals !== true && name === 'default') {
        const value = unwrap(statement.expression)
        if (ts.isIdentifier(value)) return this.local(sf, value.text, hops + 1)
      } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
        const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return { sf, node: declaration }
          }
        } else if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) && (isDefault ? name === 'default' : statement.name?.text === name)) {
          return { sf, node: statement }
        }
      }
    }
    // `export *` never re-exports a default.
    if (name === 'default') return undefined
    for (const from of stars) {
      const found = this.exported(this.load(sf, from), name, hops + 1)
      if (found !== undefined) return found
    }
    return undefined
  }

  /** The expression a constant name stands for, in the file that declares it. */
  value(sf: ts.SourceFile, expression: ts.Expression, hops = 0): { sf: ts.SourceFile; expression: ts.Expression } {
    const value = unwrap(expression)
    if (!ts.isIdentifier(value) || hops > MAX_HOPS) return { sf, expression: value }
    const binding = this.local(sf, value.text)
    if (binding === undefined || !ts.isVariableDeclaration(binding.node) || binding.node.initializer === undefined) return { sf, expression: value }
    return this.value(binding.sf, binding.node.initializer, hops + 1)
  }

  string(sf: ts.SourceFile, expression: ts.Expression): string | undefined {
    const { expression: value } = this.value(sf, expression)
    return literalText(value)
  }

  /** `['a', B, ...C]`, where `B` and `C` name constants, as a list of strings. */
  strings(sf: ts.SourceFile, expression: ts.Expression, hops = 0): string[] | undefined {
    const { sf: at, expression: value } = this.value(sf, expression)
    if (!ts.isArrayLiteralExpression(value) || hops > MAX_HOPS) return undefined
    const out: string[] = []
    for (const element of value.elements) {
      if (ts.isSpreadElement(element)) {
        const spread = this.strings(at, element.expression, hops + 1)
        if (spread === undefined) return undefined
        out.push(...spread)
      } else {
        const item = this.string(at, element)
        if (item === undefined) return undefined
        out.push(item)
      }
    }
    return out
  }

  inject(sf: ts.SourceFile, expression: ts.Expression): InjectFacts {
    const { sf: at, expression: value } = this.value(sf, expression)
    if (ts.isArrayLiteralExpression(value)) {
      const services = this.strings(at, value)
      return services === undefined ? UNREADABLE : { state: 'listed', services }
    }
    if (!ts.isObjectLiteralExpression(value)) return UNREADABLE
    const services: string[] = []
    let legacy = value.properties.length > 0
    for (const member of value.properties) {
      if (!ts.isPropertyAssignment(member) && !ts.isShorthandPropertyAssignment(member)) return UNREADABLE
      const key = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : undefined
      if (key === undefined) return UNREADABLE
      services.push(key)
      const list = ts.isPropertyAssignment(member) && ts.isArrayLiteralExpression(unwrap(member.initializer))
      if ((key !== 'required' && key !== 'optional') || !list) legacy = false
    }
    return { state: legacy ? 'legacy' : 'listed', services }
  }

  /** A Config annotated with, or built by a call on, a name the module imports: a schema library's binding. */
  typed(sf: ts.SourceFile, type: ts.TypeNode | undefined, init: ts.Expression | undefined, hops = 0): boolean {
    if (hops > MAX_HOPS) return false
    if (type !== undefined) return ts.isTypeReferenceNode(type) && imports(sf, rootName(type.typeName))
    if (init === undefined) return false
    const value = unwrap(init)
    if (ts.isIdentifier(value)) {
      const binding = this.local(sf, value.text)
      return binding !== undefined && ts.isVariableDeclaration(binding.node) && this.typed(binding.sf, binding.node.type, binding.node.initializer, hops + 1)
    }
    return ts.isCallExpression(value) && imports(sf, rootName(value.expression))
  }
}

function imports(sf: ts.SourceFile, name: string | undefined): boolean {
  if (name === undefined) return false
  return sf.statements.some(statement => {
    if (!ts.isImportDeclaration(statement) || statement.importClause === undefined) return false
    const { name: defaultName, namedBindings } = statement.importClause
    if (defaultName?.text === name) return true
    if (namedBindings === undefined) return false
    return ts.isNamespaceImport(namedBindings) ? namedBindings.name.text === name : namedBindings.elements.some(element => element.name.text === name)
  })
}

function firstParameter(node: ts.SignatureDeclaration): string | undefined {
  const parameter = node.parameters[0]
  return parameter !== undefined && ts.isIdentifier(parameter.name) ? parameter.name.text : undefined
}

/**
 * `<param>.name` reads under `root`, and `this.ctx.name` reads when `viaThis`. A nested function whose own parameter
 * has the same name holds another object, so its reads are not counted.
 */
function contextUses(root: ts.Node, param: string | undefined, viaThis: boolean): (Line & { name: string })[] {
  const uses: (Line & { name: string })[] = []
  const visit = (node: ts.Node, shadowed: boolean): void => {
    const hides = node !== root && ts.isFunctionLike(node) && param !== undefined &&
      node.parameters.some(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === param)
    const inside = shadowed || hides
    if (ts.isPropertyAccessExpression(node)) {
      const receiver = node.expression
      const onParam = !inside && param !== undefined && ts.isIdentifier(receiver) && receiver.text === param
      const onThis = viaThis && ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'ctx' && receiver.expression.kind === ts.SyntaxKind.ThisKeyword
      if (onParam || onThis) uses.push({ file: node.getSourceFile().fileName, line: lineOf(node), name: node.name.text })
    }
    ts.forEachChild(node, child => visit(child, inside))
  }
  visit(root, false)
  return uses
}

function readService(resolver: Resolver, sf: ts.SourceFile, node: ts.ClassDeclaration): EntryFacts {
  let config: EntryFacts['config'] = 'absent'
  let inject = ABSENT
  let serviceKey: string | null | undefined
  // Cordis constructs a service as `new Plugin(ctx, config)`: a constructor without a second parameter never sees the config.
  let takesConfig = false
  const ctxUses = contextUses(node, undefined, true)
  for (const member of node.members) {
    if (ts.isPropertyDeclaration(member) && hasModifier(member, ts.SyntaxKind.StaticKeyword) && ts.isIdentifier(member.name)) {
      if (member.name.text === 'Config') config = resolver.typed(sf, member.type, member.initializer) ? 'typed' : 'untyped'
      if (member.name.text === 'inject' && member.initializer !== undefined) inject = resolver.inject(sf, member.initializer)
    }
    if (ts.isConstructorDeclaration(member) && member.body !== undefined) {
      takesConfig = member.parameters.length > 1 || member.parameters.some(parameter => parameter.dotDotDotToken !== undefined)
      ctxUses.push(...contextUses(member.body, firstParameter(member), false))
      const visit = (child: ts.Node): void => {
        if (ts.isCallExpression(child) && child.expression.kind === ts.SyntaxKind.SuperKeyword) {
          const key = child.arguments[1]
          serviceKey = key === undefined ? null : resolver.string(sf, key) ?? null
        }
        ts.forEachChild(child, visit)
      }
      visit(member.body)
    }
  }
  if (config === 'absent' && !takesConfig) config = 'not-taken'
  return { shape: 'service', file: sf.fileName, name: undefined, config, inject, serviceKey, ctxUses }
}

interface Constant {
  readonly sf: ts.SourceFile
  readonly node: ts.VariableDeclaration
}

function readFunction(resolver: Resolver, sf: ts.SourceFile): EntryFacts {
  // `undefined`: not exported. `null`: exported, but not as a constant.
  const constant = (name: string): Constant | null | undefined => {
    const binding = resolver.exported(sf, name)
    if (binding === undefined) return undefined
    const { node } = binding
    return ts.isVariableDeclaration(node) ? { sf: binding.sf, node } : null
  }
  const name = constant('name')
  const config = constant('Config')
  const inject = constant('inject')
  const nameInit = name?.node.initializer
  const injectInit = inject?.node.initializer
  const apply = resolver.exported(sf, 'apply')?.node
  const body = apply !== undefined && ts.isVariableDeclaration(apply) && apply.initializer !== undefined ? unwrap(apply.initializer) : apply
  const ctxUses = body !== undefined && ts.isFunctionLike(body) ? contextUses(body, firstParameter(body), false) : []
  return {
    shape: 'function',
    file: sf.fileName,
    name: name === undefined ? undefined : name === null || nameInit === undefined ? null : resolver.string(name.sf, nameInit) ?? null,
    config: config === undefined ? 'absent' : config !== null && resolver.typed(config.sf, config.node.type, config.node.initializer) ? 'typed' : 'untyped',
    inject: inject === undefined ? ABSENT : inject === null || injectInit === undefined ? UNREADABLE : resolver.inject(inject.sf, injectInit),
    serviceKey: undefined,
    ctxUses,
  }
}

/**
 * Read the plugin a module exports.
 * @param sf - the entry module, parsed by {@link parseSource}.
 * @param load - resolves the package's other modules, so that re-exports and imported constants can be followed.
 */
export function readEntry(sf: ts.SourceFile, load: ModuleLoader = () => undefined): EntryFacts {
  const resolver = new Resolver(load)
  const unknown: EntryFacts = { shape: 'unknown', file: sf.fileName, name: undefined, config: 'absent', inject: ABSENT, serviceKey: undefined, ctxUses: [] }
  if (hasDefaultExport(sf)) {
    const binding = resolver.exported(sf, 'default')
    return binding !== undefined && ts.isClassDeclaration(binding.node) && extendsService(binding.node) ? readService(resolver, binding.sf, binding.node) : unknown
  }
  return resolver.exported(sf, 'apply') === undefined ? unknown : readFunction(resolver, sf)
}

function ctxName(node: ts.Expression): string | undefined {
  // `ctx.x` or `this.ctx.x`: the receiver's last identifier must be `ctx`.
  if (!ts.isPropertyAccessExpression(node)) return undefined
  const receiver = node.expression
  const isCtx = (ts.isIdentifier(receiver) && receiver.text === 'ctx') ||
    (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'ctx' && receiver.expression.kind === ts.SyntaxKind.ThisKeyword)
  return isCtx ? node.name.text : undefined
}

/** A `return` of a function directly in `body`, not inside a nested function. */
function returnsFunction(body: ts.ConciseBody | undefined): boolean {
  if (body === undefined) return false
  if (!ts.isBlock(body)) {
    const value = unwrap(body)
    return ts.isArrowFunction(value) || ts.isFunctionExpression(value)
  }
  let found = false
  const visit = (node: ts.Node): void => {
    if (found || ts.isFunctionLike(node)) return
    if (ts.isReturnStatement(node) && node.expression !== undefined) {
      const value = unwrap(node.expression)
      found = ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isIdentifier(value)
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(body, visit)
  return found
}

/** `apply` or `[Service.init]`, whose returned function Cordis 4.1 runs when the plugin is disposed. */
function releasesOnDispose(node: ts.Node): boolean {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'apply') return returnsFunction(node.body)
  if (ts.isMethodDeclaration(node) && node.name.getText() === '[Service.init]') return returnsFunction(node.body)
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'apply' && node.initializer !== undefined) {
    const value = unwrap(node.initializer)
    return (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) && returnsFunction(value.body)
  }
  return false
}

/** Read what one source file imports, uses from the context, acquires and releases. */
export function readFile(sf: ts.SourceFile): FileFacts {
  const file = sf.fileName
  const imports: (Line & { specifier: string })[] = []
  const ctxUses: (Line & { name: string })[] = []
  const resources: (Line & { call: string })[] = []
  const disposeListeners: Line[] = []
  const commands: (Line & { name: string })[] = []
  const contextKeys: string[] = []
  const provided: string[] = []
  let owns = false
  const at = (node: ts.Node): Line => ({ file, line: lineOf(node) })
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push({ ...at(node), specifier: node.moduleSpecifier.text })
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const specifier = literalText(node.moduleReference.expression)
      if (specifier !== undefined) imports.push({ ...at(node), specifier })
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const arg = node.arguments[0]
      const first = arg === undefined ? undefined : literalText(arg)
      if ((callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) && first !== undefined) {
        imports.push({ ...at(node), specifier: first })
      }
      if (ts.isIdentifier(callee) && RESOURCE_CALLS.has(callee.text)) resources.push({ ...at(node), call: callee.text })
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text
        const onCtx = ctxName(callee)
        if (RESOURCE_METHODS.has(method) && onCtx === undefined) resources.push({ ...at(node), call: method })
        if (ts.isIdentifier(callee.expression) && callee.expression.text === 'process' && (method === 'on' || method === 'once')) {
          resources.push({ ...at(node), call: `process.${method}` })
        }
        if (onCtx === 'effect') owns = true
        if ((onCtx === 'on' || onCtx === 'once') && first === 'dispose') disposeListeners.push(at(node))
        if (onCtx === 'provide' && first !== undefined) provided.push(first)
        if (method === 'register' && /(?:^|\.)commands$/u.test(callee.expression.getText())) {
          if (arg !== undefined && ts.isObjectLiteralExpression(arg)) {
            for (const member of arg.properties) {
              const name = ts.isPropertyAssignment(member) && member.name.getText() === 'name' ? literalText(member.initializer) : undefined
              if (name !== undefined) commands.push({ ...at(node), name })
            }
          }
        }
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const used = ctxName(node)
      if (used !== undefined) ctxUses.push({ ...at(node), name: used })
    }
    if (releasesOnDispose(node)) owns = true
    if ((ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) && node.name.getText().includes('Symbol.dispose')) owns = true
    if (ts.isModuleDeclaration(node) && node.name.text === '@deepseek-ai/cordis' && node.body !== undefined && ts.isModuleBlock(node.body)) {
      for (const inner of node.body.statements) {
        if (!ts.isInterfaceDeclaration(inner) || inner.name.text !== 'Context') continue
        for (const member of inner.members) {
          if (ts.isPropertySignature(member) && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) contextKeys.push(member.name.text)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { file, imports, ctxUses, resources, owns, disposeListeners, commands, contextKeys, provided }
}
