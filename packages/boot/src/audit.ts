// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/boot/app-boot/src/index.ts
// Ported: inactiveEntries, auditStartupEntries and their diagnostics; required ids come from the bundles, an absent one fails.
import type { Context } from '@deepseek-ai/cordis'
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'

// Fiber states (cordis fiber.ts). FiberState is a `declare const enum`, not a runtime export of 4.1.0 (trap T1).
const FIBER_PENDING = 0
const FIBER_ACTIVE = 2
const FIBER_FAILED = 3
const FIBER_DISPOSED = 4
const FIBER_UNLOADING = 5

/** Why one enabled row is not active. */
export type InactiveOutcome =
  | { kind: 'failed'; error: unknown; phase?: string }
  | { kind: 'pending'; missing: string[] }
  | { kind: 'absent' }

/** One row the audit reports. */
export interface InactiveEntry {
  /** The Loader entry; absent for a required id that no layer inserts. */
  entry: Entry | undefined
  id: string
  /** The row's module name. */
  name: string
  outcome: InactiveOutcome
}

/** What {@link auditEntries} found once the tree settled. */
export interface AuditResult {
  /** Every enabled row that is not active, plus each required id absent from the tree. */
  inactive: InactiveEntry[]
  /** The subset of `inactive` that stops startup: required rows and the root Include. */
  fatal: Set<InactiveEntry>
  /** Required ids whose row is present but disabled: reported, never fatal. */
  disabledRequired: string[]
}

// An activation rejection the audit has read back from its fiber can also reach the process rejection handler.
// Keep those exact reasons visible through the next rejection checkpoint, so fail-loud can tell them apart.
const assembledRejections = new Map<unknown, number>()

/** True while `reason` is a rejection the running audit has already reported. */
export function isAssembledRejection(reason: unknown): boolean {
  return assembledRejections.has(reason)
}

async function observeRejectionCheckpoint(reasons: readonly unknown[]): Promise<void> {
  for (const reason of reasons) assembledRejections.set(reason, (assembledRejections.get(reason) ?? 0) + 1)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
  } finally {
    for (const reason of reasons) {
      const count = assembledRejections.get(reason)
      if (count === undefined || count === 1) assembledRejections.delete(reason)
      else assembledRejections.set(reason, count - 1)
    }
  }
}

/**
 * The reason a fiber's start failed, while it is already unloading. A failed start unloads at once, but the unload waits for
 * the dependents of whatever the row provided, and Cordis gives the reason through `await()` only when it ends: with a
 * sibling stuck in a long wait, that is not before the wait is over. The fiber keeps the reason on `_error` meanwhile.
 * @returns the reason, or `undefined` when the fiber is not unloading after a failed start.
 */
export function failedStart(fiber: Entry['fiber']): { error: unknown } | undefined {
  if (fiber?.state !== FIBER_UNLOADING) return undefined
  const error = (fiber as unknown as { _error?: unknown })._error
  return error === undefined ? undefined : { error }
}

/** The error importing an entry's module raises now (Node returns it from its cache for a module that failed). */
async function importFailure(entry: Entry): Promise<unknown> {
  try {
    await entry.parent.tree.import(entry.options.name)
    return undefined
  } catch (error) {
    return error
  }
}

function identify(entry: Entry): Pick<InactiveEntry, 'entry' | 'id' | 'name'> {
  return { entry, id: entry.options.id, name: entry.options.name }
}

/** Options for {@link auditEntries}. */
export interface AuditOptions {
  /** Row ids that must be active. */
  required: readonly string[]
  /** The root Include: it must be active, or the root config or a layer could not be applied. */
  bootstrap?: Entry | undefined
}

/**
 * Read every Loader entry once the tree has settled. Failed fibers are awaited to recover their rejection reason;
 * a row whose import failed (no fiber, or the disposed fiber of an earlier activation) reports the error a fresh
 * import raises; a pending row names the services it waits for. A throwing `disabled: !!js` expression is a
 * failure, not a disabled row (DSH failure matrix).
 */
export async function auditEntries(ctx: Context, options: AuditOptions): Promise<AuditResult> {
  const inactive: InactiveEntry[] = []
  const fatal = new Set<InactiveEntry>()
  const disabledRequired: string[] = []
  const rejectionReasons: unknown[] = []
  const required = new Set(options.required)
  const present = new Set<string>()
  const add = (failure: InactiveEntry): void => {
    inactive.push(failure)
    if (required.has(failure.id) || (failure.entry !== undefined && failure.entry === options.bootstrap)) fatal.add(failure)
  }
  for (const entry of ctx.loader.entries()) {
    present.add(entry.options.id)
    let disabled: boolean
    try {
      disabled = entry.disabled
    } catch (error) {
      add({ ...identify(entry), outcome: { kind: 'failed', error, phase: 'disabled expression failed' } })
      continue
    }
    if (disabled) {
      if (required.has(entry.options.id)) disabledRequired.push(entry.options.id)
      continue
    }
    const fiber = entry.fiber
    if (fiber === undefined || fiber.state === FIBER_DISPOSED) {
      const error = await importFailure(entry)
      add({
        ...identify(entry),
        outcome: error === undefined
          ? { kind: 'failed', error: fiber === undefined ? 'failed to import' : `fiber state ${String(fiber.state)}` }
          : { kind: 'failed', error, phase: 'failed to import' },
      })
      continue
    }
    const state = fiber.state
    if (state === FIBER_ACTIVE) continue
    if (state === FIBER_FAILED) {
      try {
        await fiber.await()
        add({ ...identify(entry), outcome: { kind: 'failed', error: 'failed (no recorded reason)' } })
      } catch (error) {
        rejectionReasons.push(error)
        add({ ...identify(entry), outcome: { kind: 'failed', error } })
      }
      continue
    }
    const unloading = failedStart(fiber)
    if (unloading !== undefined) {
      rejectionReasons.push(unloading.error)
      add({ ...identify(entry), outcome: { kind: 'failed', error: unloading.error } })
      continue
    }
    if (state === FIBER_PENDING) {
      const missing = Object.keys(fiber.inject).filter(service => fiber.ctx.get(service) === undefined)
      add({ ...identify(entry), outcome: { kind: 'pending', missing } })
    } else {
      add({ ...identify(entry), outcome: { kind: 'failed', error: `fiber state ${String(state)}` } })
    }
  }
  for (const id of options.required) {
    if (!present.has(id)) add({ entry: undefined, id, name: '(no row)', outcome: { kind: 'absent' } })
  }
  if (rejectionReasons.length > 0) await observeRejectionCheckpoint(rejectionReasons)
  return { inactive, fatal, disabledRequired }
}

/**
 * The exit code `agency serve` ends a failed startup with. A required row that rejects with an error carrying a numeric
 * `exitCode` (itself, in its `cause` chain or in an `AggregateError`) asks for that code: the orchestrator row's
 * `FloorConfigError` is 78, which the unit does not restart. Any other failure exits 1.
 */
export function startExitCode(result: AuditResult): number {
  const seen = new Set<unknown>()
  const find = (value: unknown): number | undefined => {
    if (!(value instanceof Error) || seen.has(value)) return undefined
    seen.add(value)
    const code = (value as { exitCode?: unknown }).exitCode
    if (typeof code === 'number' && Number.isInteger(code) && code > 1 && code < 256) return code
    for (const inner of value instanceof AggregateError ? value.errors : []) { const found = find(inner); if (found !== undefined) return found }
    return find(value.cause)
  }
  for (const failure of result.fatal) {
    if (failure.outcome.kind !== 'failed') continue
    const code = find(failure.outcome.error)
    if (code !== undefined) return code
  }
  return 1
}

/** Render plugin stacks, nested causes and aggregate members once per error. */
export function formatActivationError(error: unknown, stacks = true): string {
  const details: string[] = []
  const seen = new Set<Error>()
  function visit(value: unknown): void {
    if (!(value instanceof Error)) {
      details.push(String(value))
      return
    }
    if (seen.has(value)) return
    seen.add(value)
    details.push(stacks ? value.stack ?? value.message : String(value))
    if (value.cause !== undefined) visit(value.cause)
    if (value instanceof AggregateError) value.errors.forEach(visit)
  }
  visit(error)
  return details.join('\n')
}

function outcomeDetail(outcome: InactiveOutcome, stacks: boolean): string {
  switch (outcome.kind) {
    case 'failed':
      return `${outcome.phase === undefined ? '' : `${outcome.phase}: `}${formatActivationError(outcome.error, stacks)}`
    case 'pending':
      return `pending (waiting for ${outcome.missing.length === 1 ? 'service' : 'services'}: ${outcome.missing.join(', ') || 'unknown'})`
    case 'absent':
      return 'required, but no layer inserts this row'
  }
}

/** One line per inactive row: `<id> (<name>): <why>`. Stack frames only when `stacks`. */
export function inactiveLine({ id, name, outcome }: InactiveEntry, stacks = false): string {
  return `${id} (${name}): ${outcomeDetail(outcome, stacks)}`
}

/**
 * The fatal startup diagnostic: a `start_failed` headline, then every inactive row (required ones marked), with
 * the original stacks of failed rows.
 */
export function startupDiagnostic(binName: string, result: AuditResult): string {
  const count = result.fatal.size
  const lines = [`${binName}: start_failed: ${String(count)} required ${count === 1 ? 'row' : 'rows'} did not activate`]
  for (const failure of result.inactive) {
    const label = `${failure.id}${result.fatal.has(failure) ? ' (required)' : ''}`
    lines.push(`  ${label} (${failure.name})`)
    lines.push(...outcomeDetail(failure.outcome, true).split('\n').map(line => `    ${line}`))
  }
  return `${lines.join('\n')}\n`
}

/** The non-fatal report: one warning line per inactive optional row and per disabled required row. */
export function activationWarnings(binName: string, result: AuditResult): string {
  const lines = result.inactive.map(failure => `${binName}: warning: row ${inactiveLine(failure)}`)
  for (const id of result.disabledRequired) lines.push(`${binName}: warning: required row ${id} is disabled`)
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}
