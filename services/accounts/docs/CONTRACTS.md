# Contracts

Generated from `packages/contracts` (CONTRACTS_VERSION `2026-12-01.1`) by `pnpm --filter @cordis-accounts/contracts emit`. Do not edit by hand.

## Schemas

| Name | File | $id |
|---|---|---|
| account | `packages/contracts/schema/account.schema.json` | `https://schemas.cordis-accounts.invalid/account` |
| provider-link | `packages/contracts/schema/provider-link.schema.json` | `https://schemas.cordis-accounts.invalid/provider-link` |
| device-capability | `packages/contracts/schema/device-capability.schema.json` | `https://schemas.cordis-accounts.invalid/device-capability` |
| device | `packages/contracts/schema/device.schema.json` | `https://schemas.cordis-accounts.invalid/device` |
| session | `packages/contracts/schema/session.schema.json` | `https://schemas.cordis-accounts.invalid/session` |
| device-request | `packages/contracts/schema/device-request.schema.json` | `https://schemas.cordis-accounts.invalid/device-request` |
| takeover-offer | `packages/contracts/schema/takeover-offer.schema.json` | `https://schemas.cordis-accounts.invalid/takeover-offer` |
| plugin-entry | `packages/contracts/schema/plugin-entry.schema.json` | `https://schemas.cordis-accounts.invalid/plugin-entry` |
| plugin-list | `packages/contracts/schema/plugin-list.schema.json` | `https://schemas.cordis-accounts.invalid/plugin-list` |
| plugin-list-put | `packages/contracts/schema/plugin-list-put.schema.json` | `https://schemas.cordis-accounts.invalid/plugin-list-put` |
| synthetic-users | `packages/contracts/schema/synthetic-users.schema.json` | `https://schemas.cordis-accounts.invalid/synthetic-users` |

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
          "displayName": {
            "type": "string",
            "minLength": 1,
            "maxLength": 80
          },
          "avatarUrl": {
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
    }
  },
  "required": [
    "id",
    "createdAt",
    "displayName",
    "links"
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
    "displayName": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80
    },
    "avatarUrl": {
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

## device-request

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/device-request",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "hostname": {
      "anyOf": [
        {
          "type": "string",
          "minLength": 1,
          "maxLength": 253
        },
        {
          "type": "null"
        }
      ]
    },
    "ip": {
      "anyOf": [
        {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        {
          "type": "null"
        }
      ]
    },
    "location": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "city": {
              "type": "string",
              "minLength": 1,
              "maxLength": 100
            },
            "region": {
              "type": "string",
              "minLength": 1,
              "maxLength": 100
            },
            "country": {
              "type": "string",
              "minLength": 1,
              "maxLength": 100
            }
          },
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    },
    "requestedAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    }
  },
  "required": [
    "hostname",
    "ip",
    "location",
    "requestedAt"
  ],
  "additionalProperties": false
}
```

## takeover-offer

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/takeover-offer",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "identity": {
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
        "displayName": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "avatarUrl": {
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
    },
    "account": {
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
              "displayName": {
                "type": "string",
                "minLength": 1,
                "maxLength": 80
              },
              "avatarUrl": {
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
        "plugins": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "devices": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "id",
        "createdAt",
        "displayName",
        "links",
        "plugins",
        "devices"
      ],
      "additionalProperties": false
    },
    "refusal": {
      "anyOf": [
        {
          "type": "string",
          "enum": [
            "account_not_empty",
            "provider_already_linked"
          ]
        },
        {
          "type": "null"
        }
      ]
    },
    "expiresAt": {
      "type": "string",
      "format": "date-time",
      "pattern": "^(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))T(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d)))$"
    }
  },
  "required": [
    "identity",
    "account",
    "refusal",
    "expiresAt"
  ],
  "additionalProperties": false
}
```

## plugin-entry

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/plugin-entry",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "name": {
      "type": "string"
    },
    "spec": {
      "type": "string"
    },
    "source": {
      "type": "string",
      "enum": [
        "registry",
        "git"
      ]
    },
    "location": {
      "type": [
        "string",
        "null"
      ]
    },
    "enabled": {
      "type": "boolean"
    }
  },
  "required": [
    "name",
    "spec",
    "source",
    "location",
    "enabled"
  ],
  "additionalProperties": false
}
```

## plugin-list

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/plugin-list",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "revision": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "plugins": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "name": {
            "type": "string"
          },
          "spec": {
            "type": "string"
          },
          "source": {
            "type": "string",
            "enum": [
              "registry",
              "git"
            ]
          },
          "location": {
            "type": [
              "string",
              "null"
            ]
          },
          "enabled": {
            "type": "boolean"
          }
        },
        "required": [
          "name",
          "spec",
          "source",
          "location",
          "enabled"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "revision",
    "plugins"
  ],
  "additionalProperties": false
}
```

## plugin-list-put

```json
{
  "$id": "https://schemas.cordis-accounts.invalid/plugin-list-put",
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "plugins": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "name": {
            "type": "string"
          },
          "spec": {
            "type": "string"
          },
          "source": {
            "type": "string",
            "enum": [
              "registry",
              "git"
            ]
          },
          "location": {
            "type": [
              "string",
              "null"
            ]
          },
          "enabled": {
            "type": "boolean"
          }
        },
        "required": [
          "name",
          "spec",
          "source",
          "location",
          "enabled"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "plugins"
  ],
  "additionalProperties": false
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
