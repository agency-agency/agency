// Donors: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/routes.ts (`runAction`, lines 168-191: `signin.start` calls `host.startSignIn()`, `signout` calls `host.signOut`; `accountStateHandler` and host.ts `accountState()`, lines 154-164: a misconfigured host answers the state `error` with `host-misconfigured`) for what each verb asks of the host; tailscale v1.98.10 cmd/tailscale/cli/up.go (595-611, 738-750: the watch starts before the login starts, the call ends when the state is Running; Ctrl-C cancels the watch only, and the login stays pending in the backend), login.go, logout.go and status.go (262-271) for which verb ends when and what it answers.
// Changed: new file. `profile.capture`, `restore.check`, `restore.apply` and `restore.rollback` are the donor's restore actions (routes.ts `runAction`: `restore.check`, `restore.apply`, `restore.rollback`) and the runner's capture step as verbs of the table (a failure is a CommandError with the donor's error word as its message); `logout` takes `--mode keep|remove` (the donor's `signout {mode}`); `login` while signed in answers the state with `alreadySignedIn` instead of a conflict, which the client prints as one line and exits 0 (it says so, as tailscale and other command line tools do). The three verbs are commands of the core's table (packages/agency/commands) and not routes of a web server; `login` is a streamed call (it sends a notification with the URL, then ends with the state `device-registered`, or throws the failure); the call ending stops the watch and leaves the sign-in pending, as tailscale's Ctrl-C does and as the donor's flow runs on when its page is closed (`logout` withdraws it, as the donor's sign-out does); `status` answers the state, with the token never in it, and for a misconfigured host the donor's 503 document's state; `logout` answers nothing. The printing is the client's (packages/agency/cli/src/account.ts).
import { CommandError, type CommandSpec } from '@agency-agency/commands';
import type { AccountHost } from './host.ts';
import { type HostState, stateError } from './state.ts';

/** What `status` and the end of `login` answer: the state as the person sees it. No token, no user code, no id. `alreadySignedIn` is set only by a `login` that found a session. */
export interface AccountView {
  alreadySignedIn?: true;
  state: HostState['state'];
  account: { displayName: string } | null;
  device: { alias: string; platform: string } | null;
  /** While a sign-in is pending: the address to open, which already carries the code. */
  signin: { url: string } | null;
  lastError: { code: string; message: string } | null;
  /** A restore was applied and the core has not been restarted since. */
  restartRequired: boolean;
  /** The account holds a saved profile this device has not applied (donor: nothing sets it today but `refreshPending`, which nothing calls). */
  pendingRestore: boolean;
  /** The snapshot this device last applied, or null. */
  lastSnapshotApplied: string | null;
}

export function accountView(s: HostState): AccountView {
  return {
    state: s.state,
    account: s.account ? { displayName: s.account.displayName } : null,
    device: s.device ? { alias: s.device.label, platform: s.device.platform } : null,
    signin: s.signin ? { url: s.signin.verificationUriComplete } : null,
    lastError: s.lastError ? { code: s.lastError.code, message: s.lastError.message } : null,
    restartRequired: s.restartRequired,
    pendingRestore: s.pendingRestore,
    lastSnapshotApplied: s.lastSnapshotApplied,
  };
}

/** The state a verb reads: the host's, or, when the plugin cannot run, the donor's 503 answer (state `error`, `host-misconfigured`, no account). */
function currentState(host: AccountHost): HostState {
  if (!host.opts.misconfigured) return host.state;
  return { ...host.state, state: 'error', account: null, device: null, signin: null, lastError: stateError('host-misconfigured') };
}

/** The three verbs over one host. */
export function accountCommands(host: AccountHost): CommandSpec[] {
  return [
    {
      name: 'login',
      summary: 'Log in to an agency account: prints the address to open, and ends when this device is registered.',
      handler: async (_params, call) => {
        let notified: string | undefined;
        let finish!: (state: HostState) => void;
        const ended = new Promise<HostState>((resolve) => {
          finish = resolve;
        });
        // The watch starts before the sign-in does, as tailscale's does (up.go:613), so no state is missed.
        const onState = (s: HostState): void => {
          if (s.signin && s.signin.verificationUriComplete !== notified) {
            notified = s.signin.verificationUriComplete;
            call.notify({ state: s.state, url: notified });
          }
          if (notified !== undefined && s.state !== 'signing-in' && s.state !== 'signed-in') finish(s);
        };
        const off = host.subscribe((e) => { if (e.kind === 'state') onState(e.state); });
        try {
          const started = await host.startSignIn();
          if (!started.ok) {
            // Signed in already: answer, as tailscale and every other login does, with who (the client prints one line, exits 0). No notice, no browser flow.
            if (started.error === 'already-signed-in') return { ...accountView(currentState(host)), alreadySignedIn: true as const };
            throw new CommandError('unavailable', started.error);
          }
          onState(host.state);
          const last = await Promise.race([ended, abortion(call.signal)]);
          if (last.state === 'device-registered') return accountView(last);
          throw new CommandError('unavailable', last.lastError?.message ?? 'the sign-in was withdrawn');
        } finally {
          off();
        }
      },
    },
    {
      name: 'logout',
      summary: 'Log out of the agency account on this device. With --mode remove, also take the restored plugin set off this device and put its own back (a restart follows).',
      params: { mode: { type: 'string', description: 'keep (the default): leave the profile as it is. remove: also undo a restore.' } },
      handler: async (params) => {
        const mode = params.mode === undefined ? 'keep' : params.mode;
        if (mode !== 'keep' && mode !== 'remove') throw new CommandError('invalid_params', 'mode is keep or remove');
        const done = await host.signOut(mode);
        // Without --mode remove nothing is answered, as before; `remove` answers what it did.
        if (mode === 'remove') return { serviceRevoked: done.serviceRevoked, profileReset: done.profileReset };
        return undefined;
      },
    },
    {
      name: 'profile.capture',
      summary: 'Save this profile\'s plugin selection (package.json, pnpm-lock.yaml, cordis.patch.yml, compatibility.json) on the account, so another device that signs in can restore it.',
      handler: async () => outcome(await host.captureProfile()),
    },
    {
      name: 'restore.check',
      summary: 'Fetch the account\'s newest saved profile (or the given snapshot), check it and stage it; answers what would change. Nothing is applied.',
      params: { snapshotId: { type: 'string', description: 'A snapshot id; absent, the newest one.', positional: true } },
      handler: async (params) => outcome(await host.restoreCheck(optionalId(params.snapshotId))),
    },
    {
      name: 'restore.apply',
      summary: 'Install the staged (or the newest) saved profile\'s plugins into this device\'s profile. The core loads them at its next start.',
      params: { snapshotId: { type: 'string', description: 'A snapshot id; absent, the staged or the newest one.', positional: true } },
      handler: async (params) => outcome(await host.restoreApply({ snapshotId: optionalId(params.snapshotId) })),
    },
    {
      name: 'restore.rollback',
      summary: 'Go back one generation: the profile as it was before the last restore. The core loads it at its next start.',
      handler: async () => outcome(await host.restoreRollback()),
    },
    {
      name: 'status',
      summary: 'Show the agency account state of this device.',
      handler: () => accountView(currentState(host)),
    },
  ];
}

function optionalId(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

type HostOutcome = { ok: true } | { ok: false; error: string; rule?: string; path?: string; rolledBack?: boolean };

/**
 * A restore or capture answer as the verb gives it: the donor's answer when it worked, else a failure carrying the donor's error word
 * (and its rule and path) as the message. `not-signed-in` is forbidden, `no-snapshot` not found, a stale head and a refused or failed
 * apply a conflict, anything else unavailable.
 */
function outcome<T extends HostOutcome>(done: T): Exclude<T, { ok: false }> {
  if (done.ok) return done as Exclude<T, { ok: false }>;
  const failed = done as Extract<HostOutcome, { ok: false }>;
  const detail = [failed.rule, failed.path].filter((word) => word !== undefined).join(' ');
  const message = detail === '' ? failed.error : `${failed.error}: ${detail}`;
  const kind = failed.error === 'not-signed-in' ? 'forbidden'
    : failed.error === 'no-snapshot' ? 'not_found'
    : ['session-changed', 'refused', 'apply-failed', 'rollback-failed', 'stale-head'].includes(failed.error) ? 'conflict'
    : 'unavailable';
  throw new CommandError(kind, message);
}

/** A promise that rejects when the caller goes away, so a handler stops waiting. */
function abortion(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) return reject(new CommandError('unavailable', 'the call ended'));
    signal.addEventListener('abort', () => reject(new CommandError('unavailable', 'the call ended')), { once: true });
  });
}
