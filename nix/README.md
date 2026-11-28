# Nix

`flake.nix` exports the floor as a package and a Home Manager module. Nothing here is wired into a home configuration yet.

| Output | What |
|---|---|
| `packages.<system>.default` | `nix/package.nix`: `bin/agency`, `bin/agency-service`, `bin/floor-say` |
| `homeManagerModules.default` | `nix/module.nix`: `services.factory-floor`, the unit a home configuration declares |
| `checks.<system>.{package,boot,module}` | `nix/checks.nix`: the package with its install check, a boot of the floor, the unit contract |

## The package

- **Source tree.** The floor runs its TypeScript from source, as a checkout does:
  - The package keeps the pnpm workspace in `lib/factory-floor`: `packages/`, the root `node_modules`, `bin/`.
  - `@factory-floor/*` links resolve into `packages/`, outside `node_modules`. Node refuses to strip types under
    `node_modules`, so a `pnpm deploy` tree would not import.
- **Wrappers.** `bin/agency` runs the package's node with `--expose-internals --experimental-transform-types`, as
  literal argv. Node refuses `--expose-internals` in `NODE_OPTIONS`, and the Cordis Loader enables HMR only when it
  sees that exact spelling. `bin/agency-service` wraps the repo's own launcher, with `AGENCY_NODE` pinned to the
  package's node.
- **Dependencies.**
  - `fetchPnpmDeps` uses `fetcherVersion = 4`, and its hash is fixed against the locked nixpkgs (`f36469d`: node 24.19,
    pnpm 11.25).
  - A consumer must not make `nixpkgs` follow its own: another pnpm fetches to another hash.
  - When `pnpm-lock.yaml` changes, rebuild it and copy the `got:` value (the rule is in `docs/conventions.md`, "Nix and the lock file").
- **Full install, not `--prod`.** The plugin packages hold `@deepseek-ai/cordis` as a peer plus a devDependency, so
  a prod install links no cordis into them. The closure is about 400 MiB, node included.
- **Read-only at run time.** Profiles, the Loader's `.cordis/resolve.mjs`, the chat page client, the database and the
  MCP configs all live in the directories the unit names.

## The module

**Checkout mode.** With `package = null`, the module runs `bin/agency-service` from `checkout` (default `~/agency/agency-agency/agency`, this repository's clone). Given the old repository's path as `checkout` and the same `pkgs`, it renders the `factory-floor.service` unit of the author's own home configuration as it was before the switch:
- the same `FACTORY_FLOOR_*` and `HC_BIN` environment;
- the same `UnsetEnvironment` list;
- `RestartPreventExitStatus=78` and `X-SwitchMethod=keep-old`;
- the same launcher, down to its store path.

Only `Documentation=` differs, and it is an option.

**Store mode.** This is the default. `entry` and `ConditionPathExists` name the package's `bin/agency-service`, and
`installPackage` puts `agency` on PATH.

**Additions.** Each is inert at its default:

| Option | What it does |
|---|---|
| `overlay` | A list of patch entries, written to the store as JSON and passed as `--patch <file>`. It applies after the profile's own `cordis.patch.yml`. |
| `require` | Each id becomes `--require <id>`. |
| `bundles` | The launcher rewrites `<workDir>/profiles/floor/package.json` from the store before every start. |
| `hcPackage` | Defaults to `pkgs.llm-agents.herdr-core or null`. |
| `unsetEnvironment`, `documentation` | Override the unit's lists. |

## Build

Check `df -h /nix` first and stop under 25 GB free. Then build the package and its three checks:

```sh
nix build --no-link .#packages.x86_64-linux.default .#checks.x86_64-linux.boot .#checks.x86_64-linux.module .#checks.x86_64-linux.package
```
