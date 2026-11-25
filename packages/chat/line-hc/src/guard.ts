// The live-core guard: LineHc talks to a sandboxed core unless a person said otherwise. The code-level twin of Tom's
// runtime-test rule (never address the live NAS cores from a test or an agent session).
import { existsSync } from 'node:fs'

/** The session names of the NAS's live cores. */
const LIVE_SESSIONS = /(?:^|\/)(?:default|kitty-hc)\.sock$/

/**
 * Why LineHc must not connect to `socket`, or null when it may.
 * - `FF_CHAT_ALLOW_LIVE=1` allows any explicit socket (a person's choice, for the live floor).
 * - Otherwise `HC_SANDBOX_ROOT` must be set (tools/hc-sandbox.sh sets it, and tests set it in the env they pass), and
 *   the socket must not be a live session's (`default.sock`, `kitty-hc.sock`) nor sit in a live runtime dir (one with a
 *   systemd user manager or a D-Bus socket: inside the sandbox `/run/user/<uid>` is a fresh tmpfs with neither).
 * The path must be absolute: LineHc never resolves or autostarts a core.
 */
export function refusal(socket: string, env: Readonly<Record<string, string | undefined>>): string | null {
  if (typeof socket !== 'string' || !socket.startsWith('/')) return `socket ${JSON.stringify(socket)} is not an explicit absolute path`
  if (env['FF_CHAT_ALLOW_LIVE'] === '1') return null
  if (!env['HC_SANDBOX_ROOT']) return 'neither HC_SANDBOX_ROOT nor FF_CHAT_ALLOW_LIVE=1 is set: refusing to address an hc core outside the sandbox'
  if (LIVE_SESSIONS.test(socket)) return `socket ${socket} carries a live NAS session name`
  const uid = process.getuid?.()
  if (uid !== undefined) {
    const run = `/run/user/${uid}`
    if (socket.startsWith(`${run}/`) && (existsSync(`${run}/systemd/private`) || existsSync(`${run}/bus`))) {
      return `socket ${socket} is in the live runtime dir ${run}`
    }
  }
  return null
}
