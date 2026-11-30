// Donors: cordis-accounts@8072e55 (origin/main) packages/host-plugin/src/routes.ts (`runAction`, lines 168-191: `signin.start` calls `host.startSignIn()`, `signin.cancel` calls `host.cancelSignIn()`, `signout` calls `host.signOut`) for what each verb asks of the host; tailscale v1.98.10 cmd/tailscale/cli/up.go (595-611, 738-750: the watch starts before the login starts, the call ends when the state is Running; Ctrl-C ends the watch), login.go, logout.go and status.go (262-271) for which verb ends when and what it answers.
// Changed: new file. The three verbs are commands of the core's table (packages/agency/commands) and not routes of a web server; `login` is a streamed call (it sends a notification with the URL, then ends with the state `device-registered`, or throws the failure); `status` answers the state, with the token never in it; `logout` answers nothing. The printing is the client's (packages/agency/cli/src/account.ts).
import { CommandError, type CommandSpec } from '@agency-agency/commands';
import type { AccountHost } from './host.ts';
import type { HostState } from './state.ts';

/** What `status` and the end of `login` answer: the state as the person sees it. No token, no user code, no id. */
export interface AccountView {
  state: HostState['state'];
  account: { displayName: string } | null;
  device: { alias: string } | null;
  /** While a sign-in is pending: the address to open, which already carries the code. */
  signin: { url: string } | null;
  lastError: { code: string; message: string } | null;
}

export function accountView(s: HostState): AccountView {
  return {
    state: s.state,
    account: s.account ? { displayName: s.account.displayName } : null,
    device: s.device ? { alias: s.device.label } : null,
    signin: s.signin ? { url: s.signin.verificationUriComplete } : null,
    lastError: s.lastError ? { code: s.lastError.code, message: s.lastError.message } : null,
  };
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
        const off = host.subscribe((e) => onState(e.state));
        const withdraw = (): void => host.cancelSignIn();
        call.signal.addEventListener('abort', withdraw, { once: true });
        try {
          const started = await host.startSignIn();
          if (!started.ok) throw new CommandError(started.error === 'already-signed-in' ? 'conflict' : 'unavailable', started.error);
          onState(host.state);
          const last = await Promise.race([ended, abortion(call.signal)]);
          if (last.state === 'device-registered') return accountView(last);
          throw new CommandError('unavailable', last.lastError?.message ?? 'the sign-in was withdrawn');
        } finally {
          call.signal.removeEventListener('abort', withdraw);
          off();
        }
      },
    },
    {
      name: 'logout',
      summary: 'Log out of the agency account on this device.',
      handler: async () => {
        await host.signOut();
      },
    },
    {
      name: 'status',
      summary: 'Show the agency account state of this device.',
      handler: () => accountView(host.state),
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
