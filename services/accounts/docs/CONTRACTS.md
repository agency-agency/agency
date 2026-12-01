# Contracts

Generated from `packages/contracts` (CONTRACTS_VERSION `2026-11-04.1`) by `pnpm --filter @cordis-accounts/contracts emit`. Do not edit by hand.

The extension contract is `docs/EXTENSION-SEAM.md`; `account-state.v1.schema.json` is its schema verbatim.

## Schemas

| Name | File | $id |
|---|---|---|
| account | `packages/contracts/schema/account.schema.json` | `https://schemas.cordis-accounts.invalid/account` |
| provider-link | `packages/contracts/schema/provider-link.schema.json` | `https://schemas.cordis-accounts.invalid/provider-link` |
| device-capability | `packages/contracts/schema/device-capability.schema.json` | `https://schemas.cordis-accounts.invalid/device-capability` |
| device | `packages/contracts/schema/device.schema.json` | `https://schemas.cordis-accounts.invalid/device` |
| session | `packages/contracts/schema/session.schema.json` | `https://schemas.cordis-accounts.invalid/session` |
| tree-manifest | `packages/contracts/schema/tree-manifest.schema.json` | `https://schemas.cordis-accounts.invalid/tree-manifest` |
| profile-snapshot | `packages/contracts/schema/profile-snapshot.schema.json` | `https://schemas.cordis-accounts.invalid/profile-snapshot` |
| profile-snapshot-upload | `packages/contracts/schema/profile-snapshot-upload.schema.json` | `https://schemas.cordis-accounts.invalid/profile-snapshot-upload` |
| snapshot-summary | `packages/contracts/schema/snapshot-summary.schema.json` | `https://schemas.cordis-accounts.invalid/snapshot-summary` |
| restore-event | `packages/contracts/schema/restore-event.schema.json` | `https://schemas.cordis-accounts.invalid/restore-event` |
| synthetic-users | `packages/contracts/schema/synthetic-users.schema.json` | `https://schemas.cordis-accounts.invalid/synthetic-users` |
| account-state.v1 | `packages/contracts/schema/account-state.v1.schema.json` | `urn:cordis:account-state:v1` |

## Platform capability sets

| Platform | Always | Needs Domicile | Never |
|---|---|---|---|
| linux | chat, web-gui, plugins.install, profile.restore, profile.capture, device-code.signin | desktop.window-manager, desktop.app-window, desktop.global-shortcuts, desktop.screen-capture | — |
| darwin | chat, web-gui, plugins.install, profile.restore, profile.capture, device-code.signin | — | desktop.window-manager, desktop.app-window, desktop.global-shortcuts, desktop.screen-capture |

## What follows the person

- profiles/<name>/package.json (plugins and bundle order)
- profiles/<name>/pnpm-lock.yaml
- profiles/<name>/cordis.patch.yml (profile preferences)
- profiles/<name>/compatibility.json

## What stays on the device

- .credentials.yaml and every token
- sessions, chats, history
- $DSH_HOME/cordis.patch.yml (machine preferences)
- fonts and theme files
- .env
- node_modules
- anything not on the manifest inventory

## Storage notice

> Snapshots are stored unencrypted. The operator of this service can read them. Lint keeps secrets out; end-to-end encryption is reserved and not built.

## account

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/account",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "pattern": "^acct_[A-Za-z0-9]{16,40}$"
    },
    "createdAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "displayName": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80
    },
    "avatarUrl": {
      "type": "string"
    },
    "links": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "pattern": "^link_[A-Za-z0-9]{16,40}$"
          },
          "accountId": {
            "type": "string",
            "pattern": "^acct_[A-Za-z0-9]{16,40}$"
          },
          "provider": {
            "type": "string",
            "enum": [
              "google",
              "github"
            ]
          },
          "subject": {
            "type": "string",
            "minLength": 1,
            "pattern": "^[^@]+$"
          },
          "providerLogin": {
            "type": "string"
          },
          "emailAtLink": {
            "type": "string"
          },
          "linkedAt": {
            "type": "string",
            "format": "date-time",
            "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
          },
          "lastSeenAt": {
            "type": "string",
            "format": "date-time",
            "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
          }
        },
        "required": [
          "id",
          "accountId",
          "provider",
          "subject",
          "linkedAt",
          "lastSeenAt"
        ],
        "additionalProperties": false
      }
    },
    "e2eKeySlot": {
      "type": "null"
    }
  },
  "required": [
    "id",
    "createdAt",
    "displayName",
    "links",
    "e2eKeySlot"
  ],
  "additionalProperties": false
}
```

## provider-link

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/provider-link",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "pattern": "^link_[A-Za-z0-9]{16,40}$"
    },
    "accountId": {
      "type": "string",
      "pattern": "^acct_[A-Za-z0-9]{16,40}$"
    },
    "provider": {
      "type": "string",
      "enum": [
        "google",
        "github"
      ]
    },
    "subject": {
      "type": "string",
      "minLength": 1,
      "pattern": "^[^@]+$"
    },
    "providerLogin": {
      "type": "string"
    },
    "emailAtLink": {
      "type": "string"
    },
    "linkedAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "lastSeenAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    }
  },
  "required": [
    "id",
    "accountId",
    "provider",
    "subject",
    "linkedAt",
    "lastSeenAt"
  ],
  "additionalProperties": false
}
```

## device-capability

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/device-capability",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "schema": {
      "type": "string",
      "const": "device-capability/1"
    },
    "platform": {
      "type": "string",
      "enum": [
        "linux",
        "darwin"
      ]
    },
    "arch": {
      "type": "string",
      "enum": [
        "x86_64",
        "aarch64"
      ]
    },
    "dshVersion": {
      "type": "string"
    },
    "nodeVersion": {
      "type": "string"
    },
    "capabilities": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "chat",
          "web-gui",
          "plugins.install",
          "profile.restore",
          "profile.capture",
          "device-code.signin",
          "desktop.window-manager",
          "desktop.app-window",
          "desktop.global-shortcuts",
          "desktop.screen-capture"
        ]
      }
    },
    "requiresDomicile": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "chat",
          "web-gui",
          "plugins.install",
          "profile.restore",
          "profile.capture",
          "device-code.signin",
          "desktop.window-manager",
          "desktop.app-window",
          "desktop.global-shortcuts",
          "desktop.screen-capture"
        ]
      }
    },
    "unavailableOnPlatform": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "chat",
          "web-gui",
          "plugins.install",
          "profile.restore",
          "profile.capture",
          "device-code.signin",
          "desktop.window-manager",
          "desktop.app-window",
          "desktop.global-shortcuts",
          "desktop.screen-capture"
        ]
      }
    },
    "reportedAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "provenance": {
      "type": "string",
      "enum": [
        "measured",
        "declared"
      ]
    }
  },
  "required": [
    "schema",
    "platform",
    "arch",
    "dshVersion",
    "nodeVersion",
    "capabilities",
    "requiresDomicile",
    "unavailableOnPlatform",
    "reportedAt",
    "provenance"
  ],
  "additionalProperties": false
}
```

## device

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/device",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "pattern": "^dev_[A-Za-z0-9]{16,40}$"
    },
    "accountId": {
      "type": "string",
      "pattern": "^acct_[A-Za-z0-9]{16,40}$"
    },
    "alias": {
      "type": "string",
      "pattern": "^[a-z]+-[a-z]+-\\d{1,3}$"
    },
    "sessionId": {
      "type": "string",
      "minLength": 1
    },
    "report": {
      "type": "object",
      "properties": {
        "schema": {
          "type": "string",
          "const": "device-capability/1"
        },
        "platform": {
          "type": "string",
          "enum": [
            "linux",
            "darwin"
          ]
        },
        "arch": {
          "type": "string",
          "enum": [
            "x86_64",
            "aarch64"
          ]
        },
        "dshVersion": {
          "type": "string"
        },
        "nodeVersion": {
          "type": "string"
        },
        "capabilities": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "chat",
              "web-gui",
              "plugins.install",
              "profile.restore",
              "profile.capture",
              "device-code.signin",
              "desktop.window-manager",
              "desktop.app-window",
              "desktop.global-shortcuts",
              "desktop.screen-capture"
            ]
          }
        },
        "requiresDomicile": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "chat",
              "web-gui",
              "plugins.install",
              "profile.restore",
              "profile.capture",
              "device-code.signin",
              "desktop.window-manager",
              "desktop.app-window",
              "desktop.global-shortcuts",
              "desktop.screen-capture"
            ]
          }
        },
        "unavailableOnPlatform": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "chat",
              "web-gui",
              "plugins.install",
              "profile.restore",
              "profile.capture",
              "device-code.signin",
              "desktop.window-manager",
              "desktop.app-window",
              "desktop.global-shortcuts",
              "desktop.screen-capture"
            ]
          }
        },
        "reportedAt": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        },
        "provenance": {
          "type": "string",
          "enum": [
            "measured",
            "declared"
          ]
        }
      },
      "required": [
        "schema",
        "platform",
        "arch",
        "dshVersion",
        "nodeVersion",
        "capabilities",
        "requiresDomicile",
        "unavailableOnPlatform",
        "reportedAt",
        "provenance"
      ],
      "additionalProperties": false
    },
    "registeredAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "lastContactAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "lastSnapshotApplied": {
      "type": "string",
      "pattern": "^snap_[A-Za-z0-9]{16,40}$"
    },
    "revokedAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    }
  },
  "required": [
    "id",
    "accountId",
    "alias",
    "sessionId",
    "report",
    "registeredAt",
    "lastContactAt"
  ],
  "additionalProperties": false
}
```

## session

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/session",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "minLength": 1
    },
    "accountId": {
      "type": "string",
      "pattern": "^acct_[A-Za-z0-9]{16,40}$"
    },
    "kind": {
      "type": "string",
      "enum": [
        "browser",
        "device"
      ]
    },
    "deviceId": {
      "type": "string",
      "pattern": "^dev_[A-Za-z0-9]{16,40}$"
    },
    "createdAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "expiresAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "userAgent": {
      "type": "string"
    },
    "current": {
      "type": "boolean"
    }
  },
  "required": [
    "id",
    "accountId",
    "kind",
    "createdAt",
    "expiresAt",
    "current"
  ],
  "additionalProperties": false
}
```

## tree-manifest

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/tree-manifest",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "format": {
      "type": "string",
      "const": "accounts-tree/0"
    },
    "accountId": {
      "type": "string",
      "pattern": "^acct_[A-Za-z0-9]{16,40}$"
    },
    "dsh": {
      "type": "object",
      "properties": {
        "repo": {
          "type": "string",
          "const": "https://github.com/deepseek-ai/deepseek-harness"
        },
        "commit": {
          "type": "string"
        },
        "version": {
          "type": "string"
        }
      },
      "required": [
        "repo",
        "commit",
        "version"
      ],
      "additionalProperties": false
    },
    "profiles": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "name": {
            "type": "string",
            "pattern": "^[a-z0-9][a-z0-9-]*$"
          },
          "files": {
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          }
        },
        "required": [
          "name",
          "files"
        ],
        "additionalProperties": false
      }
    },
    "inventory": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "path": {
            "type": "string",
            "minLength": 1
          },
          "sha256": {
            "type": "string",
            "pattern": "^[0-9a-f]{64}$"
          },
          "bytes": {
            "type": "integer",
            "minimum": 0,
            "maximum": 9007199254740991
          }
        },
        "required": [
          "path",
          "sha256",
          "bytes"
        ],
        "additionalProperties": false
      }
    },
    "auth": {
      "type": "object",
      "properties": {
        "signature": {
          "anyOf": [
            {
              "type": "null"
            },
            {
              "type": "object",
              "properties": {
                "scheme": {
                  "type": "string"
                },
                "file": {
                  "type": "string"
                }
              },
              "required": [
                "scheme",
                "file"
              ],
              "additionalProperties": false
            }
          ]
        },
        "keyList": {
          "type": "null"
        },
        "migration": {
          "type": "null"
        }
      },
      "required": [
        "signature",
        "keyList",
        "migration"
      ],
      "additionalProperties": false
    },
    "createdAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    }
  },
  "required": [
    "format",
    "accountId",
    "dsh",
    "profiles",
    "inventory",
    "auth",
    "createdAt"
  ],
  "additionalProperties": false
}
```

## profile-snapshot

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/profile-snapshot",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "pattern": "^snap_[A-Za-z0-9]{16,40}$"
    },
    "accountId": {
      "type": "string",
      "pattern": "^acct_[A-Za-z0-9]{16,40}$"
    },
    "parentId": {
      "anyOf": [
        {
          "type": "string",
          "pattern": "^snap_[A-Za-z0-9]{16,40}$"
        },
        {
          "type": "null"
        }
      ]
    },
    "manifest": {
      "type": "object",
      "properties": {
        "format": {
          "type": "string",
          "const": "accounts-tree/0"
        },
        "accountId": {
          "type": "string",
          "pattern": "^acct_[A-Za-z0-9]{16,40}$"
        },
        "dsh": {
          "type": "object",
          "properties": {
            "repo": {
              "type": "string",
              "const": "https://github.com/deepseek-ai/deepseek-harness"
            },
            "commit": {
              "type": "string"
            },
            "version": {
              "type": "string"
            }
          },
          "required": [
            "repo",
            "commit",
            "version"
          ],
          "additionalProperties": false
        },
        "profiles": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "pattern": "^[a-z0-9][a-z0-9-]*$"
              },
              "files": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "required": [
              "name",
              "files"
            ],
            "additionalProperties": false
          }
        },
        "inventory": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "path": {
                "type": "string",
                "minLength": 1
              },
              "sha256": {
                "type": "string",
                "pattern": "^[0-9a-f]{64}$"
              },
              "bytes": {
                "type": "integer",
                "minimum": 0,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "path",
              "sha256",
              "bytes"
            ],
            "additionalProperties": false
          }
        },
        "auth": {
          "type": "object",
          "properties": {
            "signature": {
              "anyOf": [
                {
                  "type": "null"
                },
                {
                  "type": "object",
                  "properties": {
                    "scheme": {
                      "type": "string"
                    },
                    "file": {
                      "type": "string"
                    }
                  },
                  "required": [
                    "scheme",
                    "file"
                  ],
                  "additionalProperties": false
                }
              ]
            },
            "keyList": {
              "type": "null"
            },
            "migration": {
              "type": "null"
            }
          },
          "required": [
            "signature",
            "keyList",
            "migration"
          ],
          "additionalProperties": false
        },
        "createdAt": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "format",
        "accountId",
        "dsh",
        "profiles",
        "inventory",
        "auth",
        "createdAt"
      ],
      "additionalProperties": false
    },
    "files": {
      "type": "object",
      "propertyNames": {
        "type": "string"
      },
      "additionalProperties": {
        "type": "string"
      }
    },
    "createdByDeviceId": {
      "type": "string",
      "pattern": "^dev_[A-Za-z0-9]{16,40}$"
    },
    "createdAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "bytes": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    }
  },
  "required": [
    "id",
    "accountId",
    "parentId",
    "manifest",
    "files",
    "createdByDeviceId",
    "createdAt",
    "bytes"
  ],
  "additionalProperties": false
}
```

## profile-snapshot-upload

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/profile-snapshot-upload",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "parentId": {
      "anyOf": [
        {
          "type": "string",
          "pattern": "^snap_[A-Za-z0-9]{16,40}$"
        },
        {
          "type": "null"
        }
      ]
    },
    "manifest": {
      "type": "object",
      "properties": {
        "format": {
          "type": "string",
          "const": "accounts-tree/0"
        },
        "accountId": {
          "type": "string",
          "pattern": "^acct_[A-Za-z0-9]{16,40}$"
        },
        "dsh": {
          "type": "object",
          "properties": {
            "repo": {
              "type": "string",
              "const": "https://github.com/deepseek-ai/deepseek-harness"
            },
            "commit": {
              "type": "string"
            },
            "version": {
              "type": "string"
            }
          },
          "required": [
            "repo",
            "commit",
            "version"
          ],
          "additionalProperties": false
        },
        "profiles": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "pattern": "^[a-z0-9][a-z0-9-]*$"
              },
              "files": {
                "type": "array",
                "items": {
                  "type": "string",
                  "minLength": 1
                }
              }
            },
            "required": [
              "name",
              "files"
            ],
            "additionalProperties": false
          }
        },
        "inventory": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "path": {
                "type": "string",
                "minLength": 1
              },
              "sha256": {
                "type": "string",
                "pattern": "^[0-9a-f]{64}$"
              },
              "bytes": {
                "type": "integer",
                "minimum": 0,
                "maximum": 9007199254740991
              }
            },
            "required": [
              "path",
              "sha256",
              "bytes"
            ],
            "additionalProperties": false
          }
        },
        "auth": {
          "type": "object",
          "properties": {
            "signature": {
              "anyOf": [
                {
                  "type": "null"
                },
                {
                  "type": "object",
                  "properties": {
                    "scheme": {
                      "type": "string"
                    },
                    "file": {
                      "type": "string"
                    }
                  },
                  "required": [
                    "scheme",
                    "file"
                  ],
                  "additionalProperties": false
                }
              ]
            },
            "keyList": {
              "type": "null"
            },
            "migration": {
              "type": "null"
            }
          },
          "required": [
            "signature",
            "keyList",
            "migration"
          ],
          "additionalProperties": false
        },
        "createdAt": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "format",
        "accountId",
        "dsh",
        "profiles",
        "inventory",
        "auth",
        "createdAt"
      ],
      "additionalProperties": false
    },
    "files": {
      "type": "object",
      "propertyNames": {
        "type": "string"
      },
      "additionalProperties": {
        "type": "string"
      }
    },
    "createdByDeviceId": {
      "type": "string",
      "pattern": "^dev_[A-Za-z0-9]{16,40}$"
    }
  },
  "required": [
    "parentId",
    "manifest",
    "files",
    "createdByDeviceId"
  ],
  "additionalProperties": false
}
```

## snapshot-summary

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/snapshot-summary",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "id": {
      "type": "string",
      "pattern": "^snap_[A-Za-z0-9]{16,40}$"
    },
    "parentId": {
      "anyOf": [
        {
          "type": "string",
          "pattern": "^snap_[A-Za-z0-9]{16,40}$"
        },
        {
          "type": "null"
        }
      ]
    },
    "createdAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    },
    "bytes": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "createdByDeviceId": {
      "type": "string",
      "pattern": "^dev_[A-Za-z0-9]{16,40}$"
    }
  },
  "required": [
    "id",
    "parentId",
    "createdAt",
    "bytes",
    "createdByDeviceId"
  ],
  "additionalProperties": false
}
```

## restore-event

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/restore-event",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "oneOf": [
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "checking"
        },
        "snapshotId": {
          "type": "string",
          "pattern": "^snap_[A-Za-z0-9]{16,40}$"
        },
        "at": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "type",
        "snapshotId",
        "at"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "staging"
        },
        "snapshotId": {
          "type": "string",
          "pattern": "^snap_[A-Za-z0-9]{16,40}$"
        },
        "generationId": {
          "type": "string",
          "pattern": "^gen_[A-Za-z0-9]{16,40}$"
        },
        "at": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "type",
        "snapshotId",
        "generationId",
        "at"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "ready"
        },
        "snapshotId": {
          "type": "string",
          "pattern": "^snap_[A-Za-z0-9]{16,40}$"
        },
        "generationId": {
          "type": "string",
          "pattern": "^gen_[A-Za-z0-9]{16,40}$"
        },
        "diff": {
          "type": "object",
          "properties": {
            "changed": {
              "type": "array",
              "items": {
                "type": "string"
              }
            },
            "plugins": {
              "type": "object",
              "properties": {
                "added": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "removed": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "changed": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                }
              },
              "required": [
                "added",
                "removed",
                "changed"
              ],
              "additionalProperties": false
            }
          },
          "required": [
            "changed",
            "plugins"
          ],
          "additionalProperties": false
        },
        "at": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "type",
        "snapshotId",
        "generationId",
        "diff",
        "at"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "committing"
        },
        "generationId": {
          "type": "string",
          "pattern": "^gen_[A-Za-z0-9]{16,40}$"
        },
        "at": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "type",
        "generationId",
        "at"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "applied"
        },
        "generationId": {
          "type": "string",
          "pattern": "^gen_[A-Za-z0-9]{16,40}$"
        },
        "previousGenerationId": {
          "anyOf": [
            {
              "type": "string",
              "pattern": "^gen_[A-Za-z0-9]{16,40}$"
            },
            {
              "type": "null"
            }
          ]
        },
        "at": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "type",
        "generationId",
        "previousGenerationId",
        "at"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "restored"
        },
        "generationId": {
          "type": "string",
          "pattern": "^gen_[A-Za-z0-9]{16,40}$"
        },
        "at": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "type",
        "generationId",
        "at"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "failed"
        },
        "stage": {
          "type": "string",
          "enum": [
            "checking",
            "staging",
            "ready",
            "committing",
            "install",
            "boot"
          ]
        },
        "rule": {
          "type": "string",
          "pattern": "^[a-z0-9][a-z0-9._-]*$"
        },
        "path": {
          "type": "string"
        },
        "rolledBack": {
          "type": "boolean"
        },
        "at": {
          "type": "string",
          "format": "date-time",
          "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
        }
      },
      "required": [
        "type",
        "stage",
        "rolledBack",
        "at"
      ],
      "additionalProperties": false
    }
  ]
}
```

## synthetic-users

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/synthetic-users",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "users": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "key": {
            "type": "string",
            "pattern": "^[a-z][a-z0-9-]*$"
          },
          "name": {
            "type": "string"
          },
          "email": {
            "type": "string",
            "pattern": "@example\\.invalid$"
          },
          "google": {
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "sub": {
                    "type": "string",
                    "pattern": "^\\d{21}$"
                  }
                },
                "required": [
                  "sub"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "github": {
            "anyOf": [
              {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "integer",
                    "exclusiveMinimum": 0,
                    "maximum": 9007199254740991
                  },
                  "login": {
                    "type": "string"
                  }
                },
                "required": [
                  "id",
                  "login"
                ],
                "additionalProperties": false
              },
              {
                "type": "null"
              }
            ]
          },
          "avatarUrl": {
            "type": "string"
          }
        },
        "required": [
          "key",
          "name",
          "email",
          "google",
          "github"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "users"
  ],
  "additionalProperties": false
}
```

## account-state.v1

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "urn:cordis:account-state:v1",
  "type": "object",
  "required": [
    "v",
    "state",
    "account",
    "device",
    "capabilities",
    "lastError",
    "host",
    "openAccount",
    "updatedAt"
  ],
  "properties": {
    "v": {
      "const": 1
    },
    "state": {
      "enum": [
        "signed-out",
        "signing-in",
        "signed-in",
        "device-registered",
        "error"
      ]
    },
    "account": {
      "oneOf": [
        {
          "type": "null"
        },
        {
          "type": "object",
          "required": [
            "id",
            "displayName"
          ],
          "properties": {
            "id": {
              "type": "string",
              "pattern": "^acct_[A-Za-z0-9]{16,40}$"
            },
            "displayName": {
              "type": "string",
              "minLength": 1,
              "maxLength": 80
            }
          },
          "additionalProperties": false
        }
      ]
    },
    "device": {
      "oneOf": [
        {
          "type": "null"
        },
        {
          "type": "object",
          "required": [
            "id",
            "platform",
            "label"
          ],
          "properties": {
            "id": {
              "type": "string",
              "pattern": "^dev_[A-Za-z0-9]{16,40}$"
            },
            "platform": {
              "enum": [
                "linux",
                "darwin"
              ]
            },
            "label": {
              "type": "string",
              "maxLength": 80
            }
          },
          "additionalProperties": false
        }
      ]
    },
    "capabilities": {
      "type": "array",
      "uniqueItems": true,
      "items": {
        "type": "string",
        "pattern": "^[a-z]+(\\.[a-z0-9-]+)+$"
      }
    },
    "lastError": {
      "oneOf": [
        {
          "type": "null"
        },
        {
          "type": "object",
          "required": [
            "code",
            "message"
          ],
          "properties": {
            "code": {
              "enum": [
                "service-unreachable",
                "revoked",
                "code-expired",
                "denied",
                "host-misconfigured",
                "unknown"
              ]
            },
            "message": {
              "type": "string",
              "maxLength": 200
            }
          },
          "additionalProperties": false
        }
      ]
    },
    "host": {
      "type": "object",
      "required": [
        "version",
        "platform"
      ],
      "properties": {
        "version": {
          "type": "string"
        },
        "platform": {
          "enum": [
            "linux",
            "darwin"
          ]
        }
      },
      "additionalProperties": false
    },
    "openAccount": {
      "type": "object",
      "required": [
        "path",
        "sections"
      ],
      "properties": {
        "path": {
          "const": "/account"
        },
        "sections": {
          "type": "array",
          "items": {
            "enum": [
              "sign-in",
              "devices",
              "links",
              "profile"
            ]
          }
        }
      },
      "additionalProperties": false
    },
    "updatedAt": {
      "type": "string",
      "format": "date-time"
    }
  },
  "additionalProperties": true
}
```
