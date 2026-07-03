final: prev: {
  gateframe-context-manager = final.callPackage ./package.nix {
    src = ../.;
  };
}
