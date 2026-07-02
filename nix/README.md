# Nix support

This directory adds first-class Nix support for Gateframe Context Manager.

## Files

- `flake.nix` at the repository root: exposes packages, checks, formatter, dev shell, overlay, and Home Manager module.
- `nix/package.nix`: builds the TypeScript OpenCode plugin with `buildNpmPackage` and installs a deterministic local OpenCode plugin wrapper.
- `nix/overlay.nix`: non-flake overlay for direct imports.
- `nix/modules/home-manager.nix`: typed Home Manager module for installing the plugin and generating `~/.config/opencode/dcp.json`.

## Build

```bash
nix build
nix run .#check
```

Run full package tests through the Nix check:

```bash
nix build .#checks.$(nix eval --impure --expr builtins.currentSystem --raw).package-with-tests
```

## Use from another flake

```nix
inputs.gateframe-context-manager = {
  url = "github:YOUR_ORG/gateframe-context-manager";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

Add the overlay to the package set used by Home Manager:

```nix
nixpkgs.overlays = [
  inputs.gateframe-context-manager.overlays.default
];
```

Import the Home Manager module:

```nix
imports = [
  inputs.gateframe-context-manager.homeManagerModules.default
];
```

Enable it:

```nix
programs.gateframe-context-manager = {
  enable = true;

  # Optional. Defaults are already tuned for Nix-managed installs.
  debug = false;
  fallback.autoResume = true;
  compress.maxContextLimit = "70%";
  compress.minContextLimit = "45%";
};
```

Do not add this plugin to OpenCode's `plugin` array. This module installs it as a local plugin under `~/.config/opencode/plugins/dcp-governor.js`, which OpenCode loads directly.

Verify inside OpenCode with:

```text
/dcp
```
