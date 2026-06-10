# Gateframe Context Manager

An [OpenCode](https://opencode.ai) plugin that keeps long coding sessions inside the model's context window — without losing information. It combines model-driven compression, automatic pruning strategies, an emergency compaction governor with automatic workflow resume, and a lossless archive that lets the model retrieve anything that was ever pruned.

> **License & Attribution**
>
> - **License:** [AGPL-3.0-or-later](LICENSE) — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE)
> - **Attribution:** This project is a fork of [`@tarquinen/opencode-dcp`](https://github.com/Tarquinen/opencode-dynamic-context-pruning) (Dynamic Context Pruning) by **Tarquinen**
> - **Modified from** `@tarquinen/opencode-dcp` v3.1.12 on **2026-06-04**, and extended since by Transcendence Labs (Context Governor with auto-resume, lossless SQLite recall archive, supersede pruning strategy)
> - **Source availability:** the complete corresponding source of this version is always available at <https://github.com/transcendencelabs/gateframe-context-manager>. If you expose this software to users over a network (e.g. through Gateframe or a hosted OpenCode deployment), AGPL §13 requires you to offer those users this source.

![Gateframe Context Manager in action](assets/images/dcp-demo9.png)

## Quick Install (agent-friendly)

Point your coding agent at this repo and tell it to install the plugin, or run:

```bash
git clone https://github.com/transcendencelabs/gateframe-context-manager.git
cd gateframe-context-manager
npm install
npm run build
npm run deploy:local   # installs the bundle into ~/.config/opencode/plugins/
```

> **If `deploy:local` fails** with `Cannot find package '@anthropic-ai/tokenizer'`:
> the bundle leaves `@anthropic-ai/tokenizer` as a runtime dependency that must be
> resolvable from your OpenCode config dir. Install it there, then re-run deploy:
>
> ```bash
> (cd ~/.config/opencode && npm install @anthropic-ai/tokenizer@^0.0.4)
> npm run deploy:local
> ```

Then **restart OpenCode**. Verify by running `/dcp` in a session — it should list the plugin's commands.

<details>
<summary><strong>Instructions for AI agents</strong> (click to expand)</summary>

If you are an AI coding agent asked to install this plugin:

1. `git clone https://github.com/transcendencelabs/gateframe-context-manager.git` into a workspace directory
2. `cd gateframe-context-manager && npm install && npm run build`
3. `npm run deploy:local` — this copies the built bundle to `~/.config/opencode/plugins/dcp-governor.js` (or `$OPENCODE_CONFIG_DIR/plugins/` if set) and verifies the exports
4. If `deploy:local` fails with `Cannot find package '@anthropic-ai/tokenizer'`, install it into the config dir and retry: `(cd ~/.config/opencode && npm install @anthropic-ai/tokenizer@^0.0.4) && npm run deploy:local`
5. Tell the user to restart OpenCode
6. Optional configuration lives in `~/.config/opencode/dcp.jsonc` (created automatically on first run; see the Configuration section below). All layers — including the emergency Context Governor — are enabled by default.
7. The plugin must not run alongside the original `@tarquinen/opencode-dcp` plugin — remove that one first if present.

</details>

## The Big Picture

Long agentic sessions die in one of two ways: they blow past the context window, or they drown in stale noise that degrades the model's attention. This plugin attacks both problems in layers:

| Layer                  | What it does                                                                             | When it runs                                         |
| ---------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Compress tool**      | The model itself replaces closed work with dense technical summaries                     | When the model decides (with nudges from the plugin) |
| **Pruning strategies** | Deduplication, error purging, and supersede-aware removal of stale tool outputs          | Automatically, recalculated on compress              |
| **Lossless archive**   | Everything pruned is archived to SQLite and replaced with a recall stub                  | On every prune                                       |
| **`recall` tool**      | The model retrieves archived originals by ID or full-text search                         | On demand                                            |
| **Context Governor**   | Emergency native compaction when context exceeds a hard threshold, then automatic resume | As a last-resort fallback                            |

Your session history on disk is never modified — the plugin transforms messages in memory just before each request is sent to the LLM.

## How It Works

### Message transform pipeline

The plugin hooks OpenCode's chat-message transform. On every request it:

1. Tracks every tool call in session state (IDs, parameters, token counts, turn numbers)
2. Applies active compressions (replacing compressed ranges with their summaries)
3. Runs pruning: superseded/duplicated/errored tool outputs are replaced — archived first, then stubbed
4. Injects compression nudges into the system prompt based on context size

### Compress

`compress` is a tool exposed to your model that replaces closed, stale conversation content with high-fidelity technical summaries — a smarter version of OpenCode's native compaction. Instead of firing statically when the session hits maximum context (and wiping the whole conversation), the model picks _when_ to compress and _which_ messages are no longer needed verbatim.

Two modes:

- `range` — compresses contiguous spans of conversation into one or more block summaries. Overlapping compressions nest earlier summaries inside newer ones, so information survives layered compression instead of diluting away.
- `message` (experimental) — compresses individual raw messages independently for surgical context management.

Protected tool outputs (subagents, skills, todos) and protected file patterns are appended to compression summaries so critical information is never lost. Compression summaries also carry an **archive footer** listing the recall IDs of any archived outputs in the compressed range, so even compressed-away content remains retrievable.

### Pruning strategies

Recalculated when the compress tool runs (so prompt cache is only invalidated alongside compression):

- **Deduplication** — repeated tool calls (same tool, same arguments) keep only the most recent output.
- **Purge errors** — inputs of errored tool calls are pruned after a configurable number of turns (default: 4). Error messages are kept; only the potentially large inputs are removed.
- **Supersede** — outputs made stale by newer results are pruned:
    - a `read` of a file is pruned when a later `read`/`edit`/`write` touches the same file
    - an idempotent bash command (`git status`, `git diff`, `ls`, `npm test`, …) is pruned when the identical command is re-run later

Turn protection, protected tools, and protected file patterns are respected by all strategies.

### Lossless recall (archive + `recall` tool)

Pruning normally destroys information. Here it doesn't: before a tool output is pruned, it is written to a local SQLite database (`.opencode/dcp-governor/archive.db`) and the in-context output is replaced with a stub:

```
[archived #42: bash — "npm test output" — recall("42") to retrieve]
```

The model is told about this mechanism in its system prompt, which lets it compress and prune aggressively — anything it later needs is one `recall` call away:

- `recall(id)` — retrieve a specific archived original verbatim
- `recall(query)` — full-text search (SQLite FTS5) across archived labels and content

Archived rows are deduplicated by `(session_id, call_id)` so re-pruning on every request doesn't grow the database, and old entries are vacuumed after `archive.retentionDays` days (default: 30).

### Context Governor (fallback)

The safety net for when soft measures aren't enough. When `fallback.enabled` is on, the governor measures the rendered context every turn. If it exceeds `hardThreshold` at a safe point (no tools mid-flight):

1. **Capture** — a _Workflow Continuation Contract_ is built: objective, current step, active files, git status, and next intended action (derived heuristically from recent messages), and persisted to `.opencode/dcp-governor/`
2. **Compact** — a native OpenCode compaction is triggered, with the contract injected into the compaction context so the summary preserves workflow state
3. **Resume** — when `autoResume` is on, the plugin waits for the session to go idle after compaction and dispatches a continuation prompt embedding the contract, so the model picks up exactly where it left off — no human intervention required. A watchdog force-dispatches if the idle event never arrives, with retries on failure. Native post-compaction auto-continue is suppressed when the plugin will resume on its own.

Guard rails: per-session compaction attempt cap (`maxCompactionAttempts`), cooldown turns between compactions, a minimum context floor below which the governor never acts, and a ring-buffer event log (`/dcp governor log`) recording every act/skip/arm/dispatch/retry/watchdog event.

## Tech Stack

- **TypeScript** (strict, ES modules) targeting the [OpenCode plugin API](https://opencode.ai/docs) (`@opencode-ai/plugin` / `@opencode-ai/sdk`)
- **SQLite with FTS5** for the lossless archive — dual backend: uses `bun:sqlite` when running under Bun (OpenCode's runtime), falls back to `node:sqlite` (`DatabaseSync`) under Node. External-content FTS5 table with insert/delete triggers keeps full-text search in sync; no native npm dependencies.
- **`@anthropic-ai/tokenizer`** for token counting (prune/compress accounting, governor thresholds)
- **`jsonc-parser`** for layered config files (`dcp.jsonc` global → custom dir → project)
- **tsup** (esbuild) bundles to a single `dist/index.js`; `tsc` emits declarations
- **node:test** + **tsx** for the test suite (190+ tests, TDD throughout)
- No runtime services: state is per-session in memory, persisted as JSON under `.opencode/dcp-governor/`, archive in SQLite alongside it

## Configuration

The plugin uses its own config file (kept as `dcp.jsonc` for compatibility with the upstream plugin), searched in order:

1. Global: `~/.config/opencode/dcp.jsonc` (or `dcp.json`), created automatically on first run
2. Custom config directory: `$OPENCODE_CONFIG_DIR/dcp.jsonc` (or `dcp.json`), if `OPENCODE_CONFIG_DIR` is set
3. Project: `.opencode/dcp.jsonc` (or `dcp.json`) in your project's `.opencode` directory

Each level overrides the previous, so project settings take priority over global. Restart OpenCode after making config changes. A JSON schema (`dcp.schema.json`) validates all keys.

> [!NOTE]
> If you use models with smaller context windows, such as GitHub Copilot models or local models, lower `compress.minContextLimit` and `compress.maxContextLimit` in your configuration to match the available context.

> [!IMPORTANT]
> Defaults are applied automatically. Expand this if you want to review or override settings.

<details>
<summary><strong>Default Configuration</strong> (click to expand)</summary>

```jsonc
{
    "$schema": "https://raw.githubusercontent.com/transcendencelabs/gateframe-context-manager/master/dcp.schema.json",
    // Enable or disable the plugin
    "enabled": true,
    // Automatically update npm-installed DCP when a newer npm latest is available.
    // Version-locked plugin specs are not updated.
    "autoUpdate": true,
    // Enable debug logging to ~/.config/opencode/logs/dcp/
    "debug": false,
    // Notification display: "off", "minimal", or "detailed"
    "pruneNotification": "detailed",
    // Notification type: "chat" (in-conversation) or "toast" (system toast)
    "pruneNotificationType": "chat",
    // Slash commands configuration
    "commands": {
        "enabled": true,
        // Additional tools to protect from pruning via commands (e.g., /dcp sweep)
        "protectedTools": [],
    },
    // Manual mode: disables autonomous context management,
    // tools only run when explicitly triggered via /dcp commands
    "manualMode": {
        "enabled": false,
        // When true, automatic cleanup (deduplication, purgeErrors)
        // still runs even in manual mode
        "automaticStrategies": true,
    },
    // Protect from pruning for <turns> message turns past tool invocation
    "turnProtection": {
        "enabled": true,
        "turns": 2,
    },
    // Experimental settings
    "experimental": {
        // Allow DCP processing in subagent sessions
        "allowSubAgents": false,
        // Enable user-editable prompt overrides under dcp-prompts directories
        // When false (default), prompt override files/directories are ignored
        "customPrompts": false,
    },
    // Protect file operations from pruning via glob patterns
    // Patterns match tool parameters.filePath (e.g. read/write/edit)
    "protectedFilePatterns": [],
    // Unified context compression tool and behavior settings
    "compress": {
        // Compression mode: "range" (compress spans into block summaries)
        // or experimental "message" (compress individual raw messages)
        "mode": "range",
        // Permission mode: "allow" (no prompt), "ask" (prompt), "deny" (tool not registered)
        "permission": "allow",
        // Show compression content in a chat notification
        "showCompression": false,
        // Let active summary tokens extend the effective maxContextLimit
        "summaryBuffer": true,
        // Soft upper threshold: above this, DCP keeps injecting strong
        // compression nudges (based on nudgeFrequency), so compression is
        // much more likely. Accepts: number or "X%" of model context window.
        "maxContextLimit": 100000,
        // Soft lower threshold for reminder nudges: below this, turn/iteration
        // reminders are off (compression less likely). At/above this, reminders
        // are on. Accepts: number or "X%" of model context window.
        "minContextLimit": 50000,
        // Optional per-model override for maxContextLimit by providerID/modelID.
        // If present, this wins over the global maxContextLimit.
        // Accepts: number or "X%".
        // Example:
        // "modelMaxLimits": {
        //     "openai/gpt-5.3-codex": 120000,
        //     "anthropic/claude-sonnet-4.6": "80%"
        // },
        // Optional per-model override for minContextLimit.
        // If present, this wins over the global minContextLimit.
        // "modelMinLimits": {
        //     "openai/gpt-5.3-codex": 50000,
        //     "anthropic/claude-sonnet-4.6": "25%"
        // },
        // How often the context-limit nudge fires (1 = every fetch, 5 = every 5th)
        "nudgeFrequency": 5,
        // Start adding compression reminders after this many
        // messages have happened since the last user message
        "iterationNudgeThreshold": 15,
        // Controls how likely compression is after user messages
        // ("strong" = more likely, "soft" = less likely)
        "nudgeForce": "soft",
        // Tool names whose completed outputs are appended to the compression
        "protectedTools": [],
        // Preserve text wrapped in <protect>...</protect> when compressed
        "protectTags": false,
        // Preserve your messages during compression.
        // Warning: large copy-pasted prompts will never be compressed away
        "protectUserMessages": false,
    },
    // Automatic pruning strategies
    "strategies": {
        // Remove duplicate tool calls (same tool with same arguments)
        "deduplication": {
            "enabled": true,
            // Additional tools to protect from pruning
            "protectedTools": [],
        },
        // Prune tool inputs for errored tools after X turns
        "purgeErrors": {
            "enabled": true,
            // Number of turns before errored tool inputs are pruned
            "turns": 4,
            // Additional tools to protect from pruning
            "protectedTools": [],
        },
        // Prune tool outputs superseded by newer results
        // (re-reads of the same file, repeated idempotent commands)
        "supersede": {
            "enabled": true,
            // Bash command prefixes considered idempotent; older identical
            // commands are pruned when re-run. Replaces this list when set.
            "idempotentPrefixes": [
                "git status",
                "git diff",
                "git log",
                "git branch",
                "git show",
                "ls",
                "pwd",
                "cat",
                "npm test",
                "npm run test",
                "npm run typecheck",
                "npm run lint",
            ],
        },
    },
    // Context Governor: emergency native compaction when the rendered
    // context exceeds a hard threshold
    "fallback": {
        "enabled": true,
        // Only native compaction is supported
        "strategy": "compact",
        // Context size that triggers an emergency compaction
        // (absolute tokens or "X%" of the resolved max limit)
        "hardThreshold": "85%",
        // Target context size after compaction
        "targetAfterCompact": "55%",
        // Minimum context a compaction must preserve
        "minimumPreserveBudget": "25%",
        // Max governor-initiated compactions per session (0 = no cap)
        "maxCompactionAttempts": 2,
        // Turns to wait after a compaction before acting again
        "cooldownTurns": 4,
        // Do not act below this context size
        "minContextToAct": "60%",
        // Show a toast when the governor compacts
        "notify": true,
        // Verbose governor logging (also enables the DCP file logger)
        "debug": false,
        // Custom prompt prepended to the native compaction request
        "customCompactionPrompt": null,
        // Automatically dispatch a continuation turn (with the saved
        // Workflow Continuation Contract) after an emergency compaction
        "autoResume": true,
    },
    // Lossless recall: pruned tool outputs are archived to a local SQLite
    // database (.opencode/dcp-governor/archive.db) and can be retrieved
    // with the `recall` tool
    "archive": {
        "enabled": true,
        // Days to retain archived outputs before vacuuming
        "retentionDays": 30,
    },
}
```

</details>

### Commands

The plugin provides a `/dcp` slash command:

- `/dcp` — Shows available DCP commands
- `/dcp context` — Shows a breakdown of your current session's token usage by category (system, user, assistant, tools, etc.) and how much has been saved through pruning.
- `/dcp stats` — Shows cumulative pruning statistics across all sessions.
- `/dcp sweep` — Prunes all tools since the last user message. Accepts an optional count: `/dcp sweep 10` prunes the last 10 tools. Respects `commands.protectedTools`.
- `/dcp manual [on|off]` — Toggle manual mode or set explicit state. When on, the AI will not autonomously use context management tools.
- `/dcp compress [focus]` — Trigger a single compress tool execution. Optional focus text directs what content to compress, following the active `compress.mode`.
- `/dcp decompress <n>` — Restore a specific active compression by ID (for example `/dcp decompress 2`). Running without an argument shows available compression IDs, token sizes, and topics.
- `/dcp recompress <n>` — Re-apply a user-decompressed compression by ID (for example `/dcp recompress 2`). Running without an argument shows recompressible IDs, token sizes, and topics.
- `/dcp fallback stats` — Shows Context Governor configuration and runtime state (thresholds, cooldown, last reclaim).
- `/dcp fallback resume` — Prints the saved Workflow Continuation Contract from the last governor compaction.
- `/dcp governor log` — Shows recent governor events (act/skip/arm/dispatch/retry/watchdog).

### Prompt Overrides

The plugin exposes six editable prompts:

- `system`
- `compress-range`
- `compress-message`
- `context-limit-nudge`
- `turn-nudge`
- `iteration-nudge`

This feature is disabled by default. Set `experimental.customPrompts` to `true` in your DCP config to activate it.

When enabled, managed defaults are written to `~/.config/opencode/dcp-prompts/defaults/` as plain-text prompt files. A single `README.md` in that directory explains each prompt and how to create overrides.

To customize behavior, add a file with the same name under an overrides directory and edit it as plain text.

To reset an override, delete the matching file from your overrides directory.

### Protected Tools

By default, these tools are always protected from pruning:
`task`, `skill`, `todowrite`, `todoread`, `compress`, `batch`, `plan_enter`, `plan_exit`, `write`, `edit`

The `protectedTools` arrays in `commands` and `strategies` add to this default list.

For the `compress` tool, `compress.protectedTools` ensures specific tool outputs are appended to the compressed summary. By default it includes `task`, `skill`, `todowrite`, and `todoread`.

## Project Layout

```
index.ts                 Plugin entry: hook registration, tool map (compress/recall), config hook
lib/
  hooks.ts               Chat transform pipeline + /dcp command routing + governor integration
  config.ts              Layered jsonc config: keys, validation, merging, defaults
  archive/               SQLite archive (db.ts: dual bun/node backend + FTS5; index.ts: handle API)
  recall/                The recall tool (retrieve by id / FTS query)
  compress/              Compress tool: range & message modes, pipeline, archive footers
  strategies/            deduplication, purge-errors, supersede
  messages/              Message shaping, pruning, nudge injection, token accounting
  governor/              Threshold evaluation, contract capture/derivation, resume dispatch, event log
  commands/              /dcp slash command implementations
  prompts/               System prompt + nudges (user-overridable)
  state/                 Per-session state, tool cache, persistence
tests/                   node:test suite (192 tests)
```

## Development

```bash
npm test            # run the full test suite
npm run typecheck   # tsc --noEmit
npm run build       # bundle to dist/ + emit declarations
npm run deploy:local # build artifact -> ~/.config/opencode/plugins/
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for contribution guidelines.

> **Naming note:** user-facing identifiers are kept from the upstream plugin for compatibility — the config file is `dcp.jsonc`, slash commands live under `/dcp`, and per-project state is stored in `.opencode/dcp-governor/`.

## Impact on Prompt Caching

LLM providers cache prompts based on exact prefix matching. When the plugin prunes content, it changes messages, which invalidates cached prefixes from that point forward.

**Trade-off:** You lose some cache reads but gain token savings from reduced context size and fewer hallucinations from stale context. In most cases, especially in long sessions, the savings outweigh the cache miss cost.

> [!NOTE]
> In testing, cache hit rates were approximately 85% with the plugin vs 90% without.

**No impact for:**

- **Request-based billing** — Providers like GitHub Copilot that charge per request, not tokens.
- **Uniform token pricing** — Providers like Cerebras that bill cached and uncached tokens at the same rate.

## License & Compliance

This project is licensed under the **GNU Affero General Public License v3.0 or later** ([AGPL-3.0-or-later](LICENSE)).

- Full license text: [`LICENSE`](LICENSE)
- Attribution and modification notice: [`NOTICE`](NOTICE)
- Original work: [`@tarquinen/opencode-dcp`](https://github.com/Tarquinen/opencode-dynamic-context-pruning) by Tarquinen (AGPL-3.0-or-later)
- Modified from upstream v3.1.12 on 2026-06-04 by Transcendence Labs

If you make this software's functionality available to users over a network (for example via Gateframe or a hosted OpenCode service), AGPL §13 requires that you offer those users the Corresponding Source. The source for this version is published at <https://github.com/transcendencelabs/gateframe-context-manager>; if you modify it, you must publish your modified source as well.
