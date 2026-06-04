# DCP CLI

Dev tool for previewing prompt outputs.

## Usage

```bash
bun run dcp [TYPE]
```

## Types

| Flag                 | Description                              |
| -------------------- | ---------------------------------------- |
| `--system`           | System prompt                            |
| `--nudge`            | Standard nudge prompt                    |
| `--compress-nudge`   | Context-limit compress nudge             |
| `--context-tools`    | Example `<context-pressure-tools>` block |
| `--compress-context` | Example `<compress-context>` block       |
| `--cooldown`         | Cooldown context-info block              |

## Examples

```bash
bun run dcp --system
bun run dcp --nudge
bun run dcp --context-tools
```

## Purpose

This CLI does not ship with the plugin. It is for local DX while iterating on injected prompts.

---

# Local plugin deploy

`deploy-local.sh` builds the bundle and installs it into the local OpenCode
plugins directory for live testing.

```bash
npm run deploy:local
# or, to target a non-default config dir:
OPENCODE_CONFIG_DIR=/path/to/config npm run deploy:local
```

It runs `npm run build`, copies `dist/index.js` to
`$OPENCODE_CONFIG_DIR/plugins/dcp-governor.js` (default
`~/.config/opencode/plugins/`), ensures a named `DcpGovernorPlugin` export
alongside `default`, and verifies the deployed file loads with both exports.

The bundle externalizes `@anthropic-ai/tokenizer` and `@opencode-ai/plugin`,
so those must be installed in the config dir's `node_modules`. Restart
OpenCode after deploying to pick up the new build.
