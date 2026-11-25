// @factory-floor/chat-approvals: the approval hub, its hook relay (bin/approval-relay.mjs) and Claude Code's private
// per-launch --settings PermissionRequest hook (plan P3 C5). README.md says how the chat service uses it.
export {
  ApprovalHub,
  CARD_BODY_MAX,
  EVENT_MAX,
  GRACE_MS,
  HELD_MS,
  LAUNCHES_MAX,
  RELAY_PATH,
  SOCKET_PATH_MAX,
  heldBody,
  hubAddress,
  relayCommand,
  showable,
} from './hub.ts'
export type {
  ApprovalAdapter,
  ApprovalDecision,
  ApprovalDialog,
  ApprovalHubOptions,
  ApprovalRequest,
  ApprovalSource,
  CommandEvent,
  HeldApproval,
  ToldMode,
  TurnEvent,
} from './hub.ts'
export { CLAUDE_HOOK_MIN_VERSION, DENY_MESSAGE, MATCHER, TOLD_TIMEOUT_S, claudeApprovals } from './claude.ts'
export { settingsFile } from './settings-file.ts'
export { cachedVersionReader, meetsMinVersion, parseVersion, readVersion } from './version.ts'
export { ChatApprovals, toApprovalCard } from './approvals.ts'
export type { ChatApprovalsOptions, DecorateOptions } from './approvals.ts'
export { LINE_MAX, SEAL_LABEL, keyDigest, newNonce, preloaded, seal, unseal } from '../bin/approval-relay.mjs'
