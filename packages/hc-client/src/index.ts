// @factory-floor/hc-client: the herdr-core (hc) wire client. No Cordis dependency; `ctx.hc` (packages/hc) wraps it.
// The test harness is the separate entry `@factory-floor/hc-client/testing`.

export * from './errors.ts'
export {
  AUTOMATIC_INPUT_FEATURE,
  EVENT_BONUS_CREDIT,
  encodeFrame,
  FRAME_AUTOMATIC_INPUT,
  FRAME_CLOSE,
  FRAME_CREDIT,
  FRAME_DATA,
  FRAME_FACTS,
  FRAME_FOCUS,
  FRAME_RESIZE,
  HC_GENERATION,
  HcConnection,
  makeFrameReader,
  methodTimeoutMs,
  parseHello,
  type CallOptions,
  type Channel,
  type ChannelHandlers,
  type Frame,
  type HcConnectionOptions,
  type HcStreamMethod,
  type HcTransport,
  type HelloInfo,
} from './connection.ts'
export * from './connect.ts'
export * from './endpoint.ts'
export * from './transport-socket.ts'
export * from './transport-spawn.ts'
export * from './refusal.ts'
export * from './line-reader.ts'
export * from './events.ts'
export * from './event-lines.ts'
export * from './follow.ts'
export * from './core-model.ts'
export * from './attention.ts'
export * from './agent-identity.ts'
export * from './status.ts'
export * from './keys.ts'
export * from './foreground-job.ts'
export * from './compat.ts'
export * from './launch-env.ts'
export type * from './hc-api.generated.ts'
export { HC_METHODS, HC_SCHEMA_VERSION } from './hc-api.generated.ts'
