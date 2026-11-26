// @factory-floor/chat: ChatService, the chat API over hc, the harness readers, a transcript follower per followed
// worker, the status model, the send queue and the approval hub (plan P3 C7). Framework-free: the Cordis plugin (C9)
// wraps it. The approval hub's default factory is the subpath `@factory-floor/chat/approvals`.
export * from './service.ts'
export * from './follower.ts'
export * from './live.ts'
export * from './live-redact.ts'
// the labels a bound worker carries and the shared read bit, chat-model's (orchestrator resolution 16)
export { CHAT_LABELS, liveOptedIn } from '@factory-floor/chat-model/labels'
export { SEEN_LABEL } from '@factory-floor/chat-model/api'
export * from './readers.ts'
export * from './hc-like.ts'
