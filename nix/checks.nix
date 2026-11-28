# `nix flake check`: the package builds (its installCheck runs `agency --version` and composes the default bundles),
# and the Home Manager module renders the unit dotfiles declares. The module is evaluated over a small stub of the
# Home Manager options it touches, so the checks need no home-manager input.
{ pkgs, self }:
let
  inherit (pkgs) lib;
  package = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
  home = "/home/tester";
  fakeHc = pkgs.writeShellScriptBin "herdr-core" "echo hc 0.0.0";

  stub =
    { lib, ... }:
    {
      options = {
        assertions = lib.mkOption {
          type = lib.types.listOf lib.types.unspecified;
          default = [ ];
        };
        home.homeDirectory = lib.mkOption { type = lib.types.str; };
        home.packages = lib.mkOption {
          type = lib.types.listOf lib.types.package;
          default = [ ];
        };
        xdg.stateHome = lib.mkOption { type = lib.types.str; };
        xdg.configHome = lib.mkOption { type = lib.types.str; };
        systemd.user.services = lib.mkOption {
          type = lib.types.attrsOf (lib.types.attrsOf (lib.types.attrsOf lib.types.anything));
          default = { };
        };
      };
      config = {
        home.homeDirectory = home;
        xdg.stateHome = "${home}/.local/state";
        xdg.configHome = "${home}/.config";
      };
    };

  eval =
    settings:
    (lib.evalModules {
      modules = [
        stub
        (import ./module.nix self)
        {
          services.factory-floor = {
            enable = true;
            hcPackage = fakeHc;
          }
          // settings;
        }
      ];
      specialArgs = { inherit pkgs; };
    }).config;

  checkout = eval { package = null; };
  store = eval { };
  layered = eval {
    overlay = [
      {
        id = "source-intent";
        disabled = false;
      }
    ];
    require = [ "chat" ];
    bundles = [
      "@agency/bundle-core"
      "@factory-floor/bundle-base"
      "@factory-floor/bundle-web"
      "@factory-floor/bundle-chat"
    ];
  };
  unitOf = c: c.systemd.user.services.factory-floor;
  svc = (unitOf checkout).Service;

  # The unit contract dotfiles home/factory-floor.nix declares (D13) and tests/factory-floor asserts.
  expectedEnvironment = [
    "FACTORY_FLOOR_CHECKOUT=${home}/agency/agency-agency/agency"
    "FACTORY_FLOOR_ENTRY=${home}/agency/agency-agency/agency/bin/agency-service"
    "FACTORY_FLOOR_STATE_DIR=${home}/.agency/state/master/factory-floor"
    "FACTORY_FLOOR_WORK_DIR=${home}/.local/state/factory-floor"
    "FACTORY_FLOOR_CONFIG_DIR=${home}/.config/agency/factory-floor"
    "FACTORY_FLOOR_HOST=127.0.0.1"
    "FACTORY_FLOOR_PORT=3082"
    "HC_BIN=${fakeHc}/bin/herdr-core"
  ];
  launcherOf = c: c.services.factory-floor.launcher;
  storeEntry = "${package}/bin/agency-service";
in
assert svc.Environment == expectedEnvironment;
assert
  svc.Type == "exec" && svc.UMask == "0077" && svc.Restart == "on-failure" && svc.RestartSec == 15;
assert
  svc.RestartPreventExitStatus == 78 && svc.KillSignal == "SIGTERM" && svc.TimeoutStopSec == 60;
assert
  builtins.length svc.UnsetEnvironment == 21 && builtins.elem "CLAUDECODE" svc.UnsetEnvironment;
assert
  builtins.elem "HC_SOCKET" svc.UnsetEnvironment
  && builtins.elem "HC_TERMINAL_ID" svc.UnsetEnvironment;
assert svc.ExecStart == "${launcherOf checkout}/bin/factory-floor-service";
assert
  (unitOf checkout).Unit.ConditionPathExists
  == "${home}/agency/agency-agency/agency/bin/agency-service";
assert (unitOf checkout).Unit.X-SwitchMethod == "keep-old";
assert (unitOf checkout).Unit.Wants == [ "hc-core.service" ];
assert ((unitOf checkout).Install or { }) == { };
assert checkout.home.packages == [ ];
# Nothing the module defaults names the retired repository.
assert
  (unitOf checkout).Unit.Documentation
  == [ "https://github.com/agency-agency/agency/blob/main/packages/service/README.md" ];
# Store mode: the entry and the condition are the package's agency-service; the CLI is installed.
assert (unitOf store).Unit.ConditionPathExists == storeEntry;
assert builtins.elem "FACTORY_FLOOR_ENTRY=${storeEntry}" (unitOf store).Service.Environment;
assert store.home.packages == [ package ];
# Defaults add nothing to the launcher; the layers add a store overlay, a require and the profile manifest.
assert launcherOf checkout == launcherOf store;
assert lib.hasInfix " --patch /nix/store/" (unitOf layered).Service.ExecStart;
assert lib.hasSuffix " --require chat" (unitOf layered).Service.ExecStart;
assert launcherOf layered != launcherOf store;
assert store.services.factory-floor.floorUnit == null;
assert (eval { heartbeatWake = true; }).services.factory-floor.floorUnit == "factory-floor.service";
assert
  (unitOf (eval {
    autostart = true;
  })).Install.WantedBy == [ "default.target" ];
{
  inherit package;

  # The whole floor boots from the package as the unit runs it (FACTORY_FLOOR_* only), with no hc core: every row
  # imports, the required rows activate, `agency status` answers with hc not connected and no panel (the default
  # profile is bundle-core, bundle-base and bundle-chat, whose page row is off, with no web bundle), and SIGTERM exits 0.
  boot =
    pkgs.runCommand "factory-floor-boot-check"
      {
        nativeBuildInputs = [ pkgs.jq ];
      }
      ''
        set -eu
        t=$(mktemp -d)
        export HOME=$t/home XDG_RUNTIME_DIR=$t/run XDG_STATE_HOME=$t/state XDG_CONFIG_HOME=$t/config
        mkdir -p $HOME $XDG_RUNTIME_DIR $t/floor-config
        chmod 700 $XDG_RUNTIME_DIR
        cat > $t/floor-config/floor.jsonc <<EOF
        {
          "owner": { "id": "tester", "name": "Tester" },
          "defaultRecipe": "fake",
          "cwd": "$t",
          "recipes": {
            "fake": { "harness": "fake", "argv": ["${package.node}/bin/node", "${package.libDir}/packages/testkit/src/fake-worker.mjs", "{brief}"],
                      "reportsStatus": true, "use_when": "the boot check", "caveat": "never launched" }
          }
        }
        EOF
        FACTORY_FLOOR_CHECKOUT=$t/none FACTORY_FLOOR_STATE_DIR=$t/floor-state FACTORY_FLOOR_WORK_DIR=$t/work \
          FACTORY_FLOOR_CONFIG_DIR=$t/floor-config FACTORY_FLOOR_HOST=127.0.0.1 FACTORY_FLOOR_PORT=0 \
          ${package}/bin/agency-service > $t/floor.log 2>&1 &
        floor=$!
        for _ in $(seq 90); do
          grep -q 'serving profile floor' $t/floor.log && break
          kill -0 $floor 2>/dev/null || break
          sleep 1
        done
        cat $t/floor.log
        grep -q 'serving profile floor' $t/floor.log
        if grep -q 'failed to import' $t/floor.log; then echo 'a row failed to import' >&2; exit 1; fi
        ${package}/bin/agency status --json > $t/status.json
        jq -e '.hc.connected == false and .web.port == null' $t/status.json
        jq -e '.agency.profile.bundles == ["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-chat"]' $t/work/profiles/floor/package.json
        kill -TERM $floor
        rc=0
        wait $floor || rc=$?
        [ "$rc" = 0 ] || { echo "floor exit $rc after SIGTERM, want 0" >&2; exit 1; }
        touch $out
      '';

  # The launcher and the package's agency-service, run against temporary directories (no floor boots: each run
  # stops at a refusal that exits 78, or at a fake entry).
  module =
    pkgs.runCommand "factory-floor-module-check"
      {
        nativeBuildInputs = [ pkgs.jq ];
      }
      ''
        set -eu
        t=$(mktemp -d)
        export HOME=$t/home
        mkdir -p $HOME

        # A missing entry exits 78 (RestartPreventExitStatus).
        rc=0
        FACTORY_FLOOR_CHECKOUT=$t/none FACTORY_FLOOR_ENTRY=$t/none/bin/agency-service \
          ${launcherOf checkout}/bin/factory-floor-service 2>$t/err || rc=$?
        [ "$rc" = 78 ] || { echo "missing entry: exit $rc, want 78" >&2; cat $t/err >&2; exit 1; }

        # The package's agency-service with no floor.jsonc exits 78 before booting.
        rc=0
        FACTORY_FLOOR_CHECKOUT=$t/none FACTORY_FLOOR_ENTRY=${storeEntry} FACTORY_FLOOR_CONFIG_DIR=$t/config \
          FACTORY_FLOOR_WORK_DIR=$t/work FACTORY_FLOOR_STATE_DIR=$t/state \
          ${launcherOf store}/bin/factory-floor-service 2>$t/err || rc=$?
        [ "$rc" = 78 ] || { echo "no config: exit $rc, want 78" >&2; cat $t/err >&2; exit 1; }
        grep -q 'no floor config at' $t/err

        # With bundles, the launcher writes the profile manifest (0600) and passes the serve arguments on.
        mkdir -p $t/co/bin
        printf '#!/bin/sh\necho "$@" > %s/args\n' $t > $t/co/bin/agency-service
        chmod +x $t/co/bin/agency-service
        FACTORY_FLOOR_CHECKOUT=$t/co FACTORY_FLOOR_ENTRY=bin/agency-service FACTORY_FLOOR_WORK_DIR=$t/work \
          ${launcherOf layered}/bin/factory-floor-service --patch /overlay
        [ "$(cat $t/args)" = "--patch /overlay" ]
        m=$t/work/profiles/floor/package.json
        [ "$(stat -c %a $m)" = 600 ]
        jq -e '.agency.profile.bundles == ["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-web","@factory-floor/bundle-chat"]' $m
        touch $out
      '';
}
