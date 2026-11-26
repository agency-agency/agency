// The tokens a worker's transcript says its model responses used (N4): the floor charges a workflow node's Ticket the output
// tokens its worker reported, so a run's `budget` can be reached. Pure: journal changes in, one sum out.
import type { JournalChange, JournalDecoder, JournalEvent } from './journal-contract.ts'

/** Tokens summed over a transcript's model responses, in the floor's `TokenUsage` shape (`@factory-floor/store`). */
export interface TranscriptUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
/** The first count among `keys` (each harness spells its usage its own way), else undefined. */
const first = (usage: { [key: string]: number }, keys: readonly string[]): number | undefined => {
  for (const key of keys) if (count(usage[key])) return usage[key]
  return undefined
}
/** Claude (snake case), the floor's own camel case, opencode's `tokens`, the OpenAI-style names. */
const OUTPUT = ['output_tokens', 'outputTokens', 'output', 'completion_tokens'] as const
const INPUT = ['input_tokens', 'inputTokens', 'input', 'prompt_tokens'] as const
const CACHE_READ = ['cache_read_input_tokens', 'cacheReadTokens', 'cached_input_tokens'] as const
const CACHE_WRITE = ['cache_creation_input_tokens', 'cacheWriteTokens'] as const

/**
 * The usage of every settled `assistant/message` among `changes`, each event counted once by its id: a `replace` (a /clear
 * starts the history over) re-lists events, but never takes back tokens that were spent. A message without an output count
 * is left out; undefined when none had one. An optional cache bucket stays only when every counted message reports it, so a
 * sum never passes for a total it is not.
 */
export function usageOfChanges(changes: readonly JournalChange[]): TranscriptUsage | undefined {
  const messages = new Map<string, JournalEvent>()
  const take = (event: JournalEvent): void => { if (event.type === 'assistant/message') messages.set(event.id, event) }
  for (const change of changes) {
    if (change.kind === 'replace' || change.kind === 'append' || change.kind === 'prepend') {
      for (const entry of change.entries) if (entry.type === 'event') take(entry.event)
    } else if (change.entry) take(change.entry.event)
  }
  return usageOfEvents([...messages.values()])
}

/** As `usageOfChanges`, over events already settled and deduplicated. */
export function usageOfEvents(events: readonly JournalEvent[]): TranscriptUsage | undefined {
  let sum: TranscriptUsage | undefined
  let reads = true, writes = true
  for (const event of events) {
    if (event.type !== 'assistant/message' || !event.data.usage) continue
    const usage = event.data.usage
    const output = first(usage, OUTPUT)
    if (output === undefined) continue
    const read = first(usage, CACHE_READ), write = first(usage, CACHE_WRITE)
    reads &&= read !== undefined
    writes &&= write !== undefined
    sum = {
      inputTokens: (sum?.inputTokens ?? 0) + (first(usage, INPUT) ?? 0),
      outputTokens: (sum?.outputTokens ?? 0) + output,
      cacheReadTokens: (sum?.cacheReadTokens ?? 0) + (read ?? 0),
      cacheWriteTokens: (sum?.cacheWriteTokens ?? 0) + (write ?? 0),
    }
  }
  if (!sum) return undefined
  const { cacheReadTokens, cacheWriteTokens, ...required } = sum
  return { ...required, ...reads && { cacheReadTokens }, ...writes && { cacheWriteTokens } }
}

/** Decodes a whole transcript with a fresh decoder and returns its usage (`usageOfChanges`). */
export function transcriptUsage(decoder: JournalDecoder<unknown>, bytes: Uint8Array): TranscriptUsage | undefined {
  return usageOfChanges([...decoder.feed(bytes), ...decoder.finish()])
}
