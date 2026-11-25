import type { Context, Plugin } from '@deepseek-ai/cordis'
import type { JournalPluginConfig } from './types.ts'

export const name = 'wfc-journal'
export const inject = ['wfc'] as const
export const Config = undefined

/** Attach Cordis event listeners that serialize workflow step traffic into `journal`. */
export function apply(ctx: Context, config: JournalPluginConfig): void {
  ctx.on('wfc/launched', () => {
    config.journal.append({ type: 'launched' })
  })
  ctx.on('wfc/resumed', () => {
    config.journal.append({ type: 'resumed' })
  })
  ctx.on('wfc/started', (ev) => {
    config.journal.append({
      type: 'started',
      key: ev.key,
      agentId: ev.agentId,
      ...(ev.label !== undefined && { label: ev.label }),
      ...(ev.phase !== undefined && { phase: ev.phase }),
    })
  })
  ctx.on('wfc/result', (ev) => {
    config.journal.append({
      type: 'result',
      key: ev.key,
      agentId: ev.agentId,
      result: ev.result,
    })
  })
  ctx.on('wfc/failed', (ev) => {
    config.journal.append({
      type: 'failed',
      key: ev.key,
      agentId: ev.agentId,
      error: ev.error,
    })
  })
}

/** Cordis plugin object wrapping the module exports for `ctx.plugin(journalPlugin, ...)`. */
export const journalPlugin: Plugin.Object<JournalPluginConfig> = {
  name,
  inject,
  apply,
}
