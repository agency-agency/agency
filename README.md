<!-- Donor: the README.md of agency-agency/agency at 0c1631b, rewritten for this workspace. -->
# agency

agency is a command-line program that runs one [Cordis](https://github.com/cordiverse/cordis) application, the core,
from a profile kept in its home (`~/.agency/core` by default), and a second `agency` call talks to the running core
over a Unix socket. Everything the core does comes from plugins: npm packages installed into the profile with pnpm,
which load, reload when their source changes, and are switched off, updated or removed while the core keeps running.
The boot, profiles, plugin manager, hot reload and launcher are lifted from
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and kept as close to it as agency allows;
[VENDORED.md](VENDORED.md) records what was taken and every change made to it. agency carries no agent runtime, model
code or web server. It is MIT-licensed; see [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Build from a checkout

`scripts/with-node` runs a command with the Node and pnpm agency is built with: in the flake's dev shell when `nix` is
present, else on the `PATH`'s own (Node 24.22.3 or newer, or 26.13.1 or newer, and pnpm 11).

```sh
git clone https://github.com/agency-agency/agency.git
cd agency
scripts/with-node pnpm install --frozen-lockfile
scripts/with-node pnpm run build
```

The launcher is then `apps/cli/lib/bin.js`. It runs with `--expose-internals`: the lifted profile resolver and hot
reload reach Node's internals through that flag (VENDORED.md, P2 and P7), which is why Node prints one
`internal/test/binding` warning at start. In a shell, from the checkout (`scripts/with-node` finds the Node to run it
with, as above):

```sh
alias agency="$PWD/scripts/with-node node --expose-internals $PWD/apps/cli/lib/bin.js"
```

## Run

```sh
agency
```

starts a core on the profile `default`; the first start creates `~/.agency/core` with that profile. Set `AGENCY_HOME`
to use another home. The core prints what its plugins log on its standard output (one line, `[I] hmr watching []`, on a
normal start) and stops on Ctrl-C or SIGTERM. A second `agency` call with a command reaches the running core:

```sh
agency tree
agency list_bundles
agency status
```

`agency tree` lists every plugin entry the core has, with its phase and, for one that failed, its error; a bundle
switched off has no entries, and `agency list_bundles` lists it with `"enabled": false`. `agency --help` prints the
launcher's own usage and options, and no commands. `agency <command> --help`, for example `agency install_bundle --help`,
prints that command's summary, arguments and flags; with no command, or one the core does not have, it prints the client's
flags and the commands the running core has, each with its summary. An unknown command prints `agency: no command <name>`
and the same list, and exits 1. With no core running, every command exits 1 with `failed to connect to local agency core;
it doesn't appear to be running`.

An answer is printed as a table or as JSON. A change that did not take effect (an install that was refused or asks for
approval, a switch that is not allowed, a plugin that did not activate) exits 1 and is said in words on stderr; `--json`
prints the whole answer as JSON instead, on stdout.

### Plugins from a checkout

A folder with a `package.json` that names a Cordis patch (`agency.bundle.patch`) is a bundle. Install it by its
absolute path, then switch it off and on, or remove it, by the package name `agency list_bundles` prints:

```sh
agency install_bundle /absolute/path/to/my-plugin
agency set_bundle my-plugin --no-enabled
agency set_bundle my-plugin --enabled
agency remove_bundle my-plugin
```

`agency set_plugin <entry id> --no-enabled` does the same for one row, by the entry id `agency tree` prints.

How to write a plugin, its commands and settings, and the services it can use: [docs/plugins.md](docs/plugins.md).

### Hot reload of a checkout

`agency install_bundle /absolute/path/to/my-plugin` also leaves the folder watched by hot reload: it adds the folder to
the hot reload row's roots in the profile, which applies while the core runs and holds after a restart. `agency
remove_bundle my-plugin` stops the watching and removes the plugin's link under the profile's `node_modules`.

An edit under the folder then replaces the plugin in place. An edit whose code throws leaves the previous code running and
prints the error on the core's output; the next good edit reloads again.

### Plugins from a repository, and the store

A plugin is a Git repository whose `package.json` declares `agency.bundle`. Install it by pointing at it:

```sh
agency install_bundle owner/repo           # the newest version tag, else the head of the default branch
agency install_bundle owner/repo@v1.2.0    # or owner/repo#<ref>: a tag, a branch or a full commit
agency install_bundle https://host/owner/repo
agency install_bundle https://host/owner/repo#v1.2.0   # an address takes its ref after #
```

Before the plugin manager runs, agency resolves the ref to a full commit and reads `package.json` at that commit
without running any of the repository's code. The profile then holds the spec pinned to that commit
(`github:owner/repo#<commit>`, or `git+https://host/owner/repo.git#<commit>`), which an account can carry. A package
that declares `dsh.bundle` and no `agency.bundle` is a DSH plugin: from a repository, a registry or a folder it is
refused before anything is installed; a tarball's package.json is read only when pnpm installs it, and the plugin
manager then refuses it as declaring no `agency.bundle`. A folder with no `package.json` or no `agency.bundle`, or a path with nothing there, is refused
the same way, before pnpm links anything.

agency ships the address of one curated index, agency's index (served at `https://store.agency.agency/index.json`). Where a plugin
stands is decided against that index alone, by repository and commit, never from the plugin's own text:

- **first-party**: agency's index lists that commit of the repository, and its owner is `agency-agency`; or lists a registry package of that name, exact version and integrity in the `@agency-agency` scope;
- **listed**: agency's index lists that commit of the repository;
- **third-party**: anything else that is not a folder: an unlisted repository or commit, a registry package agency's index does not list with that integrity, a tarball.

First-party and listed plugins, and folders, install in one step. A third-party plugin installs on a second call: the
first writes nothing, exits 1 and prints what was read (name, version, repository, publisher, commit, the rows its
patch adds, engines, peers, the scripts pnpm could run), the sentence "Plugins run on this machine with your
permissions. Make sure you trust where this one comes from." and the exact command to run, which carries
`--approve <token>` (with `--json`, the same facts as data under `error.approval`). `agency status` names the
third-party plugins of a signed-in server.

`agency plugin_market.list_plugins [--query <words>]`, `plugin_market.show <name>` and `plugin_market.install <name>`
read agency's index directly when no index is named (`AGENCY_INDEX_URL` is the one setting; the plugin market's list of
indexes serves only indexes you name); `plugin_market.install` goes through `install_bundle`, so the same rules
apply.
`agency update_bundle <name>` moves a listed plugin to the newest version agency's index lists, and one installed from a
branch to the head of that branch, with or without a new version ([docs/store.md](docs/store.md#updating-a-git-copy)); with nothing newer it
says the plugin is up to date and exits 0 (an already installed plugin stays a refusal that exits 1).

A registry package (`agency install_bundle <name>[@<version>]`) comes from the registry pnpm is configured with and
from no other: agency sets the plugin manager's `fallbackRegistries` to none, so a name that registry does not have
fails there and is asked of no mirror. `--registry <url>` names the one to ask instead. A plugin of the organisation that is also
published on the registry as `@agency-agency/<x>` can be installed as that built package or from its repository, built at
install; the two are not mixed by an update ([docs/store.md](docs/store.md#two-ways-to-install-one-plugin)).

A plugin whose code is built declares a `prepare` script, and pnpm builds it when it installs: a listed plugin in one
step, a third-party plugin in the two steps of any third-party install, the approving command allowing its build.

What a plugin repository holds, what a plugin that builds at install is allowed, where the index is and how to point a
core at another one (`AGENCY_INDEX_URL`), and every member of the index format: [docs/store.md](docs/store.md). How the
index is made and published, how a plugin gets listed and a third-party one approved, and how the service that serves it
is deployed and run: [docs/store-index.md](docs/store-index.md).

### An account

Everything works without one: every command, install and plugin works signed out, and the core sends nothing to the
account service until `agency login`. An agency account adds one thing, as a signed-in browser profile does over a guest
one: the plugin list follows the account. A server that is signed in writes its plugin list to the account after every
install, removal, update or on/off switch, and reads it at sign-in and at start, so a server that signs in with the same
account gets the same plugins installed, with no command and no restart. With the optional skills and keys plugins,
each agency's skills and the API keys, encrypted on the machine with a sync passphrase, follow the account too.
Nothing else does: no config, no other files.

```sh
agency login     # prints "To authenticate, visit:" and an address to open in any browser, waits, then prints "Success."
                 # signed in already, it says "Already signed in as <login>@github." and exits 0
agency status    # who is signed in, the service address, whether the plugin list is in sync, and the keys the
                 # account's plugins expect that this machine does not have; signed out it prints "Logged out." and exits 1
agency logout    # removes this server from the account and forgets its credential; the plugins stay installed
```

The keys `status` names are the secret fields a plugin declares in its settings that hold no value on this machine; only
plugins that are running are asked.

The account holds the GitHub or Google sign-in (the provider's id for you, your GitHub login, display name and avatar;
no e-mail address and no GitHub or Google token), the plugin list (each plugin's name, version or commit, where it comes
from, and whether it is on; a plugin installed from a folder is never listed, and an address with a token in it is never
sent), with the skills and keys plugins each agency's skills and the key set (names in the clear, values encrypted with
a passphrase the service never sees), the servers signed in (a generated name, the platform, the versions of agency and
Node.js, what the server reports it can do, when each was registered), one session for each browser and each server
signed in (when it started and when it ends, the IP address it signed in from and the name of the browser or program)
and a dated list of what happened to the account. While a sign-in waits for approval, the service also keeps the host
name the server sent, the address it called from and a rough location of that address, so that the approval page can
show which machine is asking; they go when the sign-in completes. On the server, the sign-in is one record,
`cordis-accounts/session`, in `<home>/.credentials.yaml` (mode 0600), which `agency logout` deletes. The privacy page,
<https://account.agency.agency/privacy>, says all of this in full, with what the service's host logs of each request,
and Delete account on the account page removes what the account holds.

The account service is `https://account.agency.agency`. To use another one, a self-hosted service or a test's, write
its address into `cordis-accounts.settings.json` at the root of the home: `{"serviceUrl": "https://accounts.example.org"}`.
Nothing else sets it: not a plugin's config, not the service's answers.

The hosted service is in `services/accounts`, beside the core and not part of it (VENDORED.md, "The account service").
The service that serves agency's index is in `services/store`, beside the core and not part of it, with its own
lockfile ([docs/store-index.md](docs/store-index.md)).

## Install with Nix

The flake has one package, `agency`, for `x86_64-linux`, `aarch64-linux` and `aarch64-darwin` (nixpkgs no longer
builds for Intel Macs; there, build from a checkout). It pins its own nixpkgs: do not make its `nixpkgs` input follow
yours, because the package's pnpm dependency hash is fixed against that pnpm.

```sh
nix build github:agency-agency/agency/<rev>#agency
./result/bin/agency
```

In a flake, as an input pinned by revision, with the package in Home Manager's `home.packages`:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/<rev>";
    home-manager.url = "github:nix-community/home-manager/<rev>";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";
    agency.url = "github:agency-agency/agency/<rev>";
  };
  outputs = { nixpkgs, home-manager, agency, ... }: {
    homeConfigurations.me = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      modules = [
        ({ pkgs, ... }: {
          home.packages = [ agency.packages.${pkgs.stdenv.hostPlatform.system}.agency ];
          home.username = "me";
          home.homeDirectory = "/home/me";
          home.stateVersion = "25.11";
        })
      ];
    };
  };
}
```

## Checks

```sh
git fetch origin upstream/dsh:upstream/dsh
./check
./check-runtime
scripts/with-node node scripts/prove --bin ./result/bin/agency
```

`./check` runs `scripts/lineage-check` (every lifted file equals dsh's at the pin but for the recorded edits in
VENDORED.md; it compares against the branch `upstream/dsh`), `scripts/check-boundary` (no agent, model, tool, sandbox,
web or gateway package is named or imported), the typecheck and the unit specs. `./check-runtime` builds the workspace
and runs the specs that start the built launcher, inside the isolation wrapper the script names, with a scratch home.
`scripts/prove` runs the proof suites against one binary and prints `line N: Done` or `line N: Not done: …` for each
line below. It needs the workspace installed and built and the `upstream/dsh` branch (line 12); the account service of
`services/accounts`, which line 10 starts, and `services/store`, which line 13 starts, have their own lockfiles, and
`scripts/prove` installs them first, as `./check-runtime` does.
Line 10 runs against the self-hosted account service on SQLite. To run it against the Cloudflare variant instead (the
Worker under workerd, as `wrangler dev --local` runs it, on a local D1 made by its migration; nothing is deployed and no
Cloudflare account is used):

```sh
AGENCY_ACCOUNTS_VARIANT=cloudflare scripts/with-node node scripts/prove packages/agency/bundle/tests/chain/line-10
```

## What is proved

Each line has a suite in `packages/agency/bundle/tests/chain/` named after it, or a check script.

1. `agency` starts a core, and a second `agency` call reaches it over the socket.
2. `agency tree` shows what is loaded. A plugin that fails to load is shown as failed with its cause, and the core
   keeps running.
3. A plugin in a checkout is installed with one `agency` verb and loads without a restart, on the launcher's one Cordis.
4. An edit to the plugin's source reloads it in place. An edit that throws leaves the core running, the failure shows
   in the core's output, and the fix recovers it.
5. The plugin is switched off, switched on, updated and removed, each without a restart; the protected rows cannot be
   switched off or removed.
6. A config change made through the plugin manager or the settings verb applies while running; the hand-edited overlay
   at the root of the core's home is honoured; a fresh home holds no prepared config.
7. Everything the core writes is inside its home, `~/.agency/core` by default, but for its socket and the socket's lock
   in the runtime folder, and pnpm's own store, cache and state; nothing is written elsewhere in `~/.agency` or into the
   checkouts.
8. Nothing agentic and no web host is in the core: `scripts/check-boundary` fails if such an import appears.
9. The store client lists and installs from an index in dsh's index format, signed out and signed in; a package that is
   not the one expected is refused.
10. Sign-in from the command line the way `tailscale login` works, sign-out, and status; the core works signed out and
    with the account service unreachable. An account knows which plugins are tied to it: a second device that signs in
    with the same account gets them installed by itself, against the real account service of `services/accounts` run
    locally. A server is signed out exactly when that service says its credential is gone (the server removed, its
    sign-in lapsed, the account deleted) and says which; any other 401 keeps it signed in.
11. The unit check and lines 1 to 10 and 12 pass on macOS, with plain Node and through Nix
    (`.github/workflows/macos.yml`, run by hand).
12. The lifted code differs from dsh only by the recorded edits (`scripts/lineage-check`), and a plugin that uses a
    service another plugin provides survives install, reload of the provider, off, on and remove.
13. The plugin store, against an index, repositories and a registry served on the machine: a fresh home names agency's
    index; the store verbs list it, show one entry with its standing, publisher, licence, commit and long description,
    and install it in one step; pointing `install_bundle` at a repository the index lists installs it pinned to a
    commit, from its default branch or a branch; one it does not list installs nothing until the printed command with
    its token is run, and a changed token is refused as stale; a package that declares only `dsh.bundle`, from Git or
    a registry, is refused before pnpm runs; `update_bundle` answers up to date, then moves to a newer listed version;
    with the index unreachable the plugin counts as third-party and the core and other commands go on; the store's
    rules refuse a path, an engine range and a short commit. A plugin whose code is built at install (a `prepare` script) installs and starts in one step when listed,
    and in the two steps of a third-party plugin, the approving command allowing its build; an update to a newer listed
    version builds it; one whose entry file is not at the commit and which has no `prepare` script is refused before
    pnpm runs; a build that fails, or ends without its entry file, is undone with words that name the plugin and the
    log, and the core keeps running with nothing selected.
