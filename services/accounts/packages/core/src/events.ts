// RestoreEvent emitter. Every event is checked against the frozen contract before it leaves.
import { RestoreEvent } from '@cordis-accounts/contracts';

export type EventSink = (e: RestoreEvent) => void;

type Distribute<T> = T extends unknown ? Omit<T, 'at'> : never;
export type RestoreEventInput = Distribute<RestoreEvent>;

export interface Emitter {
  events: RestoreEvent[];
  emit(e: RestoreEventInput): RestoreEvent;
}

export function createEmitter(onEvent?: EventSink, now: () => Date = () => new Date()): Emitter {
  const events: RestoreEvent[] = [];
  return {
    events,
    emit(e) {
      const ev = RestoreEvent.parse({ ...e, at: now().toISOString() });
      events.push(ev);
      onEvent?.(ev);
      return ev;
    },
  };
}
