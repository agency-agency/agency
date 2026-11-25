// @factory-floor/hc: HcPort (the floor's view of herdr-core), its typed errors, the floor labels, the adapter over
// `@factory-floor/hc-client` and the shared event feed. The `hc` Cordis service is the subpath
// `@factory-floor/hc/service` (default export, the row a profile names); the in-memory FakeHc for specs is
// `@factory-floor/hc/fake`.
export * from './port.ts'
export * from './labels.ts'
export * from './adapter.ts'
export * from './feed.ts'
export type { Config as HcServiceConfig, ConfigInput as HcServiceConfigInput, HcService } from './service.ts'
