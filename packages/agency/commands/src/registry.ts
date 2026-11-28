// Concept from deepseek-ai/deepseek-harness@4b399c3 packages/interaction/commands/src/index.ts (definition, normalizeDefinition, register returning its disposer); no code taken, LINEAGE.md row mode concept
// Changed: Stripped to a plain Service with flat Map registry, no scoped layers, no sessions, no attachments; added role gate, param validation, error mappers, and built-in commands.
import { Service, type Context } from '@deepseek-ai/cordis'
import {
  COMMAND_NAME,
  CommandError,
  type Caller,
  type CommandCall,
  type CommandDescriptor,
  type CommandSpec,
  type ParamSpec,
  type TableResult,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    commands: Commands
  }
}

/** The JSON-RPC code for a method that does not exist. */
const METHOD_NOT_FOUND = -32601

const VALID_PARAM_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'json'])

/** Validate and deep-freeze a spec into a CommandDescriptor (no handler). */
function normalizeSpec(spec: CommandSpec): { descriptor: CommandDescriptor; handler: CommandSpec['handler'] } {
  if (!COMMAND_NAME.test(spec.name)) {
    throw new CommandError('invalid_params', `command name "${spec.name}" must match ${String(COMMAND_NAME)}`)
  }
  if (typeof spec.summary !== 'string' || spec.summary.trim().length === 0) {
    throw new CommandError('invalid_params', `command "${spec.name}" summary must be a non-empty string`)
  }
  if (typeof spec.handler !== 'function') {
    throw new CommandError('invalid_params', `command "${spec.name}" handler must be a function`)
  }

  // Validate params
  const rawParams = spec.params ?? {}
  if (rawParams === null || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    throw new CommandError('invalid_params', `command "${spec.name}" params must be an object`)
  }
  const frozenParams: Record<string, ParamSpec> = {}
  for (const [key, param] of Object.entries(rawParams)) {
    if (param === null || typeof param !== 'object') {
      throw new CommandError('invalid_params', `command "${spec.name}" param "${key}" must be an object`)
    }
    if (!VALID_PARAM_TYPES.has(param.type)) {
      throw new CommandError('invalid_params', `command "${spec.name}" param "${key}" has invalid type "${param.type}"`)
    }
    if (typeof param.description !== 'string' || param.description.trim().length === 0) {
      throw new CommandError('invalid_params', `command "${spec.name}" param "${key}" description must be a non-empty string`)
    }
    if (param.short !== undefined) {
      if (typeof param.short !== 'string' || param.short.length !== 1 || !/^[a-zA-Z]$/.test(param.short)) {
        throw new CommandError('invalid_params', `command "${spec.name}" param "${key}" short must be a single letter`)
      }
    }
    if (param.nullable !== undefined && typeof param.nullable !== 'boolean') {
      throw new CommandError('invalid_params', `command "${spec.name}" param "${key}" nullable must be a boolean`)
    }
    frozenParams[key] = Object.freeze({ ...param })
  }

  // Validate roles
  let roles: readonly string[]
  if (spec.roles !== undefined) {
    if (!Array.isArray(spec.roles) || spec.roles.length === 0) {
      throw new CommandError('invalid_params', `command "${spec.name}" roles must be a non-empty array`)
    }
    for (const role of spec.roles) {
      if (typeof role !== 'string' || role.trim().length === 0) {
        throw new CommandError('invalid_params', `command "${spec.name}" roles must contain non-empty strings`)
      }
    }
    roles = Object.freeze([...spec.roles])
  } else {
    roles = Object.freeze(['person'])
  }

  const descriptor: CommandDescriptor = Object.freeze({
    name: spec.name,
    summary: spec.summary,
    params: Object.freeze(frozenParams),
    roles,
    stream: Boolean(spec.stream),
  })

  return { descriptor, handler: spec.handler }
}

/** Check a single value against its param type. */
function checkParamType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'json': return isJsonCompatible(value)
    default: return false
  }
}

/** JSON-compatible: strings, finite numbers, booleans, `null`, and arrays and plain objects made of those, without cycles. */
function isJsonCompatible(value: unknown, ancestors: Set<object> = new Set()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object' || ancestors.has(value)) return false // undefined, functions, symbols, bigints, cycles
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== null && proto !== Object.prototype) return false
  ancestors.add(value)
  try {
    return Object.values(value).every(item => isJsonCompatible(item, ancestors))
  } finally {
    ancestors.delete(value)
  }
}

/** Validate call params against a descriptor's param specs. */
function validateParams(name: string, params: Record<string, unknown>, paramSpecs: Readonly<Record<string, ParamSpec>>): void {
  // Reject unknown keys
  for (const key of Object.keys(params)) {
    if (!(key in paramSpecs)) {
      throw new CommandError('invalid_params', `command "${name}": unknown parameter "${key}"`)
    }
  }

  for (const [key, spec] of Object.entries(paramSpecs)) {
    const value = params[key]

    // Required check
    if (spec.required && value === undefined) {
      throw new CommandError('invalid_params', `command "${name}": missing required parameter "${key}"`)
    }

    // Skip type check if value is undefined (optional and absent), or null where the parameter allows it
    if (value === undefined || (value === null && spec.nullable)) continue

    if (spec.many) {
      if (!Array.isArray(value)) {
        throw new CommandError('invalid_params', `command "${name}": parameter "${key}" must be an array`)
      }
      for (let i = 0; i < value.length; i++) {
        if (!checkParamType(value[i], spec.type)) {
          throw new CommandError('invalid_params', `command "${name}": parameter "${key}[${i}]" must be of type ${spec.type}`)
        }
      }
    } else {
      if (!checkParamType(value, spec.type)) {
        throw new CommandError('invalid_params', `command "${name}": parameter "${key}" must be of type ${spec.type}`)
      }
    }
  }
}

interface Registration {
  descriptor: CommandDescriptor
  handler: CommandSpec['handler']
}

export default class Commands extends Service {
  private readonly registrations = new Map<string, Registration>()
  private readonly mappers: Array<(error: unknown) => CommandError | undefined> = []

  constructor(ctx: Context) {
    super(ctx, 'commands')
    this.registerBuiltins()
  }

  /**
   * Register a command for the lifetime of the calling plugin: its row leaves the table when that plugin is disposed (as
   * `this.ctx` is the caller's Context when `ctx.commands` is reached from a plugin), and the plugin keeps no disposer.
   * @returns idempotent disposer that removes only this exact registration, earlier than the plugin's disposal.
   */
  register(spec: CommandSpec): () => void {
    const { descriptor, handler } = normalizeSpec(spec)
    if (this.registrations.has(descriptor.name)) {
      throw new CommandError('conflict', `command "${descriptor.name}" is already registered`)
    }
    const registration: Registration = { descriptor, handler }
    return this.ctx.effect(() => {
      this.registrations.set(descriptor.name, registration)
      return () => {
        // Only remove if this exact registration is still the current one
        if (this.registrations.get(descriptor.name) === registration) this.registrations.delete(descriptor.name)
      }
    }, `commands.register(${descriptor.name})`) as () => void
  }

  /**
   * Register an error mapper for the lifetime of the calling plugin. Returns an idempotent disposer.
   */
  mapError(mapper: (error: unknown) => CommandError | undefined): () => void {
    return this.ctx.effect(() => {
      this.mappers.push(mapper)
      return () => {
        const index = this.mappers.indexOf(mapper)
        if (index !== -1) this.mappers.splice(index, 1)
      }
    }, 'commands.mapError()') as () => void
  }

  /**
   * List command descriptors, sorted by name.
   * When caller is provided, filters by role.
   */
  list(caller?: Caller): readonly CommandDescriptor[] {
    const descriptors = [...this.registrations.values()].map(r => r.descriptor)
    const filtered = caller
      ? descriptors.filter(d => d.roles.includes('*') || d.roles.includes(caller.role))
      : descriptors
    return filtered.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  /** Whether a command with the given name is registered. */
  has(name: string): boolean {
    return this.registrations.has(name)
  }

  /**
   * Dispatch a command call.
   */
  async dispatch(name: string, params: Record<string, unknown> | undefined, call: CommandCall): Promise<unknown> {
    const registration = this.registrations.get(name)
    if (!registration) {
      throw new CommandError('not_found', `unknown command "${name}"`, { rpcCode: METHOD_NOT_FOUND, hint: 'commands ls lists the commands your role may call' })
    }

    // Role gate
    const { descriptor, handler } = registration
    if (!descriptor.roles.includes('*') && !descriptor.roles.includes(call.caller.role)) {
      throw new CommandError('forbidden', `command "${name}" requires role ${descriptor.roles.join(' or ')}; caller is ${typeof call.caller.label === 'string' ? call.caller.label : call.caller.role}`)
    }

    // Validate params: only `undefined` becomes `{}`; `null` and anything else must be a plain object
    let resolvedParams: Record<string, unknown>
    if (params === undefined) {
      resolvedParams = {}
    } else if (typeof params !== 'object' || params === null || Array.isArray(params)) {
      throw new CommandError('invalid_params', `command "${name}": params must be a plain object`)
    } else {
      resolvedParams = params
    }
    const proto = Object.getPrototypeOf(resolvedParams)
    if (proto !== null && proto !== Object.prototype) {
      throw new CommandError('invalid_params', `command "${name}": params must be a plain object`)
    }
    validateParams(name, resolvedParams, descriptor.params)

    // Run handler
    try {
      return await handler(resolvedParams, call)
    } catch (error: unknown) {
      if (error instanceof CommandError) throw error
      // Try mappers in registration order
      for (const mapper of this.mappers) {
        const mapped = mapper(error)
        if (mapped instanceof CommandError) throw mapped
      }
      throw error
    }
  }

  private registerBuiltins(): void {
    this.register({
      name: 'commands.ls',
      summary: 'List available commands.',
      roles: ['*'],
      handler: (_params, call): TableResult => {
        const visible = this.list(call.caller)
        return {
          columns: ['name', 'summary', 'roles'],
          rows: visible.map(desc => [desc.name, desc.summary, desc.roles.join(', ')]),
        }
      },
    })

    this.register({
      name: 'commands.schema',
      summary: 'Describe available commands.',
      roles: ['*'],
      handler: (_params, call) => {
        return { version: 1, commands: this.list(call.caller) }
      },
    })
  }
}
