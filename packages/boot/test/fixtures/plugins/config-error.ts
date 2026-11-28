// Spec fixture: a plugin whose apply rejects with an error that names its own exit code, as the orchestrator row's FloorConfigError does.
import type { Context } from '@deepseek-ai/cordis'

export const name = 'fixture-config-error'

export function apply(_ctx: Context) {
  throw Object.assign(new Error('fixture config refused on purpose'), { exitCode: 78 })
}
