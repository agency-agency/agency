#!/usr/bin/env node
// run-page.mjs: the page-level end-to-end run of the chat interface (plan P3 C11). Run it ONLY under runtime-test
// with a private hc core that sets HC_SANDBOX_ROOT and HC_SOCKET (the hc-private script of packages/chat/e2e/README.md):
//
//   NODE=$(nix shell nixpkgs#nodejs_24 nixpkgs#pnpm -c which node)
//   runtime-test -- ./hc-private $NODE packages/chat/e2e/page/run-page.mjs [--out <dir>] [--no-browser]
//
// --out copies report.json (as C11-report.json), the two screenshots and the DOM dump out of the sandbox root (which
// hc-private removes). Like run-packages.mjs it re-runs itself under --experimental-transform-types (the floor's
// run mode) when the node it was given only strips types: chat-approvals has constructor parameter properties.
// Exit 0 when every step passed, 1 when one failed, 2 when it refused to run outside the sandbox.
import { spawnSync } from 'node:child_process'

if (process.features.typescript !== 'transform') {
  const flags = ['--experimental-transform-types', '--disable-warning=ExperimentalWarning']
  const child = spawnSync(process.execPath, [...flags, import.meta.filename, ...process.argv.slice(2)], { stdio: 'inherit' })
  if (child.error) {
    console.error(`run-page: could not start ${process.execPath}: ${child.error.message}`)
    process.exit(1)
  }
  process.exit(child.status ?? 1)
}

const { main } = await import('./run-page.ts')
process.exitCode = await main(process.argv.slice(2))
