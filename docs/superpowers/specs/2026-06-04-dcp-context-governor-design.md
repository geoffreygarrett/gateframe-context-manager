# DCP Context Governor — Design

**Date:** 2026-06-04
**Status:** Approved direction — replace standalone restart plugin with DCP fallback compaction design

## Supersedes

This spec **replaces** the previous `opencode-plugin-restart` standalone-plugin
design in its entirety. The earlier design assumed a separate plugin could
measure post-DCP context at turn start. That assumption is **unsafe**: DCP
performs pruning/compression during message transformation and does not
necessarily modify persisted session history. A separate plugin reading stored
session messages may measure raw unpruned history rather than the actual
rendered/pruned prompt.

The correct solution is a **DCP-based replacement** for the current
trimmer/DCP plugin. The second-stage reclaim must live inside the DCP lifecycle,
which owns the real context transformation path.

## Core Decision

- DCP remains the **primary** context manager.
- This work either **modifies/forks the existing DCP plugin** or packages a
  modified DCP implementation under a new test package name.
- From the user's point of view, it is a **drop-in replacement** for the current
  trimmer/DCP plugin.
- The current trimmer/DCP plugin **must be removed or disabled** when this
  replacement is installed.
- Do **not** create a second independent context manager running beside DCP.
- Do **not** build a standalone `opencode-plugin-restart` plugin for v1.

> **WARNING:** Do not install this replacement beside the original DCP/trimmer
> plugin. Only one context pruning/compaction manager may be active at a time.
> Running two creates lifecycle ambiguity, possible double-compaction, incorrect
> token measurements, unstable behaviour, and hard-to-debug failures.

## Problem Statement

DCP can prune obsolete tool outputs, but long OpenCode sessions may still remain
too large because active user messages, assistant reasoning, plans, specs,
important decisions, and current workflow state remain in context. When the
rendered post-DCP prompt is still too large, OpenCode needs a safe second-stage
reclaim mechanism.

This second-stage mechanism must happen **inside the DCP lifecycle** because DCP
owns the real context transformation path. It must measure the **actual rendered
post-DCP context**, not persisted raw session history.

## Goals

- Measure actual rendered context after DCP has applied pruning/compression.
- Trigger a configurable hard fallback only when normal DCP pruning is
  insufficient.
- Use native OpenCode session compaction as the v1 fallback mechanism.
- Make fallback compaction **target-based**, not exact-token deterministic.
- Preserve workflow continuity through an explicit Workflow Continuation
  Contract.
- Avoid duplicate context managers and plugin lifecycle race conditions.
- Provide clear notifications and stats.
- Keep behaviour deterministic, conservative, observable, reversible, and
  non-destructive.
- Preserve existing DCP behaviour unless the fallback threshold is exceeded.
- Make the replacement easy to install, test, roll back, and share with
  colleagues.

## Non-Goals

- No standalone `opencode-plugin-restart` package in v1.
- No automatic fresh-session restart in v1.
- No automatic session revert in v1.
- No custom right-pane UI.
- No reimplementation of DCP's existing tool-output pruning.
- No destructive history dropping.
- No second independent context manager running beside DCP.
- No installation beside the original DCP/trimmer plugin.
- No exact "trim to precisely X tokens" guarantee.
- No repeated compaction loop in a single turn.

## Architecture

```text
OpenCode prepares model request
        |
        v
DCP message transform runs
        |
        v
DCP prunes/compresses obsolete tool outputs
        |
        v
Measure actual rendered post-DCP context
        |
        v
context > hard fallback threshold?
        | no
        v
continue normally

        | yes
        v
capture Workflow Continuation Contract
        |
        v
inject Workflow Continuation Contract into compaction prompt
        |
        v
run native OpenCode compaction fallback
        |
        v
measure/record before and after token estimate
        |
        v
run post-compaction resume validation
        |
        v
notify user and update stats
```

## Configuration

Conservative default config:

```jsonc
{
    "fallback": {
        "enabled": true,
        "strategy": "compact",
        "hardThreshold": "85%",
        "targetAfterCompact": "55%",
        "minimumPreserveBudget": "25%",
        "maxCompactionAttempts": 1,
        "cooldownTurns": 4,
        "minContextToAct": "60%",
        "notify": true,
        "debug": false,
        "customCompactionPrompt": null,
        "preserveTags": ["spec", "plan"],
    },
}
```

### Config Rules

- `strategy` is `"compact"` only in v1.
- `hardThreshold` controls when fallback compaction may trigger.
- `targetAfterCompact` is the desired post-compaction context size.
- `minimumPreserveBudget` is the minimum context/state preservation budget.
- `maxCompactionAttempts` defaults to `1`.
- `hardThreshold`, `targetAfterCompact`, `minimumPreserveBudget`, and
  `minContextToAct` may be `"N%"` or absolute token counts.
- Percentages resolve against DCP's existing `compress.maxContextLimit`.
- If the limit cannot be resolved, fallback compaction must **disable itself**
  and emit a one-time warning.
- `cooldownTurns` prevents repeated compaction loops.
- `minContextToAct` prevents action on small sessions.
- `customCompactionPrompt` may use OpenCode's supported compaction customization
  hook if available.
- Defaults must be conservative.

## Fallback Compaction Target Rules

Do **not** model fallback compaction as "trim exactly to X tokens". Native
compaction is summary-based and cannot be relied on to hit an exact token count.

Implement **target-based** compaction:

- `hardThreshold` controls when fallback compaction triggers.
- `targetAfterCompact` is advisory.
- The compaction prompt should aim to produce a compact continuation state that
  lands near `targetAfterCompact`.
- If compaction lands above `targetAfterCompact` but below `hardThreshold`,
  accept it.
- If compaction remains above `hardThreshold` after one attempt, warn the user
  and continue safely rather than repeatedly compacting.
- Never sacrifice the Workflow Continuation Contract just to hit the target.
- If the continuation contract itself exceeds the target, preserve correctness
  over size.
- Do not compact below `minimumPreserveBudget` unless a future explicit unsafe
  mode is added.
- Do not run multiple compaction attempts in the same turn unless explicitly
  enabled in future work.

Example interpretation with `compress.maxContextLimit = 100k`:

```text
hardThreshold: 85%          -> fallback may trigger around 85k
targetAfterCompact: 55%     -> fallback aims to land around 55k
minimumPreserveBudget: 25%  -> preserve critical workflow state even if target is missed
```

## Workflow Continuity Guarantee

Fallback compaction may aggressively reduce context. A generic continuation
summary is not enough to guarantee that OpenCode remembers what it was doing,
especially during long implementation tasks with active plans, partial edits,
validation failures, and pending next steps.

The system must not rely only on conversation history or a generic LLM-generated
summary. It must preserve workflow continuity through an **explicit continuation
contract**.

### Workflow Continuation Contract

Before fallback compaction, capture a contract containing:

- current objective
- current implementation step
- active plan/spec name or path
- active files
- files recently modified
- git status summary
- git diff summary
- commands run
- validation/test results
- known failures
- important decisions
- constraints that must not be violated
- open questions/blockers
- next intended action
- confidence score/source metadata

### Persistence

Persist this state **outside** the context window:

```text
.opencode/dcp-governor/workflow-state.json
.opencode/dcp-governor/workflow-state.md
```

- The JSON file is the canonical machine-readable state.
- The Markdown file is a readable continuation note for the model and user.

### Workflow Contract Rules

- If workflow contract capture fails, fallback compaction must **not** run
  automatically.
- The contract must be captured **before** native compaction is triggered.
- The contract must be injected into the compaction prompt.
- The contract must be included in stats/resume inspection.
- Stale workflow-state files must be ignored or clearly marked stale.
- The contract must not claim work is complete unless evidence exists.
- The contract must preserve uncertainty explicitly.

## Compaction Prompt Requirements

Use OpenCode's compaction hook to inject the Workflow Continuation Contract into
the compaction prompt.

The compaction prompt must instruct the model to **preserve**:

- current objective
- current step
- active files
- modified files
- key decisions
- constraints
- validation status
- known failures
- next safe action

The prompt must explicitly say:

- do not invent completed work
- do not hide uncertainty
- do not drop active constraints
- do not omit known failing tests or validation issues
- do not summarize away the next action
- prioritize workflow correctness over target token size

## Post-Compaction Resume Validation

After fallback compaction, require a resume validation step before continuing
normal work.

The resume check compares the compacted continuation summary against the saved
Workflow Continuation Contract. It must verify the compacted state still
contains:

- objective
- current step
- active files
- modified files if any
- next action
- known failures
- constraints
- validation state

If required fields are missing or contradictory, do not proceed silently.
Notify the user:

```text
DCP fallback compacted the session, but workflow continuity confidence is low. Run /dcp fallback resume to inspect state before continuing.
```

## Failure Policy

- If workflow contract capture fails, fallback compaction must not run
  automatically.
- If fallback compaction fails, log the error and allow the turn to continue
  normally.
- If resume validation fails, do not silently continue as if nothing happened.
- A failed workflow continuity check is a **recoverable safety stop**, not a
  fatal error.
- The system must be conservative and preserve user trust over aggressive token
  recovery.

## Safe-Point Requirements

Fallback compaction must only run at safe points. Do **not** compact:

- while a tool call is running
- while a file edit is in progress
- while a shell command is running
- between write and validation steps if the system can detect that validation is
  pending
- during an explicit multi-step operation unless a workflow contract has been
  captured
- while another compaction/reclaim operation is already in progress

## Implementation Guidance

- Prefer **modifying/extending the existing DCP codebase** instead of creating a
  separate plugin.
- If a new package name is used for testing, it must contain the modified DCP
  implementation and replace the old plugin in OpenCode config.
- Locate the point where DCP has access to the transformed/rendered message set
  that will actually be sent to the model.
- Measure **there**, not from persisted session history.
- Keep threshold and trigger logic pure and unit-testable.
- Keep fallback execution wrapped in try/catch.
- A failed fallback must never break the user's turn.
- On failure, log and allow the turn to continue normally unless workflow safety
  requires a user-visible warning.
- Preserve all existing DCP behaviour unless fallback is enabled and threshold
  conditions are met.
- Keep implementation simple, deterministic, and observable.
- Avoid clever lifecycle coupling.

## Packaging and Rollout Model

The plugin replaces the existing DCP/trimmer plugin in OpenCode configuration
during testing. It must **not** be installed alongside the original DCP/trimmer
plugin.

Support a clean test rollout:

- local development install
- test install on Nick's machine
- rollback to the current DCP/trimmer plugin
- packaged install for colleagues
- clear config example
- clear verification commands
- clear uninstall/rollback instructions

### Deployment Requirements

- Provide exact install commands once the package/build method is known.
- Provide exact OpenCode config changes.
- Provide a minimal safe default config.
- Provide a test checklist for validating behaviour.
- Provide rollback instructions.
- Provide a short colleague-facing setup note that Nick can share internally.
- Do not assume all colleagues are technical experts.
- Keep deployment deterministic and easy to reverse.

### Package Naming

Use `DCP Context Governor` as the feature name. Proposed package names:

- `opencode-dcp-context-governor`
- `opencode-dcp-governor`
- a forked DCP package name if modifying the existing repository directly

The package name is secondary. The architectural requirement is that it replaces
the current trimmer/DCP plugin during testing.

## Stats and Visibility

Add a command such as `/dcp fallback stats`, or extend the existing `/dcp stats`.

Stats should show:

- current rendered post-DCP token estimate
- resolved max context limit
- hard fallback threshold
- target after compact
- minimum preserve budget
- whether fallback is armed, disabled, cooling down, or recently triggered
- last reclaim result if available
- active fallback strategy
- last workflow contract timestamp
- active objective
- active step
- active files count
- last git status hash
- last compaction continuity confidence
- whether resume validation passed
- plugin/package version

On fallback trigger, notify with a message like:

```text
DCP fallback compacted context: 92k -> 56k
```

Add a command `/dcp fallback resume` that prints the saved Workflow Continuation
Contract and the compacted continuation summary so the user can inspect whether
the agent still knows what it is doing.

## Test Plan for Nick

- Install the replacement plugin locally.
- Disable/remove the old DCP/trimmer plugin from OpenCode config.
- Enable the new replacement plugin.
- Start a long OpenCode session.
- Confirm normal DCP pruning still works.
- Confirm fallback compaction does not trigger below threshold.
- Lower `hardThreshold` temporarily to force fallback compaction.
- Confirm the Workflow Continuation Contract is created.
- Confirm the notification appears.
- Run `/dcp fallback stats` or the chosen stats command.
- Run `/dcp fallback resume`.
- Confirm objective, current step, active files, constraints, validation state,
  and next action are preserved.
- Confirm session remains usable after compaction.
- Restore conservative threshold.
- Document any issues before rolling out to colleagues.

## Colleague Rollout Requirements

Before sharing with colleagues, prepare:

- package install method
- known-good config block
- how to confirm it is active
- how to view stats
- how to inspect resume state
- how to disable it
- how to roll back to the previous plugin
- known limitations
- recommended OpenCode version
- known incompatible plugins, especially other context managers

The agent provides Nick with a short colleague-facing deployment note once
implementation packaging is decided.

## Testing Requirements

- Test threshold parsing for `"N%"` and absolute token counts.
- Test `targetAfterCompact` parsing and resolution.
- Test `minimumPreserveBudget` parsing and resolution.
- Test hard threshold resolution against `compress.maxContextLimit`.
- Test disabled behaviour when no max context limit can be resolved.
- Test cooldown behaviour.
- Test `minContextToAct`.
- Test that fallback does not trigger below threshold.
- Test that fallback triggers above threshold.
- Test that fallback accepts results below hard threshold even if above target.
- Test that fallback warns if still above hard threshold after one attempt.
- Test that repeated compaction does not happen in the same turn.
- Test workflow contract creation.
- Test workflow contract injection into the compaction prompt.
- Test post-compaction resume validation.
- Test missing required fields causing a warning instead of silent continuation.
- Test failure handling so a failed compaction does not interrupt the turn.
- Test stats output formatting.
- Test `/dcp fallback resume` output.
- Test replacement install/rollback instructions where possible.

## Removed From Prior Plan

- Removed `mechanisms/restart.ts` from the v1 plan.
- Removed `mechanisms/revert.ts` from the v1 plan.
- Removed "switch session in TUI" requirements.
- Removed "checkpoint summary -> session.create -> seed resume prompt" from
  automatic behaviour.
- Removed claims that turn-start measurement is post-prune by construction.
- Removed dependency on detecting DCP from a separate plugin; this now belongs
  inside the DCP replacement.
- Removed any implication that the standalone restart plugin should run beside
  DCP.

## Future Work

- Manual `/dcp restart` command that creates a fresh session with a generated
  resume prompt.
- Manual `/dcp revert` command only if OpenCode supports safe user-confirmed
  session history changes.
- Better compaction prompt templates for specs, plans, and active tasks.
- Optional dry-run mode showing what would trigger without compacting.
- Optional colleague rollout helper script.
- Optional unsafe/aggressive mode, explicitly opt-in only, allowing more
  aggressive compaction below the normal preserve budget.
- Optional richer UI if OpenCode exposes suitable plugin UI APIs in future.
