// The errors a ChatApi throws and their HTTP statuses are chat-model's, so the chat service needs no web package; the
// page's server and specs import them from here.
export { ChatError, HistoryChangedError, UnknownWorkerError, errorStatus } from '@factory-floor/chat-model/errors'
