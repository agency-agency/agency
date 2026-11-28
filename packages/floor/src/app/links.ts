// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/links.ts
// Changed: a link is the URL the Source recorded (no chat link lookup); no candidate card (no brain); imports re-pointed.
/** Source message links. */
import type { Trigger } from '@factory-floor/core'
import type { SourceRegistry } from '../sources/registry.ts'
import type { Store } from '@factory-floor/store'

/** A trigger's external message URL, when its Source recorded one. */
export function sourceLink(trigger: Trigger): { source_url?: string } {
  return trigger.url ? { source_url: trigger.url } : {}
}

export function repliedTo({ store, sources }: { store: Pick<Store, 'triggers'>; sources: Pick<SourceRegistry, 'repliesTo'> },
  trigger: Trigger): Trigger | undefined {
  const parent = sources.repliesTo(trigger)
  return parent === undefined ? undefined : store.triggers.get(parent)
}
