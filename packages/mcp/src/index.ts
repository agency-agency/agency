// @factory-floor/mcp: the stdio MCP bridge from a worker or the brain to the orchestrator tools over the control
// socket (`agency mcp`), and the per-launch MCP configuration that starts it. The executor imports the configuration
// through the `./config` subpath, which loads no MCP code.
export * from './bridge.ts'
export * from './config.ts'
