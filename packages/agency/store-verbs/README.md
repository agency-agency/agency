# @agency-agency/store-verbs

Donor: DSH's `plugin_market` tool (`packages/boot/plugin-market/src/tools.ts` at `841f76d3`: the three action names, their parameters, the page defaults and `canListIndex`) and the plugin market's own public methods. See the first lines of `src/index.ts`.

The store verbs of the agency command, registered on the command table of a running core by a plugin that injects `commands` and `pluginMarket` (the verbs leave the table while the store row is off).

| Command | Calls |
|---|---|
| `plugin_market.list_indexes` | `listIndexes()`, less an invalid `git+` address (dsh's `canListIndex`: it may hold credentials) |
| `plugin_market.list_plugins [<target>] [--query] [--offset] [--limit]` | `search(target, { text, sort, offset, limit })` |
| `plugin_market.list_versions [<target>] <name>` | `entry(target, name)` |
| `plugin_market.show <name> [--index] [--version]` | `entry`, `readEntryDetail`, agency's index (standing and the members the market's parser drops) |
| `plugin_market.install <name> [--index] [--version]` | the command table's `install_bundle`, with the listed spec, `--registry` and `--expected` |

Without an index, each verb reads agency's index (`AGENCY_INDEX_URL` of `@agency-agency/repo-facts`, or the `AGENCY_INDEX_URL` environment variable the core started with; the row has no config). See `docs/store.md`. A lone first argument that does not start as an index address does (`https://`, `http://`, `git+https://`, `git+ssh://`) is the plugin name of `list_versions` and, without `--query`, the query of `list_plugins` (`agency plugin_market.list_plugins example`).

The list of indexes is changed with `agency settings.update plugin-market --patch '{"indexes":["<url>"]}'`. A listed version carries `install: { spec, registry? }`; `plugin_market.install` does `agency install_bundle <spec> [--registry <registry>] --expected '{"name":"<name>","version":"<version>"}'`, and a package that is not the one expected is undone and refused.
