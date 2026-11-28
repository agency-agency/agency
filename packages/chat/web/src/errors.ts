// The errors a ChatApi throws and their HTTP statuses live in chat-model (T7b), so the chat service needs no web package.
// Re-exported here for the page's own server and specs.
export { ChatError, HistoryChangedError, UnknownWorkerError, errorStatus } from '@factory-floor/chat-model/errors'
