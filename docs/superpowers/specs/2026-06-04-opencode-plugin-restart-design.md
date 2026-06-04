# opencode-plugin-restart — Design

**Date:** 2026-06-04
**Status:** Approved (pending spec review)

## Problem

opencode's context window fills up during long sessions. The DCP plugin
(`@tarquinen/opencode-dcp`) prunes obsolete **tool outputs**, but it cannot
shrink user messages, assistant reasoning, or active plans/specs. As a result,
context can remain too large even after DCP has pruned (e.g. staying near ~90k
when the configured limit is 100k).

The user's current manual workaround is: checkpoint a summary, restart, and
resume from a prompt. This plugin automates reclaiming context space when it
stays too big **after DCP has already pruned**.

## Goals

- Detect when post-prune context exceeds a configurable threshold.
- Reclaim space via a **user-selectable mechanism**.
- Measure context **only after DCP has pruned** (never before).
- Resolve thresholds against **DCP's `maxContextLimit`** (the "big context"
  number), or an explicit user override.
- Surface live behaviour via **toasts** and a **`/restart stats`** command.

## Non-Goals

- No custom "right pane" UI widget (not exposed by the opencode plugin API).
- No re-implementation of DCP's tool-output pruning.
- No literal OS-process restart of opencode.

## Architecture

```
New user turn begins
        |
        v
[measure-after-prune]  <- reads current message history + token count
        |                 (DCP's transform already applied to prior turn)
        v
context > threshold? --no--> do nothing, let turn proceed
        | yes
        v
[mechanism dispatcher]  <- picks configured strategy
        |
        |- "compact"  -> session.summarize (+ optional custom resume prompt
        |                via experimental.session.compacting hook)
        |- "restart"  -> checkpoint summary -> session.create -> seed resume
        |                prompt -> switch session in TUI
        |- "revert"   -> capture summary -> session.revert to drop old turns
        |
        v
[notify]  -> tui.showToast("Reclaimed context: 92k -> 64k")
```

### Components

| Component | Responsibility |
|-----------|---------------|
| `index.ts` | Plugin entry; registers hooks; wires components |
| `config.ts` | Load + validate config; defaults; resolve max limit |
| `measure.ts` | Compute current context token size from session messages |
| `trigger.ts` | Decide if/when to fire (threshold, turn-start timing, cooldown, floor) |
| `mechanisms/compact.ts` | Native summarize strategy |
| `mechanisms/restart.ts` | Fresh-session + resume-prompt strategy |
| `mechanisms/revert.ts` | Revert-history strategy |
| `stats.ts` | `/restart stats` breakdown + reclaim toasts |
| `notify.ts` | Toasts / logging |

Mechanisms share a common interface `reclaim(ctx): Promise<Result>` so they are
swappable and independently testable. `client` is injected for testability.

## Timing: Measuring After Prune

DCP prunes via `experimental.chat.messages.transform`, which runs as context is
assembled for the model. By the time a **new** user turn begins, the prior
turn's pruning has already been applied. The plugin therefore measures at
**turn start**, which is post-prune by construction — no coupling to DCP's
internal events. If above threshold, it fires the chosen mechanism before the
expensive turn proceeds.

## Limit Resolution (against DCP's maxContextLimit)

Priority order:

1. `restart.maxContextLimit` — explicit user override (`"N%"` or number).
2. DCP's `compress.maxContextLimit` (+ `modelMaxLimits`) if DCP is detected.
3. Neither available → plugin **disables itself** and emits a one-time
   toast/log: `"restart: set restart.maxContextLimit (DCP not detected)"`.

The plugin does **not** fall back to the model context window — percentages are
always relative to the DCP "big context" number (or the explicit override).

`threshold: "70%"` resolves to `0.70 × resolvedMaxLimit`. If the resolved limit
is itself `"N%"`, it is resolved against the model's context window first, then
the percentage is applied.

## Configuration

Read via the `config` hook from opencode's plugin config. All keys optional
with sensible defaults.

```jsonc
{
  "restart": {
    // Core
    "enabled": true,                // master on/off
    "mechanism": "compact",         // "compact" | "restart" | "revert"
    "threshold": "70%",             // fire when post-prune context exceeds this
                                    //   "70%" = % of resolved max limit
                                    //   60000 = absolute token count
    "maxContextLimit": null,        // required if DCP not installed; "N%" or number
                                    //   overrides DCP's value when set

    // Timing / safety
    "measureAfterPrune": true,      // only measure at turn-start (post-DCP)
    "cooldownTurns": 2,             // min turns between reclaims (anti-thrash)
    "minContextToAct": "40%",       // never act below this

    // Mechanism: compact
    "compact": {
      "customPrompt": null,         // override compaction prompt; null = default
      "preserveTags": ["spec", "plan"]
    },

    // Mechanism: restart (key differs from namespace to avoid restart.restart.*)
    "onRestart": {
      "resumePromptTemplate": null, // template for the seed prompt
      "switchInTui": true,          // auto-switch TUI to the new session
      "carryTodos": true            // copy todo state into the new session
    },

    // Mechanism: revert
    "revert": {
      "keepLastTurns": 4,           // recent turns to preserve
      "summarizeDropped": true      // capture a summary before dropping
    },

    // Feedback
    "notify": true,                 // toast on reclaim
    "debug": false                  // verbose logging
  }
}
```

`threshold` / `maxContextLimit` accept `"N%"` or a raw number, mirroring DCP's
own `number | "N%"` convention.

## Error Handling

- Every mechanism wrapped in try/catch — a failed reclaim must never break the
  user's turn. On error: log + debug-toast, let the turn proceed unmodified.
- Anti-thrash: `cooldownTurns` + per-session "last reclaim turn" guard.
- Safety floor: `minContextToAct` blocks action on small contexts.
- DCP-not-installed and no override: plugin stays inert, tells user once.

## Statistics Surface

No custom right-pane is possible via the plugin API. Instead:

- **Toast on each reclaim**, e.g. `"Reclaimed context: 92k -> 64k"`.
- **`/restart stats`** command prints a full breakdown into the conversation:
  current tokens, resolved limit, pct, active mechanism, last reclaim, cooldown
  state.

## Testing

Toolchain matches DCP: `tsx --test`. Unit tests per component:

- `measure` — token math + pct against a mocked limit.
- `trigger` — threshold/cooldown/floor logic (pure function).
- `config` — parsing `"N%"` vs number, defaults, DCP-limit resolution,
  disable-when-unresolved.
- each `mechanism` — mocked `client` asserting correct SDK calls.

## Packaging

- ESM (`"type": "module"`), default export `Plugin` from `@opencode-ai/plugin`.
- peerDependency `@opencode-ai/plugin`.
- Build with tsup + `tsc --emitDeclarationOnly` (matches DCP convention).
- prettier + typescript dev deps.
