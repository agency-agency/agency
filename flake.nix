{
  description = "The factory floor behind the agency CLI: a Cordis service on herdr-core, its package and Home Manager module";

  # Pinned by flake.lock to the nixpkgs revision communications and dotfiles use (f36469d: node 24.19, pnpm 11.25).
  # A consumer should not make this input follow its own nixpkgs: the pnpm deps hash is fixed against this pnpm
  # (dotfiles' project-cli note, T-13: a different pnpm fetches to a different hash).
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      # The commit `agency` and the package report: the flake's own revision.
      commit = self.rev or self.dirtyRev or "unknown";
    in
    {
      packages = forAll (pkgs: rec {
        factory-floor = pkgs.callPackage ./nix/package.nix { inherit commit; };
        default = factory-floor;
      });

      apps = forAll (
        pkgs:
        let
          p = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
        in
        {
          default = {
            type = "app";
            program = "${p}/bin/agency";
            meta.description = "The agency CLI";
          };
          agency-service = {
            type = "app";
            program = "${p}/bin/agency-service";
            meta.description = "What factory-floor.service runs: agency serve --profile floor";
          };
        }
      );

      homeManagerModules = rec {
        factory-floor = import ./nix/module.nix self;
        default = factory-floor;
      };

      checks = forAll (
        pkgs:
        import ./nix/checks.nix {
          inherit pkgs self;
        }
      );

      formatter = forAll (pkgs: pkgs.nixfmt);
    };
}
