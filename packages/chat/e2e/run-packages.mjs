#!/usr/bin/env node
// run-packages.mjs: the package-level end-to-end run of the chat packages (plan P3 C10). Run it ONLY under
// runtime-test with a private hc core that sets HC_SANDBOX_ROOT and HC_SOCKET (the hc-private script of
// packages/chat/e2e/README.md):
//
//   NODE=$(nix shell nixpkgs#nodejs_24 nixpkgs#pnpm -c which node)
//   runtime-test -- ./hc-private $NODE packages/chat/e2e/run-packages.mjs [--report <copy.json>]
//
// The chat packages run from their .ts sources, and chat-approvals uses constructor parameter properties, which
// Node's default type stripping refuses. So this launcher runs itself again under --experimental-transform-types
// (the floor's run mode, docs/conventions.md) when the node it was given does not already transform types. The run
// is src/run-packages.ts; it writes $HC_SANDBOX_ROOT/logs/report.json. Exit 0 when every step passed, 1 when one
// failed, 2 when it refused to run outside the sandbox.
import { spawnSync } from 'node:child_process'

if (process.features.typescript !== 'transform') {
  const flags = ['--experimental-transform-types', '--disable-warning=ExperimentalWarning']
  const child = spawnSync(process.execPath, [...flags, import.meta.filename, ...process.argv.slice(2)], { stdio: 'inherit' })
  if (child.error) {
    console.error(`run-packages: could not start ${process.execPath}: ${child.error.message}`)
    process.exit(1)
  }
  process.exit(child.status ?? 1)
}

const { main } = await import('./src/run-packages.ts')
process.exitCode = await main(process.argv.slice(2))
