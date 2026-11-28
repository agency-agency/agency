<!-- Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/boot/app-boot/README.md -->
<!-- Ported: the profile layout, layer order and the startup failure matrix, restated for `agency serve`; the profile watch and `agency plugin` sections added (F32). -->

# @factory-floor/boot

The launcher behind `agency serve`. It boots one Cordis Loader with one root Include over a profile's empty root
config and its ordered patch layers, audits the settled tree, and owns the process: signals, fail-loud exits and
recomposition.

```
agency serve --profile <name|dir> [--patch <file>]... [--require <id>]... [--no-watch] [--dump-config]
agency --dump-config --profile <name|dir> [--patch <file>]...
agency plugin --profile <name|dir> [ls | add <spec>... | remove <spec>...]
```

`bin/agency` runs it as `node --expose-internals --experimental-transform-types …`. The `--expose-internals`
flag must be a literal argv flag (cordis-node24 G6).

## Profiles

`--profile floor` is `$AGENCY_FLOOR_HOME/profiles/floor` (default home `~/.local/state/agency-floor`). An argument
with a `/` is a profile directory. `agency serve` creates a missing *named* profile with the default bundles
(`@agency/bundle-core`, `@factory-floor/bundle-base`: no web panel); it never creates a directory profile, and
`--dump-config` never writes anything.

```
profiles/<name>/
  package.json        {"type": "module", "agency": {"profile": {"bundles": [ordered bundle names]}}}
  cordis.yml          the empty root `[]`, rewritten on every boot (edit cordis.patch.yml instead)
  cordis.patch.yml    the profile's own layer; an absent file is an empty layer
  node_modules        a link to the CLI package's node_modules (a real directory is left alone)
```

A bundle is a package whose manifest says `"agency": {"bundle": {"patch": "./cordis.patch.yml", "required": [ids]}}`
(`patch` may be a list). A bundle name resolves from the profile directory, then from the CLI installation; a name
starting with `.` or `/` is a bundle directory relative to the profile.

## Layers

The root Include receives the patches of, in order:
1. each bundle in `agency.profile.bundles`, each of its patch files in order;
2. the profile's `cordis.patch.yml`;
3. each `--patch` overlay, in argv order.

There is no home layer. Patch semantics are include 1.1.0's `applyEntryPatches`, imported, not re-implemented:
`- insert: [rows]` appends at the root, `- id: X, <keys>` overrides those keys, `config` replaces the whole config,
a `name` is an assertion, a missing id is a warning. Rules the launcher adds, each failing loud at load:
- a patch file is a YAML list (an empty layer is `[]`, a comments-only file is refused);
- every inserted row has a string `id` without `:` (the Loader's path separator) and a `name`;
- a row named by a path (`./x.ts`, `../x.ts`, `/abs/x.ts`) loads from beside the patch file that inserts it.

`!!js` values see the row's context: `ctx.get('profileContext')`, `agencyHomePath('a', 'b')` (= `<home>/a/b`),
`process.env`. `ctx.profileContext` is `{name, dir, home, rootPath, patchPath, overlayPaths, bundles, required}`.

## Startup and reload failures

Required rows are the union of every bundle's `agency.bundle.required` and the `--require` flags. The root Include
is always required.

| Failure | Optional row at startup | Required row at startup | After a recompose (SIGHUP or the watch) |
|---|---|---|---|
| A profile or bundle manifest, or a layer file, is missing, unreadable or malformed; a bundle does not resolve; a row has no id | `start_failed`, exit 1 | `start_failed`, exit 1 | Reported; the running tree is kept |
| Module import fails or module evaluation throws | Warn with the import error; continue | `start_failed` listing every inactive row, dispose, exit 1 | Warn; siblings keep running |
| `apply()` throws (sync or async), or `!!js` config evaluation throws | Warn with the error; continue | `start_failed`, dispose, exit 1 | Warn |
| `disabled: !!js` evaluation throws | A failure, not a disabled row: warn | `start_failed`, exit 1 | Warn |
| An injected service is unavailable | Warn "pending (waiting for service: …)"; it activates once a provider appears | `start_failed`, exit 1 | Warn |
| A required id that no layer inserts | n/a | `start_failed`, exit 1 | Warn |
| A row is explicitly disabled | Ignored | Warn "required row X is disabled"; continue | Ignored |
| An unhandled rejection or uncaught exception, at any time | `agency: fatal …` (one line), release bounded at 2 s, exit 1 | same | same |

Every inactive row is reported, required or not: a row whose import fails has no fiber and logs nothing on its own
(cordis-node24 G4). Patch warnings (a missing id) are printed by the launcher, since the Include logs them only
through `ctx.logger`, which has no exporter until a logger row mounts.

## Signals and exit codes

| Event | Result |
|---|---|
| SIGTERM | dispose the tree, exit 0 (bounded at 5 s; a second signal exits at once) |
| SIGINT | dispose, exit 130 |
| SIGHUP | re-read every layer, one `entry.update` on the root Include (rows reconcile by id) |
| a watched profile file changes | the same recompose, once the write settles (see Profile watch) |
| HMR full-reload request (`loader.exit()`) | dispose, exit 75 so systemd restarts the unit |
| `hmr/reload` | rows left FAILED are toggled disabled and enabled again (the hmr 1.1.0 service-collision heal, cordis-node24 G1) |
| startup audit failure | `agency: start_failed: …`, exit 1 |
| usage mistake | exit 2 |

`serve` keeps the process alive for the root context's lifetime, so an empty profile serves until signalled.

A runtime `loader.update` on a patch-owned row changes only the in-memory patch, and the next recompose reverts it
(cordis-node24 G8). A config editor writes the profile's `cordis.patch.yml`; the watch recomposes (SIGHUP does the
same at once, and is the way with `--no-watch`).

## Profile watch

Ported from DSH hmr's profile half (`packages/boot/hmr/src/watch-config.ts`). Unless `--no-watch`, `serve` watches
the profile's `package.json`, its `cordis.patch.yml` and each `--patch` overlay with chokidar 4.0.3
(`awaitWriteFinish`: an event comes once the file has been stable for 2 s, so a half-written file is never read).
Each file is watched exactly, with its parent chain and none of its siblings; a file that appears later is seen.

- A change queues the SIGHUP recompose. Recomposes, hmr heals and watch events share one queue, so tree changes
  never interleave; requests that arrive while one is queued join it.
- A watch event recomposes only when the inputs differ from the ones the running tree was composed from: the
  manifest's `agency.profile.bundles` (a pnpm edit of `dependencies` changes nothing) and the text of the other
  files. The watcher's first event, a touch and a rewrite of the same text do nothing. SIGHUP always recomposes.
- A recompose that fails (a broken layer, a removed overlay, an unparsable manifest) prints
  `agency: recompose failed: …` and keeps the running tree. The next change that composes applies.
- The ready line is preceded by `agency: watching profile <name>: package.json, cordis.patch.yml[, overlays]`. A file
  that cannot be watched (an inotify limit) is a warning, never a start failure.
- Bundle patch files are not watched: they belong to installed packages. SIGHUP re-reads them.
- Each recompose prints `agency: recomposed profile <name> (<triggers>): <row>:<state> …`.

## `agency plugin`

Edits a profile's `agency.profile.bundles` (ported from DSH `apps/cli/src/plugin.ts` and plugin-manager's
`reconcile()`). It runs locally: it never talks to a floor. A serving floor sees the manifest change through its
profile watch and recomposes.

| Spec | What happens |
|---|---|
| a directory: `./x`, `../x`, `/x`, `~/x` (against the caller's cwd) | must hold a package.json that declares `agency.bundle.patch`; its absolute path joins the list |
| a bundle name the profile or the CLI installation already resolves (`@factory-floor/bundle-chat`) | joins the list; nothing is installed |
| anything else (`name@version`, `file:`, `link:`, `git+…`, a name nothing resolves) | `pnpm add <spec>` in the profile directory, then each new dependency that declares `agency.bundle` joins the list (DSH reconcile); others are reported as plain dependencies |

- **pnpm runs only in a profile that owns its `node_modules`.** A profile `agency serve` prepared links
  `node_modules` to the CLI installation's, and pnpm there would rewrite the installation a running floor loads its
  rows from, so that case is refused (exit 1) and nothing changes.
- The new list is composed before it is written; a list that does not compose is refused and the manifest is left
  as it was. The write is a rename, so the watch never reads half a file. Other manifest fields are kept.
- `remove` takes the spec as listed (a name, or a directory that resolves to the listed one). The list is written
  first, so the floor drops the rows before pnpm removes a package the profile installed. A bundle the profile does
  not list exits 3.
- `ls` (the default) prints the bundles and the composed row ids. `add` of a listed bundle is a no-op.
- `add` creates a missing *named* profile as `agency serve` would; `ls`, `remove` and directory profiles never create.
- Runs on one profile are serialised by a lock on its `package.json` (proper-lockfile, `package.json.lock`).
- Output: `profile <name>: bundles …`, then `rows added: …` / `rows removed: …`. Exit 0; 1 refused or failed;
  2 usage; 3 not listed.
