import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DomainEvent, EventSink } from '@cordis-accounts/domain';

/** Local evidence sink: the domain's event shape contains opaque ids, never auth credentials. */
export function jsonlEventSink(path: string): EventSink {
  let tail: Promise<void> = Promise.resolve();
  return {
    emit(event: DomainEvent) {
      tail = tail.then(async () => {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await appendFile(path, JSON.stringify(event) + '\n', { mode: 0o600 });
      });
      return tail;
    },
  };
}
