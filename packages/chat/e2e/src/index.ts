// @factory-floor/chat-e2e: the end-to-end runs of the chat packages (plan P3 C10, C11). Nothing here is a runtime
// dependency of the floor: fake-claude.mjs is a stand-in for Claude Code, run-packages.mjs joins the packages against a
// private hc core inside tools/hc-sandbox.sh, and these helpers are what the page-level run (C11) can reuse.
export { Run, sleep, until, type Check, type StepReport } from './harness.ts'
export { TranscriptFollower, type FollowerOptions } from './follower.ts'
export { FAKE_CLAUDE, WORKER, main as runPackages, sandboxRefusal } from './run-packages.ts'
