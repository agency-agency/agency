/**
 * The three Cordis plugins a V1 run is made of. They hold no state: each one hands its fiber's ctx (or its lifecycle)
 * back to the host through the callbacks in its config, so the run's state lives in one place (host.ts).
 *
 *   RunNode    one per run, under the caller's ctx. Disposing it cancels the run.
 *   GroupNode  one per combinator item (a lane prefix such as "/1:2") and one per nested workflow() child script.
 *   AgentNode  one per agent() call that is not a resume hit, under the group of the lane it was invoked in.
 *
 * Every apply is synchronous. Measured (Cordis 4.1.0): disposing a fiber whose async apply is still pending waits for
 * that apply, so an AgentNode that awaited its backend call could not be cancelled. It starts the call instead, and
 * its effect's cleanup is the cancellation.
 */
import type { Context } from "@deepseek-ai/cordis";

export interface RunNodeConfig {
  /** Hands the run fiber's ctx to the host. */
  readonly bind: (ctx: Context) => void;
  /** The run fiber is being disposed: the run is cancelled. */
  readonly disposed: () => void;
}

export const RunNode = {
  name: "wfc-v1-run",
  apply(ctx: Context, config: RunNodeConfig): void {
    ctx.effect(() => () => config.disposed(), "wfc-v1 run");
    config.bind(ctx);
  },
};

export interface GroupNodeConfig {
  /** The lane prefix ("/1:2", "/1:0/3:1") or `workflow:<ref>#<n>` for a nested child script. */
  readonly path: string;
  readonly bind: (ctx: Context) => void;
}

export const GroupNode = {
  name: "wfc-v1-group",
  apply(ctx: Context, config: GroupNodeConfig): void {
    config.bind(ctx);
  },
};

export interface AgentNodeConfig {
  /** `<group path>#<invocation index>`. */
  readonly path: string;
  /** Starts the call. It must not throw, and its promise is not awaited here. */
  readonly start: () => void;
  /** Cancels the call if it has not settled; a no-op once it has. */
  readonly cancel: () => void;
}

export const AgentNode = {
  name: "wfc-v1-agent",
  apply(ctx: Context, config: AgentNodeConfig): void {
    ctx.effect(() => () => config.cancel(), `wfc-v1 agent ${config.path}`);
    config.start();
  },
};
