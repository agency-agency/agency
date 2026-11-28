// Spec fixture: a plugin whose apply rejects with the orchestrator row's own FloorConfigError, so the spec that boots it holds
// both ends of the configuration-error contract: the floor's mark and the launcher's exit 78.
import type { Context } from '@deepseek-ai/cordis'
import { FloorConfigError } from '../../../../floor/src/floor-config.ts'

export const name = 'fixture-config-error'

export function apply(_ctx: Context) {
  throw new FloorConfigError('fixture config refused on purpose')
}
