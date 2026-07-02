{
  description = "Gateframe Context Manager - OpenCode context-management plugin";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      lib = nixpkgs.lib;

      systems = [
        "aarch64-darwin"
        "x86_64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];

      forAllSystems = f: lib.genAttrs systems f;

      overlay = final: prev: {
        gateframe-context-manager = final.callPackage ./nix/package.nix {
          src = self;
        };
      };

      pkgsFor = system:
        import nixpkgs {
          inherit system;
          overlays = [ overlay ];
        };
    in
    {
      overlays.default = overlay;

      homeManagerModules = {
        default = ./nix/modules/home-manager.nix;
        gateframe-context-manager = ./nix/modules/home-manager.nix;
      };

      packages = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
        in
        {
          default = pkgs.gateframe-context-manager;
          gateframe-context-manager = pkgs.gateframe-context-manager;
        }
      );

      apps = forAllSystems (
        system:
        let
          pkg = self.packages.${system}.gateframe-context-manager;
        in
        {
          default = {
            type = "app";
            program = "${pkg}/bin/opencode-dcp-governor-check";
          };

          check = {
            type = "app";
            program = "${pkg}/bin/opencode-dcp-governor-check";
          };
        }
      );

      checks = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
        in
        {
          package = pkgs.gateframe-context-manager;
          package-with-tests = pkgs.callPackage ./nix/package.nix {
            src = self;
            runTests = true;
          };
        }
      );

      devShells = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              nodejs_22
              bun
              jq
              nixfmt-rfc-style
            ];

            shellHook = ''
              echo "Gateframe Context Manager"
              echo "  npm install"
              echo "  npm run build"
              echo "  npm test"
              echo "  nix build"
            '';
          };
        }
      );

      formatter = forAllSystems (system: (pkgsFor system).nixfmt-rfc-style);
    };
}
