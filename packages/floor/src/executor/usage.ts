// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/executor/dshd.ts
// Changed: only `usageValue` (exported) and `addUsage`, moved out of the dshd executor; `TokenUsage` is the Store's type.
import type { TokenUsage } from '@factory-floor/store'

/** Tokens a worker's model calls used; the Store keeps it on an Assignment's binding, so its type is the Store's. */
export type { TokenUsage }
const BUCKETS = ['totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const
const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
/** A usage record read from untrusted JSON, or undefined when its two required buckets are missing or invalid. */
export const usageValue = (value: unknown): TokenUsage | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const usage = value as Record<string, unknown>
  if (!count(usage.inputTokens) || !count(usage.outputTokens)) return undefined
  const buckets = BUCKETS.flatMap(bucket => count(usage[bucket]) ? [[bucket, usage[bucket]] as const] : [])
  return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, ...Object.fromEntries(buckets) }
}
/**
 * Adds two usages as a step's attempts are added: an optional bucket stays only when both report it, so a sum never passes
 * for a total it is not.
 */
export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const buckets = BUCKETS.flatMap(bucket => a[bucket] !== undefined && b[bucket] !== undefined ? [[bucket, a[bucket] + b[bucket]] as const] : [])
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, ...Object.fromEntries(buckets) }
}
