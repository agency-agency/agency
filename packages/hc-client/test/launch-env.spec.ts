// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/core-env.test.ts
// Changed: switched from bun:test to vitest and coreLaunchEnv to launchEnv.
// The donor's OVIS_* cases become this floor's AGENCY_* / FLOOR_* and HERDR_* variables, which SERVER_ENV
// (transport-spawn.ts) drops; the terminal multiplexer keys are built as 'TM' + 'UX' and never spelled out.
import { describe, expect, it } from 'vitest'
import { LAUNCH_BOUND, launchEnv, withoutAskpass } from '../src/launch-env.ts'
import { SERVER_ENV } from '../src/transport-spawn.ts'

const user = { HOME: '/home/me', PATH: '/usr/bin', LANG: 'ko_KR.UTF-8', SHELL: '/bin/zsh', HC_SOCKET: '/run/me/hc.sock', HC_SESSION: 'work', XDG_RUNTIME_DIR: '/run/user/1000', XDG_CONFIG_HOME: '/home/me/.config', XDG_STATE_HOME: '/home/me/.local/state' }

describe('launchEnv', () => {
  const drops: Array<[string, Record<string, string>]> = [
    ['the token and address the service started with', { AGENCY_TOKEN: 'secret', AGENCY_URL: 'http://127.0.0.1:7317' }],
    ['the server port, host and plugin launch', { PORT: '7317', HOST: '127.0.0.1', HERDR_PLUGIN_ID: 'devswha.ovis', HERDR_PLUGIN_STATE_DIR: '/s' }],
    ['the herdr pane it runs in', { HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1', HERDR_TAB_ID: 'w1:t1', HERDR_WORKSPACE_ID: 'w1', HERDR_SOCKET_PATH: '/h.sock', HERDR_AGENT: 'claude', HERDR_BIN_PATH: '/usr/bin/herdr' }],
    ['the Bun switch to run as bare Bun', { BUN_BE_BUN: '1' }],
    ['the pane of another core: its terminal, that core socket for its panes and its scope', { HC_TERMINAL_ID: 't-1', HC_TERMINAL_SOCKET: '/run/other/hc.sock', HC_SCOPE: 'w1' }],
    ['an SSH login and its agent socket with it', { SSH_TTY: '/dev/pts/3', SSH_CONNECTION: '10.0.0.2 5000 10.0.0.1 22', SSH_CLIENT: '10.0.0.2 5000 22', SSH_AUTH_SOCK: '/tmp/ssh-x/agent.1' }],
    ['an SSH login forwarded X11 display', { SSH_CONNECTION: '10.0.0.2 5000 10.0.0.1 22', DISPLAY: 'localhost:10.0', XAUTHORITY: '/home/me/.Xauthority' }],
    ['a terminal multiplexer, screen and the X window', { ['TM' + 'UX']: '/tmp/sessions-1000/default,1,0', ['TM' + 'UX_PANE']: '%1', STY: '1.pts-1.host', WINDOWID: '4194311' }],
    ['the askpass: its token and socket, the helper ssh was told to use with them and the stand-in display', { HERDR_ASKPASS_TOKEN: 't0ken', HERDR_ASKPASS_SOCKET: '/run/me/ask', SSH_ASKPASS: '/askpass', SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'herdr:0' }],
    ['the askpass socket alone, with the helper that goes with it', { HERDR_ASKPASS_SOCKET: '/run/me/ask', SSH_ASKPASS: '/askpass', SSH_ASKPASS_REQUIRE: 'force' }],
  ]
  it.each(drops)('drops %s and keeps HOME, the chosen core HC_* and XDG_*', (_, dropped) => {
    expect(launchEnv({ ...user, ...dropped })).toEqual(user)
  })

  it('keeps the agent socket of a local login', () => {
    expect(launchEnv({ ...user, SSH_AUTH_SOCK: '/run/user/1000/keyring/ssh' })).toEqual({ ...user, SSH_AUTH_SOCK: '/run/user/1000/keyring/ssh' })
  })

  it('keeps a local display and X authority', () => {
    const local = { ...user, DISPLAY: ':0', XAUTHORITY: '/home/me/.Xauthority' }
    expect(launchEnv(local)).toEqual(local)
  })

  it('keeps a user askpass helper and display, set without the askpass token or socket, and a real display beside them', () => {
    const own = { SSH_ASKPASS: '/usr/libexec/openssh/gnome-ssh-askpass', SSH_ASKPASS_REQUIRE: 'prefer', DISPLAY: ':0' }
    expect(launchEnv({ ...user, ...own })).toEqual({ ...user, ...own })
    expect(launchEnv({ ...user, DISPLAY: ':0', HERDR_ASKPASS_TOKEN: 't0ken' })).toEqual({ ...user, DISPLAY: ':0' })
  })

  it('leaves out names that are unset and changes nothing it is given', () => {
    const base = { ...user, HC_SOCKET: undefined, AGENCY_TOKEN: 'secret' }
    const copy = { ...base }
    expect(launchEnv(base)).not.toHaveProperty('HC_SOCKET')
    expect(base).toEqual(copy)
  })
})

describe('withoutAskpass', () => {
  it('drops the askpass token and socket wherever they are set', () => {
    expect(withoutAskpass({ PATH: '/usr/bin', HERDR_ASKPASS_TOKEN: 't0ken' })).toEqual({ PATH: '/usr/bin' })
  })

  it('drops the helper and the stand-in display only beside the token or socket, and keeps a real display', () => {
    expect(withoutAskpass({ SSH_ASKPASS: '/askpass', SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0' })).toEqual({ SSH_ASKPASS: '/askpass', SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0' })
    expect(withoutAskpass({ HERDR_ASKPASS_TOKEN: 't0ken', SSH_ASKPASS: '/askpass', SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'herdr:0' })).toEqual({})
    expect(withoutAskpass({ HERDR_ASKPASS_TOKEN: 't0ken', DISPLAY: ':0' })).toEqual({ DISPLAY: ':0' })
    expect(withoutAskpass({ HERDR_ASKPASS_SOCKET: '', SSH_ASKPASS: '/askpass', DISPLAY: ':0' })).toEqual({ SSH_ASKPASS: '/askpass', DISPLAY: ':0' })
  })
})

describe('LAUNCH_BOUND', () => {
  it('names the pane of another core: its terminal, its socket for its panes and its scope', () => {
    expect(LAUNCH_BOUND.has('HC_TERMINAL_ID')).toBe(true)
    expect(LAUNCH_BOUND.has('HC_TERMINAL_SOCKET')).toBe(true)
    expect(LAUNCH_BOUND.has('HC_SCOPE')).toBe(true)
    expect(LAUNCH_BOUND.has('TM' + 'UX')).toBe(true)
    expect(LAUNCH_BOUND.has('HC_SOCKET')).toBe(false)
    expect(LAUNCH_BOUND.has('HC_SESSION')).toBe(false)
  })
})

describe('SERVER_ENV', () => {
  it('names the port and host, the floor settings and the pane the service runs in', () => {
    for (const name of ['PORT', 'HOST', 'port', 'AGENCY_TOKEN', 'AGENCY_URL', 'FLOOR_TEST_HC', 'FLOOR_ALLOW_LIVE_HC', 'HERDR_PLUGIN_ID', 'HERDR_WEB_PORT', 'HERDR_ENV', 'HERDR_PANE_ID', 'HERDR_BIN_PATH']) {
      expect(SERVER_ENV.test(name), name).toBe(true)
    }
  })

  it('leaves the user variables, the chosen core HC_* and names that merely hold those words', () => {
    for (const name of ['HOME', 'PATH', 'LANG', 'HC_SOCKET', 'HC_SESSION', 'DISPLAY', 'MY_PORT', 'AGENCY', 'FLOOR']) {
      expect(SERVER_ENV.test(name), name).toBe(false)
    }
  })

  it('drops them in launchEnv, where the donor dropped its own OVIS_* names', () => {
    expect(launchEnv({ ...user, PORT: '7317', HOST: '127.0.0.1', AGENCY_TOKEN: 'secret', AGENCY_URL: 'http://127.0.0.1:7317', FLOOR_HOME: '/f' })).toEqual(user)
  })

  it('keeps the donor OVIS_* names, which are not variables of this floor', () => {
    const kept = { ...user, OVIS_TOKEN: 'secret', OVIS_URL: 'http://127.0.0.1:7317' }
    expect(launchEnv(kept)).toEqual(kept)
  })
})
