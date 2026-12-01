// Fixture data for the demo page and tests, built from the frozen contracts fixtures
// (users.json, capability/{linux,darwin}.json, account-state/v1/*.json). Synthetic people only.
import type { Account, AccountStateV1, Device, DeviceCapabilityReport, Session, SnapshotSummary } from '@cordis-accounts/contracts';
import users from '@cordis-accounts/contracts/fixtures/users.json' with { type: 'json' };
import linux from '@cordis-accounts/contracts/fixtures/capability/linux.json' with { type: 'json' };
import darwin from '@cordis-accounts/contracts/fixtures/capability/darwin.json' with { type: 'json' };
import signedOut from '@cordis-accounts/contracts/fixtures/account-state/v1/signed-out.json' with { type: 'json' };
import signedOutRevoked from '@cordis-accounts/contracts/fixtures/account-state/v1/signed-out.revoked.json' with { type: 'json' };
import signingIn from '@cordis-accounts/contracts/fixtures/account-state/v1/signing-in.json' with { type: 'json' };
import signedIn from '@cordis-accounts/contracts/fixtures/account-state/v1/signed-in.json' with { type: 'json' };
import registeredLinux from '@cordis-accounts/contracts/fixtures/account-state/v1/device-registered.linux.json' with { type: 'json' };
import registeredDarwin from '@cordis-accounts/contracts/fixtures/account-state/v1/device-registered.darwin.json' with { type: 'json' };
import errorUnreachable from '@cordis-accounts/contracts/fixtures/account-state/v1/error.service-unreachable.json' with { type: 'json' };

export const ACCOUNT_STATE_FIXTURES: Record<string, AccountStateV1> = {
  'signed-out': signedOut as AccountStateV1,
  'signed-out.revoked': signedOutRevoked as AccountStateV1,
  'signing-in': signingIn as AccountStateV1,
  'signed-in': signedIn as AccountStateV1,
  'device-registered.linux': registeredLinux as AccountStateV1,
  'device-registered.darwin': registeredDarwin as AccountStateV1,
  'error.service-unreachable': errorUnreachable as AccountStateV1,
};

const ada = users.users[0]!;
const bram = users.users[1]!;

export const LINUX_REPORT = linux as DeviceCapabilityReport;
export const DARWIN_REPORT = darwin as DeviceCapabilityReport;

const ADA_ID = 'acct_7Qm2kXb9Lw4Rt1Zp';
const BRAM_ID = 'acct_4Vb8nYc2Hq6Wd3Jm';

export interface FixtureWorld {
  account: Account;
  devices: Device[];
  sessions: Session[];
  snapshots: SnapshotSummary[];
}

/** Ada: Google + GitHub linked, a measured Linux host, a declared macOS host, one revoked host, three sessions. */
export function adaWorld(): FixtureWorld {
  return {
    account: {
      id: ADA_ID,
      createdAt: '2026-11-04T22:00:10Z',
      displayName: ada.name,
      links: [
        {
          id: 'link_g7Kd2Ls9Qp4Xw1Nb',
          accountId: ADA_ID,
          provider: 'google',
          subject: ada.google!.sub,
          emailAtLink: ada.email,
          linkedAt: '2026-11-04T22:00:10Z',
          lastSeenAt: '2026-11-04T22:00:30Z',
        },
        {
          id: 'link_h3Tm8Rv5Ye2Zc6Fa',
          accountId: ADA_ID,
          provider: 'github',
          subject: String(ada.github!.id),
          providerLogin: ada.github!.login,
          emailAtLink: ada.email,
          linkedAt: '2026-11-04T22:02:00Z',
          lastSeenAt: '2026-11-04T22:02:00Z',
        },
      ],
      e2eKeySlot: null,
    },
    devices: [
      {
        id: 'dev_3Hn8vQw2Ls6Yc0Ka',
        accountId: ADA_ID,
        alias: 'quiet-otter-41',
        sessionId: 'sess_device_linux_0001',
        report: LINUX_REPORT,
        registeredAt: '2026-11-04T22:00:34Z',
        lastContactAt: '2026-11-04T22:10:00Z',
      },
      {
        id: 'dev_9Pz1aRt5Mk3Xe7Bv',
        accountId: ADA_ID,
        alias: 'amber-heron-7',
        sessionId: 'sess_device_darwin_0002',
        report: DARWIN_REPORT,
        registeredAt: '2026-11-04T22:05:00Z',
        lastContactAt: '2026-11-04T22:08:00Z',
      },
      {
        id: 'dev_5Wq7eLp1Tn9Ub4Gc',
        accountId: ADA_ID,
        alias: 'still-pine-3',
        sessionId: 'sess_device_old_0003',
        report: LINUX_REPORT,
        registeredAt: '2026-11-04T21:00:00Z',
        lastContactAt: '2026-11-04T21:30:00Z',
        revokedAt: '2026-11-04T21:45:00Z',
      },
    ],
    sessions: [
      {
        id: 'sess_browser_current_01',
        accountId: ADA_ID,
        kind: 'browser',
        createdAt: '2026-11-04T22:00:10Z',
        expiresAt: '2026-12-04T22:00:10Z',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Fixture/1.0',
        current: true,
      },
      {
        id: 'sess_browser_other_02',
        accountId: ADA_ID,
        kind: 'browser',
        createdAt: '2026-11-04T20:00:00Z',
        expiresAt: '2026-12-04T20:00:00Z',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) Fixture/1.0',
        current: false,
      },
      {
        id: 'sess_device_linux_0001',
        accountId: ADA_ID,
        kind: 'device',
        deviceId: 'dev_3Hn8vQw2Ls6Yc0Ka',
        createdAt: '2026-11-04T22:00:34Z',
        expiresAt: '2026-12-04T22:00:34Z',
        userAgent: 'cordis-accounts-host/0.1.0 dsh/0.2.2-alpha.3',
        current: false,
      },
    ],
    snapshots: [
      { id: 'snap_a1Bc2De3Fg4Hi5Jk', parentId: null, createdAt: '2026-11-04T22:01:00Z', bytes: 2048, createdByDeviceId: 'dev_3Hn8vQw2Ls6Yc0Ka' },
      { id: 'snap_l6Mn7Op8Qr9St2Uv', parentId: 'snap_a1Bc2De3Fg4Hi5Jk', createdAt: '2026-11-04T22:09:00Z', bytes: 2304, createdByDeviceId: 'dev_3Hn8vQw2Ls6Yc0Ka' },
    ],
  };
}

/** Bram: a new account with one GitHub login, no devices, no snapshots, one session. */
export function bramWorld(): FixtureWorld {
  return {
    account: {
      id: BRAM_ID,
      createdAt: '2026-11-04T22:20:00Z',
      displayName: bram.name,
      links: [
        {
          id: 'link_k2Pq9Wx4Lm7Rt3Yz',
          accountId: BRAM_ID,
          provider: 'github',
          subject: String(bram.github!.id),
          providerLogin: bram.github!.login,
          emailAtLink: bram.email,
          linkedAt: '2026-11-04T22:20:00Z',
          lastSeenAt: '2026-11-04T22:20:00Z',
        },
      ],
      e2eKeySlot: null,
    },
    devices: [],
    sessions: [
      {
        id: 'sess_bram_current_01',
        accountId: BRAM_ID,
        kind: 'browser',
        createdAt: '2026-11-04T22:20:00Z',
        expiresAt: '2026-12-04T22:20:00Z',
        current: true,
      },
    ],
    snapshots: [],
  };
}
