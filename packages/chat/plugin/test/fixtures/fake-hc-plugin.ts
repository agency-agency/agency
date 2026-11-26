// Spec fixture: the `hc` service as a row, without a core. A function plugin (named exports, no default) that provides
// a FakeHcService whose snapshot holds one live terminal, `w1` at `t1`.
import type { Context } from '@deepseek-ai/cordis'
import { FakeHcService, terminal } from './fake-hc.ts'

export const name = 'fixture-fake-hc'

export function apply(ctx: Context): void {
  ctx.provide('hc', new FakeHcService([terminal('t1', 'w1')]))
}
