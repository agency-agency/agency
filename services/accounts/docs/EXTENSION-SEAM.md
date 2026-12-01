# account-state/v1 and the open-account action

Contract version 1, written 2026-11-04. This file is portable. It names no host, path or person.

The extension is not an identity store. It shows account state and can open the account page. That is the whole seam.

## 1. Parties

- **Host**: a running DSH/Cordis host with the accounts host plugin loaded. It owns the device credential and talks to the account service. It serves two things for this seam: `GET <hostBaseUrl>/account-state/v1` and the page `<hostBaseUrl>/account`.
- **Extension**: a browser extension (MV3). It knows one `hostBaseUrl`, polls the state route, renders it, and opens the account page in a top-level tab.
- **Service**: the shared account service. The extension never talks to it.

## 2. The state document

Media type `application/json`. All fields present; nullable fields are `null`, not omitted. Unknown fields must be ignored by the reader.

```json
{
  "v": 1,
  "state": "signed-out",
  "account": null,
  "device": null,
  "capabilities": [],
  "lastError": null,
  "host": { "version": "0.2.2-alpha.3", "platform": "linux" },
  "openAccount": { "path": "/account", "sections": ["sign-in", "devices", "links", "profile"] },
  "updatedAt": "2026-11-04T22:00:00Z"
}
```

### 2.1 JSON Schema (draft 2020-12)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "urn:cordis:account-state:v1",
  "type": "object",
  "required": ["v", "state", "account", "device", "capabilities", "lastError", "host", "openAccount", "updatedAt"],
  "properties": {
    "v": { "const": 1 },
    "state": { "enum": ["signed-out", "signing-in", "signed-in", "device-registered", "error"] },
    "account": {
      "oneOf": [
        { "type": "null" },
        {
          "type": "object",
          "required": ["id", "displayName"],
          "properties": {
            "id": { "type": "string", "pattern": "^acct_[A-Za-z0-9]{16,40}$" },
            "displayName": { "type": "string", "minLength": 1, "maxLength": 80 }
          },
          "additionalProperties": false
        }
      ]
    },
    "device": {
      "oneOf": [
        { "type": "null" },
        {
          "type": "object",
          "required": ["id", "platform", "label"],
          "properties": {
            "id": { "type": "string", "pattern": "^dev_[A-Za-z0-9]{16,40}$" },
            "platform": { "enum": ["linux", "darwin"] },
            "label": { "type": "string", "maxLength": 80 }
          },
          "additionalProperties": false
        }
      ]
    },
    "capabilities": {
      "type": "array",
      "uniqueItems": true,
      "items": { "type": "string", "pattern": "^[a-z]+(\\.[a-z0-9-]+)+$" }
    },
    "lastError": {
      "oneOf": [
        { "type": "null" },
        {
          "type": "object",
          "required": ["code", "message"],
          "properties": {
            "code": { "enum": ["service-unreachable", "revoked", "code-expired", "denied", "host-misconfigured", "unknown"] },
            "message": { "type": "string", "maxLength": 200 }
          },
          "additionalProperties": false
        }
      ]
    },
    "host": {
      "type": "object",
      "required": ["version", "platform"],
      "properties": {
        "version": { "type": "string" },
        "platform": { "enum": ["linux", "darwin"] }
      },
      "additionalProperties": false
    },
    "openAccount": {
      "type": "object",
      "required": ["path", "sections"],
      "properties": {
        "path": { "const": "/account" },
        "sections": { "type": "array", "items": { "enum": ["sign-in", "devices", "links", "profile"] } }
      },
      "additionalProperties": false
    },
    "updatedAt": { "type": "string", "format": "date-time" }
  },
  "additionalProperties": true
}
```

### 2.2 States

| `state` | Meaning | `account` | `device` | `lastError` |
|---|---|---|---|---|
| `signed-out` | The host holds no account session and no device credential. First-party use is unaffected. | `null` | `null` | `null`, or the reason the last session ended (`revoked`, `denied`) |
| `signing-in` | The host has started a device-authorization flow and is waiting for approval in a browser. The user code is **not** in this document; the host page shows it. | `null` | `null` | `null` |
| `signed-in` | The host has an account session but has not yet confirmed its device registration (transitional; usually a few seconds). | set | `null` | `null` |
| `device-registered` | Steady signed-in state. The host holds a revocable device credential and has reported its platform and capabilities. | set | set | `null` |
| `error` | The host could not determine or keep its state. The previous `account`/`device` may still be shown if the host still holds them. | set or `null` | set or `null` | set |

`capabilities` is non-empty only in `device-registered`. v1 names: `account.manage`, `profile.restore`, `desktop.wlroots`. Readers ignore names they do not know. A `darwin` host reports no `desktop.*` capability; this is the truthful platform report, not an error.

`account.id` and `device.id` are opaque identifiers minted by the service. They are not provider ids, not emails, not hostnames, and never change for the life of the account or device.

## 3. How the extension obtains it

### 3.1 Request

```
GET {hostBaseUrl}/account-state/v1
Accept: application/json
```

- `fetch(url, { credentials: "omit", cache: "no-store" })`. No cookie, no bearer token, no body. The document carries nothing that needs a credential.
- `hostBaseUrl` is `http://` or `https://`, user-entered in the extension's options, stored in `chrome.storage.local` under `account.hostBaseUrl`, narrowed with `chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })` because the extension runs content scripts on ordinary pages. Never `storage.sync`. Default `http://127.0.0.1:3080`.
- The extension needs host permission for `hostBaseUrl` (an optional host permission requested when the user saves it), and no `identity` permission.
- Polling: once when a surface (popup, side panel, new tab) opens; then at most every 30 s while a surface is visible; `If-None-Match` with the `ETag` the host returns. Nothing polls in the background with no surface open.

### 3.2 Response

```
200 OK
Content-Type: application/json
Cache-Control: no-store
ETag: "<hash of body>"
Vary: Origin
Access-Control-Allow-Origin: chrome-extension://<the configured extension id>   (only when allowed)
```

`304 Not Modified` on a matching `If-None-Match`. `503` with the same JSON shape and `state: "error"` when the host plugin is loaded but cannot answer.

### 3.3 Origin rules, and the fence fact

- DSH's own API refuses any request whose `Origin` is not `http(s)` and refuses `sec-fetch-site: cross-site`. A request from an extension page carries a `chrome-extension://<id>` `Origin`, so **the extension can never call DSH's `/api` directly**, and this contract does not try. The state route lives outside `/api`, is registered by the host plugin, and applies its own rules below.
- The host keeps an allowlist `accountState.allowedExtensionOrigins` (exact `chrome-extension://<id>` values; no wildcards). A request whose `Origin` is on the list gets `Access-Control-Allow-Origin: <that exact origin>`. Any other `Origin`, or no `Origin`, gets the body with no CORS header. The body is the same in both cases: the allowlist controls who can *read it from a browser context*, not what is in it.
- Only `GET` and `HEAD`. Preflight (`OPTIONS`) is answered with `Allow: GET, HEAD` and the same allowlist logic; no custom request headers are needed, so no preflight is normally sent.
- The route is served on the host's single listener. Over an address fronted by a private-network proxy the same rules hold; the extension's `hostBaseUrl` is then that `https://` name.

### 3.4 Failure mapping in the extension

| Observation | Shown as |
|---|---|
| Network error, timeout (>5 s) | `error` with code `host-unreachable` (extension-local code; not in the host's enum) |
| CORS failure (opaque response) | `error` with code `host-refused`: "this extension is not on the host's allowlist" |
| Non-JSON or schema-invalid body | `error` with code `host-incompatible`; show `host.version` if parseable |
| `v` other than `1` | treat as `host-incompatible`; do not guess |

The extension never retries faster than the poll rule and never falls back to another route.

## 4. The open-account action

The extension's message format is `{ v: 1, action, id, data }`. The account family contributes one action:

```json
{ "v": 1, "action": "account.open", "id": "<uuid>", "data": { "section": "devices" } }
```

- `data.section` is optional and one of `openAccount.sections` from the last state document; unknown values are dropped.
- Effect: `chrome.tabs.create({ url: hostBaseUrl + openAccount.path + (section ? "#" + section : "") })`. Always a **top-level tab** in the current window. Never an iframe, never a side panel, never a `<webview>`: the host's browser cookie is `SameSite=Strict` and `HttpOnly`, so only a top-level navigation on the host's own origin can carry it.
- If no state document has been received yet, `openAccount.path` defaults to `/account`.
- If the host's cookie has lapsed, the host page itself says how to get the launch link again. The extension cannot mint it and must not try.
- The action is available in every state, including `error`.
- Reply: `{ v: 1, id, ok: true, data: { tabId } }` or `{ v: 1, id, ok: false, error: "no-host-configured" }`.

The command palette entries that call it: "Account: open", "Account: devices", "Account: sign in on this device" (`section: "sign-in"`). That is the full list.

## 5. Fixtures

One file per state in `fixtures/account-state/v1/`. Readers must render each without error. These are **fixtures**: they prove rendering and parsing, never a live sign-in.

`signed-out.json`
```json
{ "v": 1, "state": "signed-out", "account": null, "device": null, "capabilities": [], "lastError": null,
  "host": { "version": "0.2.2-alpha.3", "platform": "linux" },
  "openAccount": { "path": "/account", "sections": ["sign-in"] }, "updatedAt": "2026-11-04T22:00:00Z" }
```

`signing-in.json`
```json
{ "v": 1, "state": "signing-in", "account": null, "device": null, "capabilities": [], "lastError": null,
  "host": { "version": "0.2.2-alpha.3", "platform": "linux" },
  "openAccount": { "path": "/account", "sections": ["sign-in"] }, "updatedAt": "2026-11-04T22:00:05Z" }
```

`signed-in.json`
```json
{ "v": 1, "state": "signed-in",
  "account": { "id": "acct_7Qm2kXb9Lw4Rt1Zp", "displayName": "Fixture Person" },
  "device": null, "capabilities": [], "lastError": null,
  "host": { "version": "0.2.2-alpha.3", "platform": "linux" },
  "openAccount": { "path": "/account", "sections": ["devices", "links", "profile"] }, "updatedAt": "2026-11-04T22:00:31Z" }
```

`device-registered.linux.json`
```json
{ "v": 1, "state": "device-registered",
  "account": { "id": "acct_7Qm2kXb9Lw4Rt1Zp", "displayName": "Fixture Person" },
  "device": { "id": "dev_3Hn8vQw2Ls6Yc0Ka", "platform": "linux", "label": "fixture-host-a" },
  "capabilities": ["account.manage", "profile.restore", "desktop.wlroots"], "lastError": null,
  "host": { "version": "0.2.2-alpha.3", "platform": "linux" },
  "openAccount": { "path": "/account", "sections": ["devices", "links", "profile"] }, "updatedAt": "2026-11-04T22:00:34Z" }
```

`device-registered.darwin.json`
```json
{ "v": 1, "state": "device-registered",
  "account": { "id": "acct_7Qm2kXb9Lw4Rt1Zp", "displayName": "Fixture Person" },
  "device": { "id": "dev_9Pz1aRt5Mk3Xe7Bv", "platform": "darwin", "label": "fixture-mac" },
  "capabilities": ["account.manage", "profile.restore"], "lastError": null,
  "host": { "version": "0.2.2-alpha.3", "platform": "darwin" },
  "openAccount": { "path": "/account", "sections": ["devices", "links", "profile"] }, "updatedAt": "2026-11-04T22:00:34Z" }
```

`error.service-unreachable.json`
```json
{ "v": 1, "state": "error",
  "account": { "id": "acct_7Qm2kXb9Lw4Rt1Zp", "displayName": "Fixture Person" },
  "device": { "id": "dev_3Hn8vQw2Ls6Yc0Ka", "platform": "linux", "label": "fixture-host-a" },
  "capabilities": [],
  "lastError": { "code": "service-unreachable", "message": "The account service did not answer for 60 s. The desk keeps working." },
  "host": { "version": "0.2.2-alpha.3", "platform": "linux" },
  "openAccount": { "path": "/account", "sections": ["devices"] }, "updatedAt": "2026-11-04T22:05:00Z" }
```

`signed-out.revoked.json`
```json
{ "v": 1, "state": "signed-out", "account": null, "device": null, "capabilities": [],
  "lastError": { "code": "revoked", "message": "This device was revoked from another device." },
  "host": { "version": "0.2.2-alpha.3", "platform": "linux" },
  "openAccount": { "path": "/account", "sections": ["sign-in"] }, "updatedAt": "2026-11-04T22:06:00Z" }
```

A fixture host (`fixtures/account-state/v1/serve.mjs`) serves these on a loopback port with the headers of §3.2 and an allowlist from argv, so the extension's `proof:fixture` script can exercise the allowed and refused paths without any real host.

## 6. What the extension must never store or do

Never store, in any storage area, log or message:
- a device credential, service session, bearer token, refresh token, or the host's browser cookie;
- the host's launch token or any URL containing it;
- a provider id (Google `sub`, GitHub numeric id), a provider login, an email address, or an avatar URL;
- the user code of a device-authorization flow.

May store:
- `account.hostBaseUrl` and `account.allowedExtensionOriginsHint` (its own id, for the options page) in `storage.local`, narrowed to trusted contexts;
- the last state document, in `storage.session` only, for instant rendering before the next poll.

Never do:
- start a provider sign-in itself, hold `identity` permission, or call `chrome.identity.*` for this seam;
- call DSH's `/api` or any host route other than `/account-state/v1`;
- embed the account page anywhere but a top-level tab;
- sync anything through `storage.sync`;
- treat a fixture as proof that a person signed in.

## 7. Versioning

- `v` is an integer. Additive changes (new optional fields, new capability names, new `lastError` codes) keep `v: 1`; readers ignore what they do not know, and the `lastError.code` and `state` enums are the only closed sets. A change to a closed set or to the request path is `account-state/v2` at `/account-state/v2`, served beside v1 for at least one release.
- The host advertises nothing else about the account. The account page is the only place with more detail, and it belongs to the host, not the extension.
