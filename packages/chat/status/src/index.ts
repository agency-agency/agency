// @factory-floor/chat-status: status, turn, seen and alert policy for chat workers, derived only from OSC 7501 over hc
// events (plan P3 C4). Pure: no I/O. Feed StatusModel from any HcLike; apply markSeen's write through hc yourself.
// chat's word set over hc-client's attention and identity rules (orchestrator resolution 14)
export * from './words.ts'
export * from './worker.ts'
export * from './model.ts'
export * from './notify-policy.ts'
export * from './alert-scheduler.ts'
export * from './feed.ts'
