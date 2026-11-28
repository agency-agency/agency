#!/usr/bin/env node
// run-real.mjs: the real-Claude proof of the chat interface (plan P3 C12). It launches ONE real Claude Code worker
// (haiku, on the account E2E_CLAUDE_CONFIG_DIR names) on a private hc core and drives it over the page's HTTP API:
// read, follow, send, approve (allow) and deny. It spends subscription tokens: five short turns at most, and a step
// that fails twice ends the run. Run it ONLY under runtime-test with a private hc core that sets HC_SANDBOX_ROOT and
// HC_SOCKET (the hc-private script of packages/chat/e2e/README.md):
//
//   NODE=$(nix shell nixpkgs#nodejs_24 nixpkgs#pnpm -c which node)
//   E2E_CLAUDE_CONFIG_DIR=/path/to/claude-config runtime-test -- ./hc-private $NODE packages/chat/e2e/real/run-real.mjs [--out <dir>] [--fake]
//
// --fake runs the same steps against fake-claude (no model, no tokens, nothing under the account's config directory):
// the dry run of the plumbing. --out copies report.json and measured.md out of the sandbox root (which hc-private
// removes).
// Like run-page.mjs it re-runs itself under --experimental-transform-types (chat-approvals has parameter properties).
// Exit 0 when every step passed, 1 when one failed, 2 when it refused to run outside the sandbox.
import { spawnSync } from 'node:child_process'

if (process.features.typescript !== 'transform') {
  const flags = ['--experimental-transform-types', '--disable-warning=ExperimentalWarning']
  const child = spawnSync(process.execPath, [...flags, import.meta.filename, ...process.argv.slice(2)], { stdio: 'inherit' })
  if (child.error) {
    console.error(`run-real: could not start ${process.execPath}: ${child.error.message}`)
    process.exit(1)
  }
  process.exit(child.status ?? 1)
}

const { main } = await import('./run-real.ts')
process.exitCode = await main(process.argv.slice(2))
