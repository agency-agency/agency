// Spec fixture: a function plugin that injects `slow`, so it stays pending while the slow row waits.
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-needs-slow'
export const inject = ['slow']

export function apply(_ctx: Context) {}
