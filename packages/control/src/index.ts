// @factory-floor/control: the floor's rows on the core's command table. The wire, the server and client transports, the env
// names and the launch tokens are @agency/rpc's alone; they are re-exported here so the floor's own packages keep one import.
// The method table of `protocol.ts` names the floor's verbs, and the `control` plugin registers them on `ctx.commands`.
export * from '@agency/rpc'
export * from './protocol.ts'
export * from './relay.ts'
