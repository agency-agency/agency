// Donors: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/routes.ts (`runAction`, lines 168-191: `signin.start` calls `host.startSignIn()`, `signout` calls `host.signOut`; `accountStateHandler` and host.ts `accountState()`, lines 154-164: a misconfigured host answers the state `error` with `host-misconfigured`) for what each verb asks of the host; tailscale v1.98.10 cmd/tailscale/cli/up.go (595-611, 738-750: the watch starts before the login starts, the call ends when the state is Running; Ctrl-C cancels the watch only, and the login stays pending in the backend), login.go, logout.go and status.go (262-271) for which verb ends when and what it answers.
// Changed: new file. The donor's restore actions and the runner's capture step are not verbs (the whole-profile restore is gone; the plugin list syncs by itself), and `logout` takes no mode: it tells the service, forgets the credential and leaves the plugins installed; `status` also answers the plugin list sync (`plugins`: its revision, what waits to be sent, what did not install here, and what is left off the list); `login` while signed in answers the state with `alreadySignedIn` instead of a conflict, which the client prints as one line and exits 0 (it says so, as tailscale and other command line tools do). The three verbs are commands of the core's table (packages/agency/commands) and not routes of a web server; `login` is a streamed call (it sends a notification with the URL, then ends with the state `device-registered`, or throws the failure); the call ending stops the watch and leaves the sign-in pending, as tailscale's Ctrl-C does and as the donor's flow runs on when its page is closed (`logout` withdraws it, as the donor's sign-out does); `status` answers the state, with the token never in it, and for a misconfigured host the donor's 503 document's state; `logout` answers nothing. The printing is the client's (packages/agency/cli/src/account.ts).
import { CommandError, type CommandSpec } from '@agency-agency/commands';
import type { AccountHost } from './host.ts';
import { type HostState, type PluginSyncView, stateError } from './state.ts';

/** What `status` and the end of `login` answer: the state as the person sees it. No token, no user code, no id. `alreadySignedIn` is set only by a `login` that found a session. */
export interface AccountView {
  alreadySignedIn?: true;
  state: HostState['state'];
  account: { displayName: string } | null;
  device: { alias: string; platform: string } | null;
  /** While a sign-in is pending: the address to open, which already carries the code. */
  signin: { url: string } | null;
  lastError: { code: string; message: string } | null;
  /** The plugin list sync while signed in; null while signed out. */
  plugins: PluginSyncView | null;
}

export function accountView(s: HostState): AccountView {
  return {
    state: s.state,
    account: s.account ? { displayName: s.account.displayName } : null,
    device: s.device ? { alias: s.device.label, platform: s.device.platform } : null,
    signin: s.signin ? { url: s.signin.verificationUriComplete } : null,
    lastError: s.lastError ? { code: s.lastError.code, message: s.lastError.message } : null,
    plugins: s.plugins,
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
      summary: 'Log out of the agency account on this device: the account forgets this server, this server forgets the account. The plugins stay installed.',
      handler: async () => {
        await host.signOut();
        return undefined;
      },
    },
    {
      name: 'status',
      summary: 'Show the agency account state of this device.',
      handler: () => accountView(currentState(host)),
    },
  ];
}

/** A promise that rejects when the caller goes away, so a handler stops waiting. */
function abortion(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) return reject(new CommandError('unavailable', 'the call ended'));
    signal.addEventListener('abort', () => reject(new CommandError('unavailable', 'the call ended')), { once: true });
  });
}
