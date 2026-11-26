// @factory-floor/chat-web: the bare /chat/<worker> debug page over a ChatApi (plan P3 C8, §3.3).
export { createChatHandler, mountChat } from './server/handler.ts'
export type { ChatHandler, ChatHandlerOptions, ChatRouteRegistrar } from './server/handler.ts'
export { CHAT_CSP, CHAT_HEADER, POST_BODY_MAX } from './server/guard.ts'
export { DEFAULT_ASSETS_DIR, readManifest } from './server/assets.ts'
export type { ClientManifest } from './server/assets.ts'
export { HEARTBEAT_MS, formatEvent } from './server/sse.ts'
export { INDEX_POLL_MS, formatWorkersEvent } from './server/index-stream.ts'
export { ChatError, HistoryChangedError, UnknownWorkerError, errorStatus } from './errors.ts'
