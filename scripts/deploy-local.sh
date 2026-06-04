#!/usr/bin/env bash
#
# Deploy the built DCP Governor bundle into the local OpenCode plugins
# directory as a single self-contained module.
#
# OpenCode's `plugin` array in opencode.json only accepts npm package names,
# not local paths. Local plugins are instead loaded automatically from
# ~/.config/opencode/plugins/ (global) or .opencode/plugins/ (project).
#
# This script:
#   1. Builds the bundle (npm run build -> dist/index.js)
#   2. Copies it to the plugins dir as dcp-governor.js
#   3. Ensures a named `DcpGovernorPlugin` export exists alongside `default`
#      (mirrors how other working local plugins export both names)
#   4. Verifies the deployed file loads and exposes both exports
#
# The bundle externalizes @anthropic-ai/tokenizer and @opencode-ai/plugin at
# runtime, so those must be resolvable from the config dir's node_modules.
#
# Usage:
#   scripts/deploy-local.sh            # deploy to ~/.config/opencode/plugins
#   OPENCODE_CONFIG_DIR=/path scripts/deploy-local.sh
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

CONFIG_DIR="${OPENCODE_CONFIG_DIR:-$HOME/.config/opencode}"
PLUGINS_DIR="$CONFIG_DIR/plugins"
DEST="$PLUGINS_DIR/dcp-governor.js"
SRC="$REPO_ROOT/dist/index.js"

echo "==> Building bundle (npm run build)"
npm run build

if [ ! -f "$SRC" ]; then
    echo "ERROR: build did not produce $SRC" >&2
    exit 1
fi

echo "==> Ensuring plugins dir exists: $PLUGINS_DIR"
mkdir -p "$PLUGINS_DIR"

echo "==> Copying bundle -> $DEST"
cp "$SRC" "$DEST"

# Drop the sourcemap comment (the .map is not deployed) and ensure a named
# export alias exists. The bundle ends with:
#   export { index_default as default };
# We rewrite that single line to also export the named alias, idempotently.
echo "==> Ensuring named DcpGovernorPlugin export"
node - "$DEST" <<'NODE'
const fs = require("node:fs");
const dest = process.argv[2];
let code = fs.readFileSync(dest, "utf8");

// Strip sourcemap reference (the .map file is intentionally not deployed).
code = code.replace(/\n?\/\/# sourceMappingURL=.*\n?$/s, "\n");

const want = "export { index_default as default, index_default as DcpGovernorPlugin };\n";

if (code.includes("index_default as DcpGovernorPlugin")) {
    // Already has the named export; normalize trailing newline only.
} else if (/export\s*\{\s*index_default as default\s*\};?/.test(code)) {
    code = code.replace(/export\s*\{\s*index_default as default\s*\};?\s*$/s, want);
} else {
    console.error(
        "ERROR: could not find expected `export { index_default as default }` line in bundle.\n" +
            "The tsup output shape may have changed; update scripts/deploy-local.sh.",
    );
    process.exit(1);
}

fs.writeFileSync(dest, code);
NODE

echo "==> Verifying deployed plugin loads with both exports"
node - "$DEST" <<'NODE'
const dest = process.argv[2];
import(dest)
    .then((m) => {
        const keys = Object.keys(m);
        const okDefault = typeof m.default === "function";
        const okNamed = typeof m.DcpGovernorPlugin === "function";
        console.log("    exports:", keys.join(", "));
        if (!okDefault || !okNamed) {
            console.error(
                `ERROR: expected default+DcpGovernorPlugin functions; got default=${typeof m.default}, DcpGovernorPlugin=${typeof m.DcpGovernorPlugin}`,
            );
            process.exit(1);
        }
        console.log("    OK: default and DcpGovernorPlugin are both functions");
    })
    .catch((e) => {
        console.error("ERROR loading deployed plugin:", e && e.message ? e.message : e);
        console.error(
            "Hint: ensure @anthropic-ai/tokenizer and @opencode-ai/plugin are installed in",
            require("node:path").dirname(require("node:path").dirname(dest)),
        );
        process.exit(1);
    });
NODE

echo "==> Done. Deployed to $DEST"
echo "    Restart OpenCode to load the updated plugin."
