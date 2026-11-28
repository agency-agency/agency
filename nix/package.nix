# Derived from agency-agency/communications@6d6c0a9 (Apache-2.0), nix/package.nix
# Ported: the fetchPnpmDeps/pnpmConfigHook shape and the pnpm 11 env kept; no build step or `pnpm deploy` (the floor runs
# its TypeScript from a workspace tree), wrappers with the run-mode flags.
#
# The factory-floor package: the `agency` CLI and `agency-service` (what factory-floor.service runs), built from the
# tracked sources with the pinned pnpm lockfile.
#
# Run mode (docs/conventions.md, cordis-node24 spike G6 and G12): the floor runs its TypeScript straight from source
# under `node --expose-internals --experimental-transform-types`. Node refuses to strip types from a file whose real
# path is under node_modules, so this package keeps the workspace layout: $out/lib/factory-floor holds packages/ and
# a pnpm node_modules whose @factory-floor/* entries are symlinks into ../../packages (outside node_modules), as in a
# checkout. A `pnpm deploy` tree would put the workspace packages under node_modules and fail to import.
# --expose-internals is a literal argv flag: Node refuses it in NODE_OPTIONS, and the Cordis Loader checks
# process.execArgv for that spelling before it enables HMR.
#
# Nothing writes into the package at run time: profiles, the Loader's .cordis/resolve.mjs, the chat page client and
# all state live in the work, state and config directories the unit names.
{
  lib,
  stdenv,
  nodejs_24,
  pnpm_11,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
  commit ? "unknown",
}:
let
  pnpm = pnpm_11;
  node = nodejs_24;
  # What the floor runs from: no nix/, flake files, docs, repo-level tests or gate scripts, so editing them does not
  # rebuild. packages/ is kept whole (7 MB): bundles, the testkit's fake worker and the chat approval relay are
  # read from it at run time.
  src = lib.cleanSourceWith {
    name = "factory-floor-source";
    src = lib.cleanSource ../.;
    filter =
      path: type:
      let
        rel = lib.removePrefix (toString ../. + "/") (toString path);
        top = builtins.head (lib.splitString "/" rel);
      in
      !(builtins.elem top [
        "nix"
        "flake.nix"
        "flake.lock"
        "docs"
        "tests"
        "scripts"
        "check"
        "check-runtime"
        ".github"
        "vitest.config.ts"
      ])
      && !(
        type == "directory"
        && builtins.elem (baseNameOf path) [
          "node_modules"
          "dist"
          ".cordis"
        ]
      );
  };
in
stdenv.mkDerivation (finalAttrs: {
  pname = "factory-floor";
  version = (lib.importJSON ../package.json).version;
  inherit src;

  nativeBuildInputs = [
    node
    pnpm
    pnpmConfigHook
    makeWrapper
  ];

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    inherit pnpm;
    fetcherVersion = 4;
    hash = "sha256-w7cc4Qe6st5vDMOiKftitJREg9cGql0tZ7+YR9iJCfw=";
  };

  # The whole workspace install, as in a checkout. Not `--prod`: the plugin packages keep @deepseek-ai/cordis as a
  # peer plus a devDependency (one physical cordis for the Loader and every plugin, cordis-node24 §2), and a prod
  # install then links no cordis into packages/webserver, packages/workflow-engine and the rest (measured on the build host,
  # 26 Nov: ERR_MODULE_NOT_FOUND for @deepseek-ai/cordis at boot).

  # The lockfile names pnpm 11.17.0; the nixpkgs pnpm 11 reads the same lockfile, and nothing may be fetched.
  env = {
    npm_config_manage_package_manager_versions = "false";
    npm_config_package_manager_strict = "false";
  };

  dontBuild = true;
  # Nothing native to strip: esbuild's binary is a static Go executable, the rest is JavaScript and TypeScript.
  dontStrip = true;

  installPhase = ''
    runHook preInstall
    lib=$out/lib/factory-floor
    mkdir -p $lib $out/bin
    cp -a package.json pnpm-workspace.yaml pnpm-lock.yaml node_modules packages bin $lib/
    cp -a LICENSE NOTICE LINEAGE.md licenses third_party $lib/
    echo ${lib.escapeShellArg commit} > $lib/COMMIT

    # The CLI's workspace links must resolve outside node_modules (type stripping, see the header).
    links=0
    for link in $lib/packages/cli/node_modules/@factory-floor/*; do
      real=$(readlink -f "$link")
      case "$real" in
        $lib/packages/*) links=$((links + 1)) ;;
        *) echo "factory-floor: $link resolves to '$real', not under $lib/packages" >&2; exit 1 ;;
      esac
    done
    [ "$links" -ge 10 ] || { echo "factory-floor: only $links workspace links under packages/cli/node_modules" >&2; exit 1; }
    test -f $lib/packages/cli/node_modules/@deepseek-ai/cordis-plugin-loader/package.json

    # agency: the CLI, with the run-mode flags as literal argv. AGENCY_NODE is the node workers' `agency report`
    # and `agency mcp` run under (bin/agency and the MCP config read it).
    makeWrapper ${node}/bin/node $out/bin/agency \
      --add-flags "--expose-internals --experimental-transform-types --disable-warning=ExperimentalWarning" \
      --add-flags "$lib/packages/cli/src/main.ts" \
      --set AGENCY_NODE ${node}/bin/node

    # agency-service: the repo's own launcher (FACTORY_FLOOR_* -> the floor's names, exit 78 on a missing config),
    # pinned to this package's node. It sets AGENCY_BIN to $lib/bin/agency, which execs the same node with the same
    # flags, so workers and their MCP bridge run this package too.
    makeWrapper $lib/bin/agency-service $out/bin/agency-service \
      --set AGENCY_NODE ${node}/bin/node \
      --prefix PATH : ${node}/bin
    makeWrapper $lib/bin/floor-say $out/bin/floor-say \
      --set AGENCY_NODE ${node}/bin/node
    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    export HOME=$(mktemp -d)
    $out/bin/agency --version | grep -qx "agency ${finalAttrs.version}"
    # The default bundles compose from the package alone (reads only; nothing is booted).
    profile=$(mktemp -d)
    cat > $profile/package.json <<'EOF'
    {"private": true, "type": "module", "agency": {"profile": {"bundles": ["@agency/bundle-core", "@factory-floor/bundle-base", "@factory-floor/bundle-web", "@factory-floor/bundle-chat"]}}}
    EOF
    echo '[]' > $profile/cordis.patch.yml
    ids=$($out/bin/agency serve --profile $profile --dump-config | grep -o '"id": "[^"]*"' | cut -d'"' -f4 | tr '\n' ' ')
    echo "factory-floor: composed rows: $ids"
    for id in store hc orchestrator control webserver web chat; do
      case " $ids " in *" $id "*) ;; *) echo "factory-floor: row $id missing from the default bundles" >&2; exit 1 ;; esac
    done
    runHook postInstallCheck
  '';

  passthru = {
    inherit node commit;
    libDir = "${finalAttrs.finalPackage}/lib/factory-floor";
  };

  meta = {
    description = "The factory floor behind the agency CLI: a Cordis service on herdr-core";
    license = lib.licenses.mit;
    mainProgram = "agency";
    platforms = lib.platforms.linux;
  };
})
