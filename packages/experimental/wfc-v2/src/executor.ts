/**
 * `ctx.wfcV2Executor`: where an admitted agent call runs. It stands for the floor's executor (an hc terminal per call
 * in production); here it runs the call on the `Backend` its config names, so the harness can hand it the fake one.
 */
import { Service, type Context } from "@deepseek-ai/cordis";
import type { AgentCall, AgentOutcome, Backend } from "@factory-floor/workflow";

export interface WfcV2ExecutorConfig {
  readonly backend: Backend;
}

export class WfcV2Executor extends Service {
  readonly config: WfcV2ExecutorConfig;

  constructor(ctx: Context, config: WfcV2ExecutorConfig) {
    super(ctx, "wfcV2Executor");
    this.config = config;
  }

  /** Run one admitted call to its outcome. A backend never throws: a failure is `{ error }`. */
  launch(call: AgentCall): Promise<AgentOutcome> {
    return this.config.backend.run(call);
  }
}
