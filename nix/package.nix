# Derived from agency-agency/agency@0c1631b (nov-spike) nix/package.nix, which is derived from
# agency-agency/communications@6d6c0a9 (Apache-2.0): the fetchPnpmDeps/pnpmConfigHook shape, the pnpm 11 env and the
# makeWrapper line with --expose-internals kept. Changed: the repository is built with `pnpm run build` (tsc -b and
# tsdown) and runs from built JavaScript; the wrapper puts the pinned pnpm and Node on PATH for the plugin manager;
# the install check boots a core and reaches it over its socket; the account service under services/ is
# a separate workspace and is left out of both the dependency fetch and the build's sources.
#
# The package installs the whole built workspace as a checkout lays it out (the workspace packages are symlinks in
# node_modules), but for the plugin market generator under apps/: it is a repository tool that makes the store's index
# (scripts/store-index), run from a checkout, and nothing the launcher loads imports it. The development dependencies stay: the plugin packages list @deepseek-ai/cordis as a peer and a
# devDependency, so a production-only install links no cordis and the core does not start (measured). Nothing writes into it at run time: the core's
# files are under AGENCY_HOME, pnpm's own store and cache stay where pnpm puts them. The wrapper sets no home and
# writes no config. It turns pnpm's update notice off unless the caller sets it (pnpm_config_update_notifier, and
# npm_config_update_notifier as older pnpm reads it): the notice ends up in an install's answer, and its advice, to
# run pnpm's own installer, is wrong for the pnpm pinned here.
#
# --expose-internals is a literal argv flag: Node refuses it in NODE_OPTIONS. The recorded hot reload edit
# (VENDORED.md, packages/boot/hmr/src/package-manifest.ts) reads Node's binding under that flag, because the native
# addon fails on every Nix Node.
{
  lib,
  stdenv,
  nodejs_24,
  pnpm,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
}:
let
  node = nodejs_24;
  root = ../.;

  # What pnpm needs to resolve the install: the lockfile, the workspace file and every manifest. Used for the
  # dependency fetch only, so an edit to the sources does not fetch again.
  manifests = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (root + "/pnpm-lock.yaml")
      (root + "/pnpm-workspace.yaml")
      (lib.fileset.difference (lib.fileset.fileFilter (file: file.name == "package.json") root) (
        lib.fileset.maybeMissing (root + "/services")
      ))
    ];
  };

  # What the build reads: no package files of Nix, no CI, no build outputs.
  src = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.difference root (
      lib.fileset.unions [
        (root + "/nix")
        (root + "/flake.nix")
        (root + "/flake.lock")
        (lib.fileset.maybeMissing (root + "/.github"))
        (lib.fileset.maybeMissing (root + "/services"))
        (lib.fileset.maybeMissing (root + "/node_modules"))
      ]
    );
  };
in
stdenv.mkDerivation (finalAttrs: {
  pname = "agency";
  version = (lib.importJSON (root + "/apps/cli/package.json")).version;
  inherit src;

  nativeBuildInputs = [
    node
    pnpm
    pnpmConfigHook
    makeWrapper
  ];

  # Recompute the hash whenever pnpm-lock.yaml (or pnpm-workspace.yaml, or the pnpm below) changes: set it to
  # lib.fakeHash, run `nix build .#agency` on a builder, and copy the `got:` hash from the error.
  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version;
    src = manifests;
    inherit pnpm;
    fetcherVersion = 5;
    hash = "sha256-h1zhh6lYEV8LTgkJaWeCAzj+Yr3+oLk6oScrnh2xaJ8=";
  };

  # The pnpm given (the flake overrides nixpkgs' pnpm_11 to the packageManager's 11.28.5) is the one that runs:
  # pnpm must not fetch or switch to another one (pnpm 11 reads pm-on-fail from pnpm_config_pm_on_fail; the older npm_config name is kept as the donor
  # had it).
  env = {
    pnpm_config_pm_on_fail = "ignore";
    npm_config_manage_package_manager_versions = "false";
    npm_config_package_manager_strict = "false";
  };

  # Nothing native to strip (the binaries under node_modules are prebuilt), and the shebangs under node_modules/.bin
  # are not run: patching them would add bash to the closure.
  dontStrip = true;
  dontPatchShebangs = true;

  buildPhase = ''
    runHook preBuild
    pnpm run build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    lib=$out/lib/agency
    mkdir -p $lib $out/bin
    mkdir -p $lib/apps
    cp -a package.json pnpm-workspace.yaml pnpm-lock.yaml node_modules vendor packages LICENSE NOTICE licenses $lib/
    cp -a apps/cli $lib/apps/
    # pnpm's hoisted link to the generator would point at nothing.
    find $lib/node_modules/.pnpm/node_modules -maxdepth 2 -type l -lname '*apps/plugin-market-generator' -delete

    # makeWrapper's node and pnpm are the only ones the plugin manager sees; it takes pnpm from PATH (dsh's way).
    makeWrapper ${node}/bin/node $out/bin/agency \
      --add-flags "--expose-internals --disable-warning=internal/test/binding" \
      --add-flags "$lib/apps/cli/lib/bin.js" \
      --prefix PATH : ${lib.makeBinPath [ pnpm node ]} \
      --set-default pnpm_config_update_notifier false \
      --set-default npm_config_update_notifier false
    runHook postInstall
  '';

  # Boot a core on a throwaway home, reach it over its socket with a second call, stop it.
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    scratch=$(mktemp -d)
    export HOME=$scratch/home AGENCY_HOME=$scratch/home/.agency/core
    export XDG_CONFIG_HOME=$scratch/config XDG_DATA_HOME=$scratch/data XDG_STATE_HOME=$scratch/state XDG_CACHE_HOME=$scratch/cache
    export AGENCY_CORE_SOCKET=$scratch/core.sock
    mkdir -p $HOME
    $out/bin/agency >$scratch/core.log 2>&1 &
    core=$!
    reached=
    for _ in $(seq 1 120); do
      if $out/bin/agency tree >$scratch/tree.txt 2>&1; then reached=yes; break; fi
      kill -0 $core 2>/dev/null || break
      sleep 1
    done
    kill $core 2>/dev/null || true
    wait $core 2>/dev/null || true
    if [ -z "$reached" ]; then
      echo "agency: the second call did not reach the core" >&2
      cat $scratch/core.log $scratch/tree.txt >&2
      exit 1
    fi
    cat $scratch/tree.txt
    grep -q plugin-manager $scratch/tree.txt
    # pnpm's update notice is off unless the caller turns it on.
    grep -q '^export pnpm_config_update_notifier=.*false' $out/bin/agency
    runHook postInstallCheck
  '';

  meta = {
    description = "agency: the core, its command line and its plugin manager";
    license = lib.licenses.mit;
    mainProgram = "agency";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
})
