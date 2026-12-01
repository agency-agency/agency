// Donor: scripts/test-proxy-environment.ts, for the shape; agency's own otherwise. The setup file of the expected configuration that holds the rule "a suite reaches no host but
// loopback": it opens the trap of network-guard.ts, puts the proxy names in this process's environment (every child a suite
// starts copies it), and fails the test during which, or the file after which, anything asked the trap for a host.
import { afterAll, afterEach } from 'vitest'
import { describeAttempts, guardEnvironment, openTrap } from './network-guard.ts'

const trap = await openTrap()
Object.assign(process.env, guardEnvironment(trap.url))
let reported = 0
const fresh = () => { const found = trap.seen.slice(reported); reported = trap.seen.length; return found }
afterEach(() => {
  const found = fresh()
  if (found.length > 0) throw new Error(describeAttempts(found))
})
// What a core or a stand-in asked for in a hook that no test owns, or after the last test.
afterAll(async () => {
  const late = fresh()
  await trap.close()
  if (late.length > 0) throw new Error(describeAttempts(late))
})
