// @factory-floor/hc: HcPort (the floor's view of herdr-core), its typed errors, the floor labels, the adapter over
// `@factory-floor/hc-client`, the shared event feed, the facets (named typed methods for the rest of hc's schema,
// each a creator over an HcCaller) and the one-shot program helper. The `hc` Cordis service, which composes them on
// `ctx.hc`, is the subpath `@factory-floor/hc/service` (default export, the row a profile names); the in-memory FakeHc
// for specs is `@factory-floor/hc/fake`, and the in-memory HcCaller the facets run on is `@factory-floor/hc/fake-caller`.
export * from './port.ts'
export * from './labels.ts'
export * from './adapter.ts'
export * from './records.ts'
export * from './feed.ts'
export * from './facets/call.ts'
export * from './facets/input.ts'
export * from './facets/lifecycle.ts'
export * from './facets/wait.ts'
export * from './facets/exec.ts'
export * from './facets/worktree.ts'
export * from './facets/files.ts'
export * from './facets/docs.ts'
export * from './facets/fleet.ts'
export * from './facets/launch.ts'
export * from './facets/attach.ts'
export * from './facets/stream.ts'
export * from './program.ts'
export type { Config as HcServiceConfig, ConfigInput as HcServiceConfigInput, HcService } from './service.ts'
