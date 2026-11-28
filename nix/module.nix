# Derived from mecattaf/dotfiles@15b1b4d6 (own), home/factory-floor.nix
# Ported: the unit, the option set and the launcher text kept; enable defaults off, package defaults to this flake's,
# and hcPackage, overlay, require, bundles, unsetEnvironment, documentation and installPackage added.
#
# Home Manager module: factory-floor.service, the user unit that runs the floor (`agency serve --profile floor`
# through bin/agency-service). Its unit is the one dotfiles declares in home/factory-floor.nix (D13, 26 Nov 2026):
# the same FACTORY_FLOOR_* and HC_BIN environment, the same UnsetEnvironment list, the same launcher text, exit 78 as
# RestartPreventExitStatus, keep-old on switch. With `package = null`, the same pkgs and `checkout` set to the old
# repository's path it renders the same unit, launcher store path included; the default `checkout` is this repository's
# own clone, ~/agency/agency-agency/agency. Three additions, each inert at its default:
#   overlay   a read-only patch layer from the store, passed as `--patch <file>` after the profile's own patch;
#   require   more row ids the boot audit requires (`--require <id>`);
#   bundles   the profile's package.json (agency.profile.bundles), written by the launcher before every start.
# Every path is an option, and no default names a host: they sit under the user's home and XDG directories. The
# host's own floor.jsonc (recipes, paths) lives in configDir, outside any repository.
#
# STORE AND CHECKOUT MODES. By default `package` is this flake's package and the unit runs its
# bin/agency-service from the store. `package = null` is local-checkout mode: the unit runs `entry` from
# `checkout`, which a person keeps installed (`scripts/with-node pnpm install`). Either way the unit never builds,
# fetches or installs anything. An entry that is missing or not executable exits 78 (EX_CONFIG), which
# RestartPreventExitStatus keeps from looping; ConditionPathExists skips the start when the entry is absent.
#
# NOT AUTOSTARTED, NO WAKE by default. The unit is wanted by no target unless `autostart`; `heartbeatWake` only
# publishes `floorUnit` for a heartbeat module to read (dotfiles home/scheduled.nix does).
#
# HC. The floor talks to the declared core on the default socket and never starts a core; Wants=/After= order it
# behind hc-core.service. Workers live in hc's own holder units, so stopping the floor ends no agent.
#
# SWITCH. X-SwitchMethod=keep-old: a switch never restarts a running floor (it carries live Assignments).
self:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.factory-floor;
  inherit (lib) mkOption types;
  home = config.home.homeDirectory;
  herdrCore = cfg.hcPackage;

  # A relative entry is resolved against the checkout, here for the unit's condition and in the launcher for a
  # hand-run copy.
  entryPath = if lib.hasPrefix "/" cfg.entry then cfg.entry else "${cfg.checkout}/${cfg.entry}";

  profileManifest = pkgs.writeText "factory-floor-profile.json" (
    builtins.toJSON {
      private = true;
      type = "module";
      agency.profile.bundles = cfg.bundles;
    }
  );

  # Only with `bundles`: the profile's package.json is this module's, rewritten from the store before each start
  # (a regular 0600 file, so `agency serve` and a person can still read it, and no Home Manager link collides with
  # the file a first `serve` wrote).
  profileStep = lib.optionalString (cfg.bundles != null) ''
    profile=''${FACTORY_FLOOR_WORK_DIR:?factory-floor-service: FACTORY_FLOOR_WORK_DIR is not set}/profiles/floor
    install -d -m 0700 "$profile"
    install -m 0600 ${profileManifest} "$profile/package.json"
  '';

  # The text is dotfiles' launcher verbatim when profileStep is empty, so both modules build one store path.
  launcher = pkgs.writeShellApplication {
    name = "factory-floor-service";
    runtimeInputs = [
      pkgs.nodejs_24
    ]
    ++ lib.optional (herdrCore != null) herdrCore
    ++ [
      pkgs.coreutils
    ];
    text = ''
      checkout=''${FACTORY_FLOOR_CHECKOUT:?factory-floor-service: FACTORY_FLOOR_CHECKOUT is not set}
      entry=''${FACTORY_FLOOR_ENTRY:-bin/agency-service}
      case $entry in
        /*) ;;
        *) entry=$checkout/$entry ;;
      esac
      if [ ! -f "$entry" ] || [ ! -x "$entry" ]; then
        echo "factory-floor-service: $entry is not an executable file; build the checkout first (pnpm install && pnpm build)" >&2
        exit 78
      fi
    ''
    + profileStep
    + ''
      # The running system's tools after node and herdr-core, never a login
      # shell's.
      PATH=$PATH:/run/current-system/sw/bin
      export PATH
      exec "$entry" "$@"
    '';
  };

  overlayFile = pkgs.writeText "factory-floor-overlay.yml" (builtins.toJSON cfg.overlay);

  serveArgs =
    lib.optionals (cfg.overlay != [ ]) [
      "--patch"
      "${overlayFile}"
    ]
    ++ lib.concatMap (id: [
      "--require"
      id
    ]) cfg.require;

  # The per-launch names the floor drops from the user manager's environment: the list dotfiles
  # home/herdr-core.nix carries for hc-core.service (the floor hands environment to its workers).
  defaultUnsetEnvironment = [
    "CLOUDFLARE_API_TOKEN"
    "CLAUDECODE"
    "CLAUDE_CODE_ENTRYPOINT"
    "CLAUDE_CODE_CHILD_SESSION"
    "CLAUDE_CODE_SESSION_ID"
    "CLAUDE_CODE_SESSION_ATTENDED"
    "CLAUDE_CODE_MESSAGING_SOCKET"
    "CLAUDE_CODE_MESSAGING_TOKEN"
    "CLAUDE_CODE_EXECPATH"
    "CLAUDE_PID"
    "CLAUDE_EFFORT"
    "CLAUDE_ENVELOPE"
    "CODEX_THREAD_ID"
    "DSH_SESSION_ID"
    "DSH_SHELL"
    "DSH_PROFILE_DIR"
    "DSH_WEB_URL"
    "HC_SESSION"
    "HC_SOCKET"
    "HC_TERMINAL_ID"
    "HC_TERMINAL_SOCKET"
  ];
in
{
  options.services.factory-floor = {
    enable = lib.mkEnableOption "the factory floor's user unit (factory-floor.service)";

    package = mkOption {
      type = types.nullOr types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      defaultText = lib.literalExpression "factory-floor.packages.\${system}.default";
      description = ''
        The floor package (`agency`, `agency-service`). null is local-checkout mode: the unit runs `entry` from
        `checkout`, which must be installed by hand.
      '';
    };

    installPackage = mkOption {
      type = types.bool;
      default = cfg.package != null;
      defaultText = lib.literalExpression "package != null";
      description = "Put the package's commands (`agency`, `agency-service`, `floor-say`) in home.packages.";
    };

    hcPackage = mkOption {
      type = types.nullOr types.package;
      default = pkgs.llm-agents.herdr-core or null;
      defaultText = lib.literalExpression "pkgs.llm-agents.herdr-core or null";
      description = ''
        The herdr-core package: first on the launcher's PATH after node, and HC_BIN in the unit (what `agency attach`
        and the drills run). null leaves both out.
      '';
    };

    checkout = mkOption {
      type = types.str;
      default = "${home}/agency/agency-agency/agency";
      defaultText = lib.literalExpression ''"''${config.home.homeDirectory}/agency/agency-agency/agency"'';
      description = "The local checkout of the floor repository (local-checkout mode; the unit names it either way).";
    };

    entry = mkOption {
      type = types.str;
      default =
        if cfg.package == null then
          "${cfg.checkout}/bin/agency-service"
        else
          lib.getExe' cfg.package "agency-service";
      defaultText = lib.literalExpression ''"''${cfg.checkout}/bin/agency-service", or the package's bin/agency-service'';
      description = ''
        The program the unit runs: a foreground process that exits non-zero when a plugin fails to start, ends
        within 60 s of SIGTERM, and never builds. A relative path is resolved against `checkout`.
      '';
    };

    stateDir = mkOption {
      type = types.str;
      default = "${home}/.agency/state/master/factory-floor";
      defaultText = lib.literalExpression ''"''${config.home.homeDirectory}/.agency/state/master/factory-floor"'';
      description = ''
        The floor's own state directory (its database, briefs, tokens). The scheduled Source reads inbox/scheduled
        beside it, where the heartbeat writes. A fresh directory: never the retired floor's orchestrator.sqlite beside it.
      '';
    };

    workDir = mkOption {
      type = types.str;
      default = "${config.xdg.stateHome}/factory-floor";
      defaultText = lib.literalExpression ''"''${config.xdg.stateHome}/factory-floor"'';
      description = "The floor's working directory (`$AGENCY_FLOOR_HOME`: profiles/floor, the Loader's resolver). No data.";
    };

    configDir = mkOption {
      type = types.str;
      default = "${config.xdg.configHome}/agency/factory-floor";
      defaultText = lib.literalExpression ''"''${config.xdg.configHome}/agency/factory-floor"'';
      description = "The host-local config directory holding floor.jsonc, outside any repository.";
    };

    host = mkOption {
      type = types.str;
      default = "127.0.0.1";
      description = "The panel's bind address. Loopback; a wildcard is refused.";
    };

    port = mkOption {
      type = types.port;
      default = 3082;
      description = "The panel's TCP port.";
    };

    overlay = mkOption {
      type = types.listOf (types.attrsOf types.anything);
      default = [ ];
      example = lib.literalExpression ''
        [
          { id = "source-intent"; disabled = false; config = { agencies = [ "/home/me" ]; pollSeconds = 30; }; }
        ]
      '';
      description = ''
        A read-only patch layer (the entries of a cordis.patch.yml), written to the store as JSON and passed as
        `--patch <file>`, so it applies after the bundles and the profile's own cordis.patch.yml. A row's `config`
        here replaces that row's whole config. `!!js` values cannot be expressed; restate plain values. Empty: no
        `--patch`.
      '';
    };

    require = mkOption {
      type = types.listOf types.str;
      default = [ ];
      example = [ "chat" ];
      description = "Row ids the boot audit requires beyond the bundles' own (`--require <id>`): a failed one exits 1.";
    };

    bundles = mkOption {
      type = types.nullOr (types.listOf types.str);
      default = null;
      example = [
        "@agency/bundle-core"
        "@factory-floor/bundle-base"
        "@factory-floor/bundle-web"
        "@factory-floor/bundle-chat"
      ];
      description = ''
        The profile's bundles (package.json `agency.profile.bundles`), in order. Set, the launcher rewrites
        `<workDir>/profiles/floor/package.json` from the store before every start, so this list owns it. null leaves
        the file to `agency serve`, which writes bundle-core, bundle-base and bundle-chat (no web bundle) on first use and then
        keeps it.
      '';
    };

    unsetEnvironment = mkOption {
      type = types.listOf types.str;
      default = defaultUnsetEnvironment;
      description = ''
        Names dropped from the user manager's environment before the floor starts (a Claude Code session's
        CLAUDE_CODE_*, hc selectors). Keep it equal to hc-core.service's list: the floor hands environment to its
        workers.
      '';
    };

    documentation = mkOption {
      type = types.listOf types.str;
      default = [ "https://github.com/agency-agency/agency/blob/main/packages/service/README.md" ];
      description = "The unit's Documentation= URLs.";
    };

    autostart = mkOption {
      type = types.bool;
      default = false;
      description = "Want the unit from default.target, so it starts at boot and at switch.";
    };

    heartbeatWake = mkOption {
      type = types.bool;
      default = false;
      description = ''
        Let a heartbeat start the unit when occurrence records wait (through `floorUnit`). Off by default: a
        heartbeat inbox holds the host's real scheduled items.
      '';
    };

    floorUnit = mkOption {
      type = types.nullOr types.str;
      readOnly = true;
      default = if cfg.enable && cfg.heartbeatWake then "factory-floor.service" else null;
      defaultText = lib.literalMD ''`"factory-floor.service"` when `enable` and `heartbeatWake`, else `null`'';
      description = "The unit a heartbeat wakes (dotfiles home/scheduled.nix reads it), or null for no wake.";
    };

    launcher = mkOption {
      type = types.package;
      readOnly = true;
      default = launcher;
      defaultText = lib.literalMD "the generated factory-floor-service launcher";
      description = "The store launcher the unit's ExecStart runs.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion =
          !(builtins.elem cfg.host [
            ""
            "*"
            "0.0.0.0"
            "::"
            "[::]"
          ]);
        message = "services.factory-floor.host must not be a wildcard address; the floor binds loopback.";
      }
    ];

    home.packages = lib.mkIf (cfg.installPackage && cfg.package != null) [ cfg.package ];

    systemd.user.services.factory-floor = {
      Unit = {
        Description = "Factory floor (agency: a Cordis orchestrator on herdr-core)";
        Documentation = cfg.documentation;
        After = [
          "network-online.target"
          "hc-core.service"
        ];
        Wants = [ "hc-core.service" ];
        StartLimitIntervalSec = 600;
        StartLimitBurst = 10;
        ConditionPathExists = entryPath;
        X-SwitchMethod = "keep-old";
      };
      Service = {
        Type = "exec";
        ExecStart =
          "${launcher}/bin/factory-floor-service"
          + lib.optionalString (serveArgs != [ ]) " ${lib.escapeShellArgs serveArgs}";
        Environment = [
          "FACTORY_FLOOR_CHECKOUT=${cfg.checkout}"
          "FACTORY_FLOOR_ENTRY=${entryPath}"
          "FACTORY_FLOOR_STATE_DIR=${cfg.stateDir}"
          "FACTORY_FLOOR_WORK_DIR=${cfg.workDir}"
          "FACTORY_FLOOR_CONFIG_DIR=${cfg.configDir}"
          "FACTORY_FLOOR_HOST=${cfg.host}"
          "FACTORY_FLOOR_PORT=${toString cfg.port}"
        ]
        ++ lib.optional (herdrCore != null) "HC_BIN=${lib.getExe' herdrCore "herdr-core"}";
        UnsetEnvironment = cfg.unsetEnvironment;
        UMask = "0077";
        Restart = "on-failure";
        RestartSec = 15;
        # 78 (EX_CONFIG): the entry is missing, or floor.jsonc is missing or does not parse. No retry.
        RestartPreventExitStatus = 78;
        KillSignal = "SIGTERM";
        TimeoutStopSec = 60;
      };
      Install = lib.mkIf cfg.autostart { WantedBy = [ "default.target" ]; };
    };
  };
}
