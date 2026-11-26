/**
 * The journal as a projection of a run's events: a plugin that listens to the four line-producing events of one run
 * and appends each one's `projectLine` to a sink. Its listeners go away with its fiber. Any number of other
 * projections (a UI, metrics, the store's event log) can listen to the same events.
 */
import type { Context } from "@deepseek-ai/cordis";
import type { WfcJournalSink } from "@factory-floor/wfc-harness";
import { projectLine, type V3Event } from "./events.ts";

export interface JournalProjectionConfig {
  readonly run: string;
  readonly sink: WfcJournalSink;
}

export const JournalProjection = {
  name: "wfc-v3-journal",
  apply(ctx: Context, config: JournalProjectionConfig): void {
    const write = (e: V3Event) => {
      if (e.run !== config.run) return;
      const line = projectLine(e);
      if (line !== undefined) config.sink.append(line);
    };
    ctx.on("wfc-v3/started", write);
    ctx.on("wfc-v3/node-admit", write);
    ctx.on("wfc-v3/node-result", write);
    ctx.on("wfc-v3/node-failed", write);
  },
};
