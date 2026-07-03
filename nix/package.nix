{
  lib,
  pkgs,
  src,
  runTests ? false,
}:

let
  packageJson = builtins.fromJSON (builtins.readFile "${src}/package.json");

  buildNpmPackage = pkgs.buildNpmPackage.override {
    nodejs = pkgs.nodejs_22;
  };
in
buildNpmPackage rec {
  pname = packageJson.name or "gateframe-context-manager";
  version = packageJson.version or "0.1.0";

  inherit src;

  npmDeps = pkgs.importNpmLock {
    npmRoot = src;
  };

  npmConfigHook = pkgs.importNpmLock.npmConfigHook;

  npmBuildScript = "build";

  # Keep peer/dev dependencies in the installed node_modules tree. The OpenCode
  # runtime imports the bundled plugin from the Nix store, and the upstream local
  # deploy script documents @anthropic-ai/tokenizer and @opencode-ai/plugin as
  # runtime-resolved dependencies.
  dontNpmPrune = true;

  nativeBuildInputs = [
    pkgs.nodejs_22
  ];

  nativeCheckInputs = lib.optionals runTests [
    pkgs.git
  ];

  doCheck = runTests;

  checkPhase = ''
    runHook preCheck

    npm run typecheck
    npm test
    npm run verify:package

    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall

    packageRoot="$out/share/gateframe-context-manager"
    pluginRoot="$out/share/opencode/plugins"

    mkdir -p "$packageRoot" "$pluginRoot" "$out/bin"

    cp -R dist "$packageRoot/dist"
    cp -R node_modules "$packageRoot/node_modules"
    cp package.json "$packageRoot/package.json"

    if [ -f dcp.schema.json ]; then
      cp dcp.schema.json "$packageRoot/dcp.schema.json"
    fi

    if [ -f README.md ]; then cp README.md "$packageRoot/README.md"; fi
    if [ -f LICENSE ]; then cp LICENSE "$packageRoot/LICENSE"; fi
    if [ -f NOTICE ]; then cp NOTICE "$packageRoot/NOTICE"; fi

    # OpenCode local plugin wrapper. This mirrors scripts/deploy-local.sh without
    # mutating the generated bundle or writing to ~/.config/opencode during build.
    cat > "$pluginRoot/dcp-governor.js" <<EOF_WRAPPER
import plugin from "file://$packageRoot/dist/index.js";

export default plugin;
export const DcpGovernorPlugin = plugin;
EOF_WRAPPER

    cat > "$out/bin/opencode-dcp-governor-check" <<EOF_CHECK
#!/usr/bin/env bash
set -euo pipefail

plugin="$pluginRoot/dcp-governor.js"
packageRoot="$packageRoot"

test -f "\$plugin"
test -f "\$packageRoot/dist/index.js"
test -f "\$packageRoot/package.json"
test -d "\$packageRoot/node_modules/@anthropic-ai/tokenizer"
test -d "\$packageRoot/node_modules/@opencode-ai/sdk"
test -d "\$packageRoot/node_modules/@opencode-ai/plugin"

${pkgs.nodejs_22}/bin/node --input-type=module <<NODE
const mod = await import("file://$pluginRoot/dcp-governor.js");

if (typeof mod.default !== "function") {
  throw new Error("default export is not a function: " + typeof mod.default);
}

if (typeof mod.DcpGovernorPlugin !== "function") {
  throw new Error("DcpGovernorPlugin export is not a function: " + typeof mod.DcpGovernorPlugin);
}

console.log("gateframe-context-manager OK");
console.log("plugin:", "$pluginRoot/dcp-governor.js");
console.log("package:", "$packageRoot");
NODE
EOF_CHECK

    chmod +x "$out/bin/opencode-dcp-governor-check"

    runHook postInstall
  '';

  passthru = {
    pluginFilename = "dcp-governor.js";
  };

  meta = {
    description = packageJson.description or "Gateframe Context Manager OpenCode plugin";
    homepage = packageJson.homepage or "https://github.com/transcendencelabs/gateframe-context-manager";
    license = lib.licenses.agpl3Plus;
    platforms = lib.platforms.unix;
    mainProgram = "opencode-dcp-governor-check";
  };
}
