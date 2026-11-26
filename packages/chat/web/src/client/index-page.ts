// The index page /chat/ (plan P3 C13; L3 §12 P6 "the session index"): every worker with its shown status, unseen mark
// and blocked kind, the ones that want a person first. Pure, so the server's first paint, the DOM client
// (client/index.ts) and the specs share it. The stream is GET /chat/api/events (WorkersEvent).
import type { WorkerCard, WorkersEvent } from '@factory-floor/chat-model/api'

/**
 * Where a card goes: blocked (a person must answer), then a finished turn nobody read (done is unseen by definition:
 * it shows done only while turn > herdr.seen), then working, then idle; unknown and closed last.
 */
export function indexRank(card: WorkerCard): number {
  switch (card.status) {
    case 'blocked': return 0
    case 'done': return 1
    case 'working': return 2
    case 'idle': return card.unseen ? 1 : 3
    case 'unknown': return 4
    case 'closed': return 5
  }
  return 4
}

/** The index order: by rank, then by name (stable across updates, so rows move only when their rank changes). */
export function orderWorkers(cards: Iterable<WorkerCard>): WorkerCard[] {
  return [...cards].sort((a, b) => indexRank(a) - indexRank(b) || (a.worker < b.worker ? -1 : a.worker > b.worker ? 1 : 0))
}

/** The words after a worker's name: `blocked (permission) · claude · turn 3 · unseen · no transcript · <title>`. */
export function indexLine(card: WorkerCard): string {
  const bits: string[] = [card.status + (card.status === 'blocked' && card.blockedKind ? ` (${card.blockedKind})` : '')]
  if (card.harness) bits.push(card.harness)
  bits.push(`turn ${card.turn}`)
  if (card.unseen) bits.push('unseen')
  if (!card.bound) bits.push('no transcript')
  if (card.title) bits.push(card.title)
  return bits.join(' · ')
}

/** How many want a person: blocked plus unseen finishes (the tab title's count). */
export function attentionCount(cards: Iterable<WorkerCard>): number {
  let n = 0
  for (const card of cards) if (card.status === 'blocked' || card.unseen) n += 1
  return n
}

/** `3 workers · 1 blocked · 1 done` */
export function indexSummary(cards: readonly WorkerCard[]): string {
  const count = (status: WorkerCard['status']) => cards.filter((c) => c.status === status).length
  const bits = [`${cards.length} worker${cards.length === 1 ? '' : 's'}`]
  for (const status of ['blocked', 'done', 'working', 'idle'] as const) {
    const n = count(status)
    if (n > 0) bits.push(`${n} ${status}`)
  }
  return bits.join(' · ')
}

export interface IndexState {
  /** By worker name. */
  workers: Map<string, WorkerCard>
}

export function emptyIndex(): IndexState {
  return { workers: new Map() }
}

/** The index after one event: `workers` replaces the whole list, `worker` puts one card, `gone` drops one. */
export function applyIndexEvent(state: IndexState, event: WorkersEvent): IndexState {
  const workers = new Map(state.workers)
  switch (event.type) {
    case 'workers':
      workers.clear()
      for (const card of event.workers) workers.set(card.worker, card)
      break
    case 'worker':
      workers.set(event.worker.worker, event.worker)
      break
    case 'gone':
      workers.delete(event.worker)
      break
  }
  return { workers }
}

function isCard(value: unknown): value is WorkerCard {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v['worker'] === 'string' && typeof v['id'] === 'string' && typeof v['status'] === 'string' &&
    typeof v['turn'] === 'number' && typeof v['unseen'] === 'boolean' && typeof v['bound'] === 'boolean'
}

/** One SSE `data:` payload as a WorkersEvent; null for anything else (the page ignores it). */
export function parseIndexEvent(data: string): WorkersEvent | null {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (v['type'] === 'workers' && Array.isArray(v['workers']) && v['workers'].every(isCard)) {
    return { type: 'workers', workers: v['workers'] }
  }
  if (v['type'] === 'worker' && isCard(v['worker'])) return { type: 'worker', worker: v['worker'] }
  if (v['type'] === 'gone' && typeof v['worker'] === 'string') return { type: 'gone', worker: v['worker'] }
  return null
}
