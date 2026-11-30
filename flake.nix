# Derived from agency-agency/agency@0c1631b (nov-spike) flake.nix: one package over a pinned nixpkgs, one list of
# systems. Dropped from the donor: the Home Manager module, the checks, the apps and the service unit (packages and a
# devShell only).
{
  description = "agency: the core, its command line and its plugin manager";

  # Pinned by URL and revision (the flake registry is empty on the build hosts). This revision has nodejs_24 24.22.3
  # (DSH asks ^24.22.3 || >=26.13.1) and pnpm_11 11.27.0. A consumer should not make this input follow its own
  # nixpkgs: the pnpm dependency hash in nix/package.nix is fixed against this pnpm and this fetcher.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/7687e73ff4391c39d61e37f5628756e47bfb0cdf";

  outputs =
    { self, nixpkgs }:
    let
      # nixpkgs-unstable has dropped x86_64-darwin: an Intel Mac runs with plain Node and pnpm only.
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (pkgs: rec {
        agency = pkgs.callPackage ./nix/package.nix { };
        default = agency;
      });

      # The Node and pnpm the repository is built with: scripts/with-node enters this when nix is present.
      devShells = forAll (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = [
            pkgs.nodejs_24
            pkgs.pnpm_11
          ];
          shellHook = ''
            export npm_config_manage_package_manager_versions=false pnpm_config_pm_on_fail=ignore
          '';
        };
      });
    };
}
