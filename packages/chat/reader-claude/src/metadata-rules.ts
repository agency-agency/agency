// Derived from devswha/ovis@741a7f1d (MIT), server/conversation-metadata.ts
// Port: the Claude branch only (claudeCommandSetting, claudeSetting, the permission mode); CLAUDE_FAMILY and VERSION
// are copied from Ovis server/start-screen.ts. Context-window figures were left out.
import { localCommandStreams } from './claude-rules.ts'

type Row = Record<string, unknown>
const record = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
/** A setting's value as Claude writes it, or null for none or for a placeholder such as `<synthetic>`. */
export const label = (value: unknown): string | null => typeof value === 'string' && value.trim() && !value.startsWith('<') ? value.trim() : null

const CLAUDE_FAMILY = 'opus|sonnet|haiku|fable|mythos'
const VERSION = '[1-9]\\d?'
// Claude Code's /model answer names the model by its display name: in backticks (2.1.3xx), or bare before
// "and saved" / "for this session" in older versions (bold ones lose the bold to the strip)
const CLAUDE_MODEL_SET = /^Set model to (?:`([^`]+)`|(.+?)(?= and saved | for this session|$))/u
const CLAUDE_MODEL_NAME = new RegExp(`^(${CLAUDE_FAMILY}) (${VERSION})(?:\\.(0|${VERSION}))?(?: \\(1M context\\))?(?: \\(default\\))?$`, 'iu')
const CLAUDE_EFFORT = '(low|medium|high|xhigh|max)'
const CLAUDE_EFFORT_SET = new RegExp(`^Set effort level to ${CLAUDE_EFFORT}(?= |$)`, 'u')
const CLAUDE_MODEL_EFFORT = new RegExp(` with \`${CLAUDE_EFFORT}\` effort$`, 'u')

/**
 * What a Claude Code /model or /effort answer set. Only the command's own record counts: a `local_command` system
 * row, or a user row that is the whole output and was not typed (a prompt carries `origin` or `permissionMode`).
 */
export function claudeCommandSetting(entry: Row): { model: string | null; effort: string | null } {
  const none = { model: null, effort: null }
  if (entry.isSidechain === true) return none
  const local = entry.type === 'system' && entry.subtype === 'local_command'
  const answer = entry.type === 'user' && entry.isMeta !== true && !('origin' in entry) && !('permissionMode' in entry)
  if (!local && !answer) return none
  const said = localCommandStreams(local ? entry.content : record(entry.message).content)?.stdout.trim().split('\n')[0]
  if (!said) return none
  const command = label(record(entry.commandRun).command)
  const set = CLAUDE_MODEL_SET.exec(said)
  if (set && (command === null || command === 'model')) {
    const name = CLAUDE_MODEL_NAME.exec(set[1] ?? set[2] ?? '')
    if (!name) return none
    return {
      model: `claude-${(name[1] as string).toLowerCase()}-${name[2]}${name[3] === undefined ? '' : `-${name[3]}`}`,
      effort: CLAUDE_MODEL_EFFORT.exec(said)?.[1] ?? null,
    }
  }
  const effort = CLAUDE_EFFORT_SET.exec(said)
  return effort && (command === null || command === 'effort') ? { model: null, effort: effort[1] as string } : none
}

/**
 * The settings one Claude record states: an answer names the model it ran at (and its effort when it records one),
 * a /model or /effort answer what it set, and a prompt or a `permission-mode` row the permission mode.
 * Subagent rows state nothing of the main session.
 */
export function claudeSettings(value: unknown): { model?: string; reasoning_effort?: string | null; permission_mode?: string } {
  const entry = record(value)
  const set: { model?: string; reasoning_effort?: string | null; permission_mode?: string } = {}
  if (entry.isSidechain === true) return set
  const model = entry.type === 'assistant' ? label(record(entry.message).model) : null
  if (model) set.model = model
  if (entry.type === 'assistant' && 'effort' in entry) set.reasoning_effort = label(entry.effort)
  const command = claudeCommandSetting(entry)
  if (command.model) set.model = command.model
  if (command.effort) set.reasoning_effort = command.effort
  const mode = entry.type === 'user' || entry.type === 'permission-mode' ? label(entry.permissionMode) : null
  if (mode) set.permission_mode = mode
  return set
}
