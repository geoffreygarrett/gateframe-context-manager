# DCP Context Governor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a drop-in replacement for the `@tarquinen/opencode-dcp` plugin that adds a "context governor" fallback: when the post-DCP rendered context exceeds a hard threshold, it captures a Workflow Continuation Contract, triggers native OpenCode compaction with the contract injected, validates the result, and notifies the user.

**Architecture:** Fork the DCP TypeScript source into this repo (AGPL-3.0). Add a self-contained `lib/governor/` module with pure, unit-testable threshold/parsing logic plus side-effecting orchestration. Wire measurement into the existing `experimental.chat.messages.transform` handler (post-prune), add an `experimental.session.compacting` hook for contract injection, extend the config system with a `fallback` namespace, and add `/dcp fallback stats` and `/dcp fallback resume` commands.

**Tech Stack:** TypeScript (ESM), @opencode-ai/plugin, @opencode-ai/sdk, @anthropic-ai/tokenizer, tsup + tsc build, tsx test runner (`node --import tsx --test`), prettier.

---

## Source of Truth

- **Spec:** `docs/superpowers/specs/2026-06-04-dcp-context-governor-design.md` (authoritative; read it before starting).
- **Upstream DCP source (reference, do NOT edit in place):** `/tmp/opencode/dcp-src` — cloned from github.com/Tarquinen/opencode-dynamic-context-pruning @ 3.1.12. The npm tarball ships only `dist/`, so we fork from this GitHub source.

## File Structure

Files created/modified in THIS repo (`/home/nick/projects/opencode-plugin-restart`):

- **Forked from upstream (Task 1):** entire DCP source tree (`index.ts`, `lib/**`, `tests/**`, `package.json`, `tsconfig`, `tsup` config, `prettier`, `LICENSE`, `README.md`, `dcp.schema.json`, `scripts/`).
- **Create `lib/governor/parse.ts`** — pure functions: `parseBudget(value, limit)` (resolve `"N%"` or absolute number against a limit), `resolveMaxLimit(config)` (resolve `compress.maxContextLimit`). No side effects.
- **Create `lib/governor/threshold.ts`** — pure decision logic: `evaluateGovernor(input): GovernorDecision` deciding whether to act given measured tokens, thresholds, cooldown, minContextToAct.
- **Create `lib/governor/contract.ts`** — capture + persist the Workflow Continuation Contract to `.opencode/dcp-governor/`.
- **Create `lib/governor/resume.ts`** — post-compaction resume validation (pure checker + reporting).
- **Create `lib/governor/index.ts`** — orchestrator `runGovernor(ctx)` called from the message-transform handler; barrel exports.
- **Create `lib/governor/types.ts`** — `FallbackConfig`, `GovernorDecision`, `WorkflowContract`, `GovernorRuntimeState`.
- **Modify `lib/config.ts`** — add `FallbackConfig` interface + `fallback` field, defaults, merge, clone, valid keys, type validation.
- **Modify `lib/state/types.ts`** — add `governor: GovernorRuntimeState` to `SessionState`.
- **Modify `lib/state/state.ts`** — initialize `governor` in `createSessionState()`.
- **Modify `lib/hooks.ts`** — call `runGovernor()` near the end of `createChatMessageTransformHandler`; add `fallback` branch to `createCommandExecuteHandler`.
- **Modify `index.ts`** — add `experimental.session.compacting` hook.
- **Create `lib/commands/fallback.ts`** — `handleFallbackStatsCommand`, `handleFallbackResumeCommand`.
- **Modify `lib/commands/index.ts`** — export the new handlers.
- **Create `tests/governor-parse.test.ts`, `tests/governor-threshold.test.ts`, `tests/governor-contract.test.ts`, `tests/governor-resume.test.ts`** — unit tests.

---

## Task 1: Fork the DCP source into this repo

**Files:**

- Create: all of `/home/nick/projects/opencode-plugin-restart` source from `/tmp/opencode/dcp-src` (excluding `.git`, `node_modules`, `dist`, `package-lock.json` regenerated later)

- [ ] **Step 1: Copy source tree (excluding VCS/build artifacts)**

```bash
cd /home/nick/projects/opencode-plugin-restart
rsync -a --exclude='.git' --exclude='node_modules' --exclude='dist' /tmp/opencode/dcp-src/ ./
```

- [ ] **Step 2: Verify the LICENSE (AGPL-3.0) and attribution are present**

Run: `ls LICENSE && head -5 LICENSE`
Expected: GNU AFFERO GENERAL PUBLIC LICENSE text present. (AGPL requires we keep it; this fork stays AGPL-3.0.)

- [ ] **Step 3: Install dependencies and confirm baseline build + tests pass BEFORE any changes**

```bash
npm install
npm run typecheck
npm test
```

Expected: typecheck clean; existing upstream tests pass. This establishes a known-good baseline. If anything fails here, STOP and resolve before proceeding (do not layer Governor changes on a broken baseline).

- [ ] **Step 4: Rename the package and add attribution in README**

Edit `package.json`: set `"name": "opencode-dcp-governor"`, `"version": "0.1.0"`, keep `"license": "AGPL-3.0-or-later"`. Add a `README.md` note at top: "Fork of @tarquinen/opencode-dcp (AGPL-3.0) adding a context-governor fallback. Original by Tarquinen." Keep all original DCP behavior intact.

- [ ] **Step 5: Commit the baseline fork**

```bash
git add -A
git commit -m "chore: fork @tarquinen/opencode-dcp 3.1.12 as opencode-dcp-governor baseline"
```

---

## Task 2: Governor types

**Files:**

- Create: `lib/governor/types.ts`

- [ ] **Step 1: Write the types**

```typescript
// lib/governor/types.ts

/** A budget expressed as an absolute token count or a percentage of the max limit. */
export type Budget = number | `${number}%`

export interface FallbackConfig {
    enabled: boolean
    strategy: "compact"
    hardThreshold: Budget
    targetAfterCompact: Budget
    minimumPreserveBudget: Budget
    maxCompactionAttempts: number
    cooldownTurns: number
    minContextToAct: Budget
    notify: boolean
    debug: boolean
    customCompactionPrompt: string | null
    preserveTags: string[]
}

export interface WorkflowContract {
    capturedAt: number
    sessionId: string
    objective: string
    currentStep: string
    activePlanOrSpecPath: string | null
    activeFiles: string[]
    recentlyModifiedFiles: string[]
    gitStatusSummary: string
    gitDiffSummary: string
    commandsRun: string[]
    validationResults: string
    knownFailures: string[]
    importantDecisions: string[]
    constraints: string[]
    openQuestions: string[]
    nextIntendedAction: string
    confidence: "high" | "medium" | "low"
    source: "auto"
}

export type GovernorAction = "act" | "skip"

export interface GovernorDecision {
    action: GovernorAction
    reason: string
    measuredTokens: number
    maxLimit: number
    hardThresholdTokens: number
    targetTokens: number
    minPreserveTokens: number
    minActTokens: number
}

export interface GovernorRuntimeState {
    cooldownRemaining: number
    lastReclaim: { at: number; beforeTokens: number; afterTokens: number; ok: boolean } | null
    lastContractPath: string | null
    lastContinuityConfidence: "high" | "medium" | "low" | null
    lastResumeValidationPassed: boolean | null
    pendingCompaction: boolean
    disabledReason: string | null
}

export function createGovernorRuntimeState(): GovernorRuntimeState {
    return {
        cooldownRemaining: 0,
        lastReclaim: null,
        lastContractPath: null,
        lastContinuityConfidence: null,
        lastResumeValidationPassed: null,
        pendingCompaction: false,
        disabledReason: null,
    }
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS (no consumers yet, file compiles standalone).

- [ ] **Step 3: Commit**

```bash
git add lib/governor/types.ts
git commit -m "feat(governor): add governor types"
```

---

## Task 3: Budget parsing (pure, TDD)

**Files:**

- Create: `lib/governor/parse.ts`
- Test: `tests/governor-parse.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/governor-parse.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { parseBudget, resolveMaxLimit } from "../lib/governor/parse"

test("parseBudget: absolute number returns itself", () => {
    assert.equal(parseBudget(42000, 100000), 42000)
})

test("parseBudget: percentage resolves against limit", () => {
    assert.equal(parseBudget("85%", 100000), 85000)
})

test("parseBudget: percentage rounds to nearest integer", () => {
    assert.equal(parseBudget("33%", 100000), 33000)
    assert.equal(parseBudget("12.5%", 80000), 10000)
})

test("parseBudget: invalid string throws", () => {
    assert.throws(() => parseBudget("abc" as any, 100000))
})

test("resolveMaxLimit: numeric compress.maxContextLimit returned directly", () => {
    assert.equal(resolveMaxLimit({ compress: { maxContextLimit: 120000 } } as any), 120000)
})

test("resolveMaxLimit: unresolvable returns null", () => {
    assert.equal(resolveMaxLimit({ compress: {} } as any), null)
    assert.equal(resolveMaxLimit({} as any), null)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/governor-parse.test.ts`
Expected: FAIL (module `../lib/governor/parse.ts` not found).

- [ ] **Step 3: Write minimal implementation**

```typescript
// lib/governor/parse.ts
import type { Budget } from "./types"

export function parseBudget(value: Budget, limit: number): number {
    if (typeof value === "number") return value
    const match = /^(\d+(?:\.\d+)?)%$/.exec(value)
    if (!match) throw new Error(`Invalid budget value: ${value}`)
    const pct = Number(match[1])
    return Math.round((pct / 100) * limit)
}

export function resolveMaxLimit(config: {
    compress?: { maxContextLimit?: number | `${number}%` }
}): number | null {
    const raw = config?.compress?.maxContextLimit
    if (typeof raw === "number" && raw > 0) return raw
    return null
}
```

Note: `compress.maxContextLimit` may itself be a percentage string in upstream config, but for the Governor's purposes a numeric absolute limit is required to resolve our budgets. If it is a percentage or missing, `resolveMaxLimit` returns `null` and the Governor disables itself (Task 7).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/governor-parse.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add lib/governor/parse.ts tests/governor-parse.test.ts
git commit -m "feat(governor): add budget parsing with tests"
```

---

## Task 4: Threshold decision logic (pure, TDD)

**Files:**

- Create: `lib/governor/threshold.ts`
- Test: `tests/governor-threshold.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/governor-threshold.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { evaluateGovernor } from "../lib/governor/threshold"
import type { FallbackConfig } from "../lib/governor/types"

const baseConfig: FallbackConfig = {
    enabled: true,
    strategy: "compact",
    hardThreshold: "85%",
    targetAfterCompact: "55%",
    minimumPreserveBudget: "25%",
    maxCompactionAttempts: 1,
    cooldownTurns: 4,
    minContextToAct: "60%",
    notify: true,
    debug: false,
    customCompactionPrompt: null,
    preserveTags: ["spec", "plan"],
}

const ACT = {
    config: baseConfig,
    maxLimit: 100000,
    measuredTokens: 90000,
    cooldownRemaining: 0,
    safePoint: true,
}

test("acts when above hardThreshold, not cooling, above minContextToAct, at safe point", () => {
    const d = evaluateGovernor(ACT)
    assert.equal(d.action, "act")
})

test("skips when below hardThreshold", () => {
    const d = evaluateGovernor({ ...ACT, measuredTokens: 80000 })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /below hard threshold/i)
})

test("skips when cooling down even if above threshold", () => {
    const d = evaluateGovernor({ ...ACT, measuredTokens: 95000, cooldownRemaining: 2 })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /cooldown/i)
})

test("skips when not at a safe point even if above threshold", () => {
    const d = evaluateGovernor({ ...ACT, measuredTokens: 95000, safePoint: false })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /safe point/i)
})

test("skips when below minContextToAct (guards tiny contexts)", () => {
    const d = evaluateGovernor({
        ...ACT,
        config: { ...baseConfig, hardThreshold: "50%" },
        measuredTokens: 55000, // above 50% hard but below 60% minContextToAct
    })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /minimum context/i)
})

test("computes resolved token fields", () => {
    const d = evaluateGovernor(ACT)
    assert.equal(d.hardThresholdTokens, 85000)
    assert.equal(d.targetTokens, 55000)
    assert.equal(d.minPreserveTokens, 25000)
    assert.equal(d.minActTokens, 60000)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/governor-threshold.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Write minimal implementation**

```typescript
// lib/governor/threshold.ts
import { parseBudget } from "./parse"
import type { FallbackConfig, GovernorDecision } from "./types"

export interface EvaluateInput {
    config: FallbackConfig
    maxLimit: number
    measuredTokens: number
    cooldownRemaining: number
    /** False if a tool/edit/shell/reclaim is in progress (spec Safe-Point Requirements). */
    safePoint: boolean
}

export function evaluateGovernor(input: EvaluateInput): GovernorDecision {
    const { config, maxLimit, measuredTokens, cooldownRemaining, safePoint } = input
    const hardThresholdTokens = parseBudget(config.hardThreshold, maxLimit)
    const targetTokens = parseBudget(config.targetAfterCompact, maxLimit)
    const minPreserveTokens = parseBudget(config.minimumPreserveBudget, maxLimit)
    const minActTokens = parseBudget(config.minContextToAct, maxLimit)

    const base = {
        measuredTokens,
        maxLimit,
        hardThresholdTokens,
        targetTokens,
        minPreserveTokens,
        minActTokens,
    }

    if (!safePoint) {
        return {
            action: "skip",
            reason: "not at a safe point (tool/edit/shell/reclaim in progress)",
            ...base,
        }
    }
    if (cooldownRemaining > 0) {
        return {
            action: "skip",
            reason: `cooldown active (${cooldownRemaining} turns remaining)`,
            ...base,
        }
    }
    if (measuredTokens < minActTokens) {
        return {
            action: "skip",
            reason: `below minimum context to act (${measuredTokens} < ${minActTokens})`,
            ...base,
        }
    }
    if (measuredTokens < hardThresholdTokens) {
        return {
            action: "skip",
            reason: `below hard threshold (${measuredTokens} < ${hardThresholdTokens})`,
            ...base,
        }
    }
    return {
        action: "act",
        reason: `above hard threshold (${measuredTokens} >= ${hardThresholdTokens})`,
        ...base,
    }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/governor-threshold.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add lib/governor/threshold.ts tests/governor-threshold.test.ts
git commit -m "feat(governor): add threshold decision logic with tests"
```

---

## Task 5: Config integration (`fallback` namespace)

**Files:**

- Modify: `lib/config.ts` (interface ~58-74, defaults ~656-704, clone ~899-930, merge ~932-952, VALID_CONFIG_KEYS ~93-137, validateConfigTypes)

- [ ] **Step 1: Add the `fallback` field to `PluginConfig` and import `FallbackConfig`**

At the top of `lib/config.ts`, add: `import type { FallbackConfig } from "./governor/types"`. In the `PluginConfig` interface add: `fallback: FallbackConfig`.

- [ ] **Step 2: Add `fallback` defaults to `defaultConfig`**

```typescript
// inside defaultConfig object
fallback: {
    enabled: true,
    strategy: "compact",
    hardThreshold: "85%",
    targetAfterCompact: "55%",
    minimumPreserveBudget: "25%",
    maxCompactionAttempts: 1,
    cooldownTurns: 4,
    minContextToAct: "60%",
    notify: true,
    debug: false,
    customCompactionPrompt: null,
    preserveTags: ["spec", "plan"],
},
```

- [ ] **Step 3: Wire `fallback` into `deepCloneConfig` and `mergeLayer`**

In `deepCloneConfig()`, deep-copy `fallback` (including the `preserveTags` array: `[...source.fallback.preserveTags]`). In `mergeLayer()`, shallow-merge `fallback` keys from the incoming layer over the base (`{ ...base.fallback, ...layer.fallback }`), replacing `preserveTags` array wholesale if present.

- [ ] **Step 4: Add valid key paths**

Add to `VALID_CONFIG_KEYS`: `fallback`, `fallback.enabled`, `fallback.strategy`, `fallback.hardThreshold`, `fallback.targetAfterCompact`, `fallback.minimumPreserveBudget`, `fallback.maxCompactionAttempts`, `fallback.cooldownTurns`, `fallback.minContextToAct`, `fallback.notify`, `fallback.debug`, `fallback.customCompactionPrompt`, `fallback.preserveTags`.

- [ ] **Step 5: Add type validation in `validateConfigTypes`**

Validate: `enabled`/`notify`/`debug` are booleans; `strategy === "compact"`; `hardThreshold`/`targetAfterCompact`/`minimumPreserveBudget`/`minContextToAct` are number or `/^\d+(\.\d+)?%$/` string; `maxCompactionAttempts`/`cooldownTurns` are non-negative integers; `customCompactionPrompt` is string or null; `preserveTags` is string[]. On invalid, push a descriptive validation error using the same pattern as existing checks in this function.

- [ ] **Step 6: Typecheck and run full suite**

Run: `npm run typecheck && npm test`
Expected: PASS. Existing config tests still pass; new `fallback` defaults present.

- [ ] **Step 7: Commit**

```bash
git add lib/config.ts
git commit -m "feat(governor): add fallback config namespace"
```

---

## Task 6: SessionState governor field

**Files:**

- Modify: `lib/state/types.ts` (add field to `SessionState`)
- Modify: `lib/state/state.ts` (`createSessionState`)

- [ ] **Step 1: Add field to `SessionState`**

In `lib/state/types.ts`, add import `import type { GovernorRuntimeState } from "../governor/types"` and add field `governor: GovernorRuntimeState` to the `SessionState` interface.

- [ ] **Step 2: Initialize in `createSessionState`**

In `lib/state/state.ts`, import `createGovernorRuntimeState` from `../governor/types` and set `governor: createGovernorRuntimeState()` in the returned object.

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add lib/state/types.ts lib/state/state.ts
git commit -m "feat(governor): add governor runtime state to session"
```

---

## Task 7: Contract capture + persistence (TDD)

**Files:**

- Create: `lib/governor/contract.ts`
- Test: `tests/governor-contract.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/governor-contract.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { persistContract, renderContractMarkdown } from "../lib/governor/contract"
import type { WorkflowContract } from "../lib/governor/types"

function sampleContract(): WorkflowContract {
    return {
        capturedAt: 1700000000000,
        sessionId: "ses_123",
        objective: "Implement governor",
        currentStep: "writing contract module",
        activePlanOrSpecPath: "docs/plan.md",
        activeFiles: ["lib/governor/contract.ts"],
        recentlyModifiedFiles: ["lib/config.ts"],
        gitStatusSummary: "1 file modified",
        gitDiffSummary: "+10 -2",
        commandsRun: ["npm test"],
        validationResults: "all tests passing",
        knownFailures: [],
        importantDecisions: ["fork DCP"],
        constraints: ["preserve DCP behavior"],
        openQuestions: [],
        nextIntendedAction: "trigger compaction",
        confidence: "high",
        source: "auto",
    }
}

test("persistContract writes json and md into .opencode/dcp-governor", () => {
    const dir = mkdtempSync(join(tmpdir(), "gov-"))
    const { jsonPath, mdPath } = persistContract(dir, sampleContract())
    assert.ok(existsSync(jsonPath))
    assert.ok(existsSync(mdPath))
    const parsed = JSON.parse(readFileSync(jsonPath, "utf8"))
    assert.equal(parsed.objective, "Implement governor")
    assert.ok(jsonPath.includes(join(".opencode", "dcp-governor")))
})

test("renderContractMarkdown includes objective, step, next action, failures section", () => {
    const md = renderContractMarkdown(sampleContract())
    assert.match(md, /Implement governor/)
    assert.match(md, /writing contract module/)
    assert.match(md, /trigger compaction/)
    assert.match(md, /Known Failures/i)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/governor-contract.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Write minimal implementation**

```typescript
// lib/governor/contract.ts
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { WorkflowContract } from "./types"

const DIR = join(".opencode", "dcp-governor")

export function renderContractMarkdown(c: WorkflowContract): string {
    const list = (items: string[]) =>
        items.length ? items.map((i) => `- ${i}`).join("\n") : "- (none)"
    return [
        `# Workflow Continuation Contract`,
        ``,
        `- Captured: ${new Date(c.capturedAt).toISOString()}`,
        `- Session: ${c.sessionId}`,
        `- Confidence: ${c.confidence}`,
        ``,
        `## Objective`,
        c.objective || "(unknown)",
        ``,
        `## Current Step`,
        c.currentStep || "(unknown)",
        ``,
        `## Active Plan/Spec`,
        c.activePlanOrSpecPath ?? "(none)",
        ``,
        `## Active Files`,
        list(c.activeFiles),
        ``,
        `## Recently Modified Files`,
        list(c.recentlyModifiedFiles),
        ``,
        `## Git Status`,
        c.gitStatusSummary || "(none)",
        ``,
        `## Git Diff Summary`,
        c.gitDiffSummary || "(none)",
        ``,
        `## Commands Run`,
        list(c.commandsRun),
        ``,
        `## Validation Results`,
        c.validationResults || "(none)",
        ``,
        `## Known Failures`,
        list(c.knownFailures),
        ``,
        `## Important Decisions`,
        list(c.importantDecisions),
        ``,
        `## Constraints`,
        list(c.constraints),
        ``,
        `## Open Questions / Blockers`,
        list(c.openQuestions),
        ``,
        `## Next Intended Action`,
        c.nextIntendedAction || "(unknown)",
        ``,
    ].join("\n")
}

export function persistContract(
    rootDir: string,
    contract: WorkflowContract,
): { jsonPath: string; mdPath: string } {
    const outDir = join(rootDir, DIR)
    mkdirSync(outDir, { recursive: true })
    const jsonPath = join(outDir, "workflow-state.json")
    const mdPath = join(outDir, "workflow-state.md")
    writeFileSync(jsonPath, JSON.stringify(contract, null, 2), "utf8")
    writeFileSync(mdPath, renderContractMarkdown(contract), "utf8")
    return { jsonPath, mdPath }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/governor-contract.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add lib/governor/contract.ts tests/governor-contract.test.ts
git commit -m "feat(governor): add contract persistence with tests"
```

---

## Task 8: Resume validation (TDD)

**Files:**

- Create: `lib/governor/resume.ts`
- Test: `tests/governor-resume.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// tests/governor-resume.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { validateResume } from "../lib/governor/resume"
import type { WorkflowContract } from "../lib/governor/types"

function contract(): WorkflowContract {
    return {
        capturedAt: 1,
        sessionId: "s",
        objective: "Build the parser",
        currentStep: "implementing tokenizer",
        activePlanOrSpecPath: "docs/plan.md",
        activeFiles: ["lib/tokenizer.ts"],
        recentlyModifiedFiles: [],
        gitStatusSummary: "",
        gitDiffSummary: "",
        commandsRun: [],
        validationResults: "2 tests failing",
        knownFailures: ["edge case X fails"],
        importantDecisions: [],
        constraints: ["no new deps"],
        openQuestions: [],
        nextIntendedAction: "fix edge case X",
        confidence: "high",
        source: "auto",
    }
}

test("passes when summary mentions objective, next action, and known failure", () => {
    const summary =
        "We are building the parser. Next: fix edge case X. Note: edge case X fails. Constraint: no new deps. File lib/tokenizer.ts."
    const r = validateResume(contract(), summary)
    assert.equal(r.passed, true)
    assert.equal(r.missing.length, 0)
})

test("fails and lists missing items when summary drops the known failure and next action", () => {
    const summary = "We finished building the parser successfully."
    const r = validateResume(contract(), summary)
    assert.equal(r.passed, false)
    assert.ok(r.missing.includes("nextIntendedAction"))
    assert.ok(r.missing.includes("knownFailures"))
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/governor-resume.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Write minimal implementation**

```typescript
// lib/governor/resume.ts
import type { WorkflowContract } from "./types"

export interface ResumeValidation {
    passed: boolean
    missing: string[]
    confidence: "high" | "medium" | "low"
}

function mentions(haystack: string, needle: string): boolean {
    const h = haystack.toLowerCase()
    const n = needle.trim().toLowerCase()
    return n.length > 0 && h.includes(n)
}

export function validateResume(
    contract: WorkflowContract,
    compactedSummary: string,
): ResumeValidation {
    const missing: string[] = []

    if (contract.objective && !mentions(compactedSummary, contract.objective)) {
        missing.push("objective")
    }
    if (contract.currentStep && !mentions(compactedSummary, contract.currentStep)) {
        missing.push("currentStep")
    }
    if (contract.nextIntendedAction && !mentions(compactedSummary, contract.nextIntendedAction)) {
        missing.push("nextIntendedAction")
    }
    const failuresPreserved =
        contract.knownFailures.length === 0 ||
        contract.knownFailures.some((f) => mentions(compactedSummary, f))
    if (!failuresPreserved) missing.push("knownFailures")

    const activeFilesPreserved =
        contract.activeFiles.length === 0 ||
        contract.activeFiles.some((f) => mentions(compactedSummary, f))
    if (!activeFilesPreserved) missing.push("activeFiles")

    const passed = missing.length === 0
    const confidence: ResumeValidation["confidence"] = passed
        ? "high"
        : missing.length <= 1
          ? "medium"
          : "low"
    return { passed, missing, confidence }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/governor-resume.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add lib/governor/resume.ts tests/governor-resume.test.ts
git commit -m "feat(governor): add resume validation with tests"
```

---

## Task 9: Contract auto-capture from session

**Files:**

- Modify: `lib/governor/contract.ts` (add `captureContract`)

- [ ] **Step 1: Add `captureContract` that builds a `WorkflowContract` from available signals**

```typescript
// append to lib/governor/contract.ts
import { execSync } from "node:child_process"
import type { GovernorCaptureInput } from "./types"

function safeGit(cmd: string, cwd: string): string {
    try {
        return execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    } catch {
        return ""
    }
}

export function captureContract(input: GovernorCaptureInput): WorkflowContract {
    const { sessionId, rootDir, derived } = input
    const gitStatus = safeGit("git status --porcelain", rootDir)
    const gitDiffStat = safeGit("git diff --stat", rootDir)
    return {
        capturedAt: Date.now(),
        sessionId,
        objective: derived.objective || "(unknown — verify before relying on summary)",
        currentStep: derived.currentStep || "(unknown)",
        activePlanOrSpecPath: derived.activePlanOrSpecPath ?? null,
        activeFiles: derived.activeFiles ?? [],
        recentlyModifiedFiles: gitStatus
            ? gitStatus
                  .split("\n")
                  .map((l) => l.slice(3))
                  .filter(Boolean)
            : [],
        gitStatusSummary: gitStatus || "(clean)",
        gitDiffSummary: gitDiffStat || "(no diff)",
        commandsRun: derived.commandsRun ?? [],
        validationResults: derived.validationResults || "(unknown)",
        knownFailures: derived.knownFailures ?? [],
        importantDecisions: derived.importantDecisions ?? [],
        constraints: derived.constraints ?? [],
        openQuestions: derived.openQuestions ?? [],
        nextIntendedAction: derived.nextIntendedAction || "(unknown — do not assume completion)",
        confidence: derived.confidence ?? "low",
        source: "auto",
    }
}
```

Add to `lib/governor/types.ts`:

```typescript
export interface GovernorCaptureInput {
    sessionId: string
    rootDir: string
    derived: Partial<{
        objective: string
        currentStep: string
        activePlanOrSpecPath: string | null
        activeFiles: string[]
        commandsRun: string[]
        validationResults: string
        knownFailures: string[]
        importantDecisions: string[]
        constraints: string[]
        openQuestions: string[]
        nextIntendedAction: string
        confidence: "high" | "medium" | "low"
    }>
}
```

Note: `derived` fields come from heuristics over recent messages (active plan/spec path detected from file reads, active files from recent edits). For v1, the orchestrator (Task 10) populates what it can cheaply derive; unknown fields default to conservative "(unknown)" markers that explicitly warn against assuming completion — satisfying the spec's "preserve uncertainty, do not claim false completion" requirement.

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add lib/governor/contract.ts lib/governor/types.ts
git commit -m "feat(governor): add contract auto-capture from git + derived signals"
```

---

## Task 10: Governor orchestrator + token measurement

**Files:**

- Create: `lib/governor/index.ts`

- [ ] **Step 1: Write the orchestrator**

```typescript
// lib/governor/index.ts
import type { WithParts, SessionState } from "../state/types"
import type { PluginConfig } from "../config"
import { countAllMessageTokens, getCurrentTokenUsage, getCurrentParams } from "../token-utils"
import { resolveMaxLimit } from "./parse"
import { evaluateGovernor } from "./threshold"
import { captureContract, persistContract } from "./contract"
import { validateResume } from "./resume"

export * from "./types"
export { parseBudget, resolveMaxLimit } from "./parse"
export { evaluateGovernor } from "./threshold"
export { validateResume } from "./resume"
export { captureContract, persistContract, renderContractMarkdown } from "./contract"

export interface RunGovernorCtx {
    client: any
    config: PluginConfig
    state: SessionState
    logger: { info: (m: string) => void; error: (m: string, e?: unknown) => void }
    messages: WithParts[]
    rootDir: string
    notify: (message: string) => Promise<void> | void
}

/**
 * A safe point means no tool/edit/shell is currently running and no reclaim is pending.
 * Spec "Safe-Point Requirements": do not compact while a tool call/edit/shell is running
 * or while another reclaim is in progress.
 */
export function isSafePoint(state: SessionState): boolean {
    if (state.governor.pendingCompaction) return false
    for (const entry of state.toolParameters.values()) {
        if (entry.status === "running" || entry.status === "pending") return false
    }
    return true
}

/** Measure the rendered post-DCP context size in tokens. */
export function measureRenderedTokens(state: SessionState, messages: WithParts[]): number {
    const provider = getCurrentTokenUsage(state, messages)
    if (provider > 0) return provider
    let sum = state.systemPromptTokens ?? 0
    for (const m of messages) sum += countAllMessageTokens(m)
    return sum
}

export async function runGovernor(ctx: RunGovernorCtx): Promise<void> {
    const { client, config, state, logger, messages, rootDir, notify } = ctx
    const fb = config.fallback
    try {
        if (!fb.enabled || state.isSubAgent) return
        if (state.governor.pendingCompaction) return

        const maxLimit = resolveMaxLimit(config)
        if (maxLimit === null) {
            if (!state.governor.disabledReason) {
                state.governor.disabledReason =
                    "compress.maxContextLimit is not an absolute number; governor disabled"
                await notify(`DCP governor disabled: ${state.governor.disabledReason}`)
            }
            return
        }

        const measuredTokens = measureRenderedTokens(state, messages)
        const decision = evaluateGovernor({
            config: fb,
            maxLimit,
            measuredTokens,
            cooldownRemaining: state.governor.cooldownRemaining,
            safePoint: isSafePoint(state),
        })

        if (state.governor.cooldownRemaining > 0) state.governor.cooldownRemaining--

        if (decision.action === "skip") {
            if (fb.debug) logger.info(`[governor] skip: ${decision.reason}`)
            return
        }

        // Capture contract BEFORE compaction. If capture fails, do NOT compact.
        let contractPaths
        try {
            const contract = captureContract({
                sessionId: state.sessionId ?? "unknown",
                rootDir,
                derived: {}, // v1: conservative defaults; future work enriches this
            })
            contractPaths = persistContract(rootDir, contract)
            state.governor.lastContractPath = contractPaths.jsonPath
        } catch (e) {
            logger.error("[governor] contract capture failed; skipping compaction", e)
            return
        }

        const params = getCurrentParams(state, messages, logger as any)
        if (!params?.providerId || !params?.modelId || !state.sessionId) {
            logger.error("[governor] missing provider/model/session; skipping compaction")
            return
        }

        // Mark pending so we don't re-trigger; arm cooldown.
        state.governor.pendingCompaction = true
        state.governor.cooldownRemaining = fb.cooldownTurns

        const before = measuredTokens
        await client.session.summarize({
            path: { id: state.sessionId },
            body: { providerID: params.providerId, modelID: params.modelId },
        })

        state.governor.lastReclaim = {
            at: Date.now(),
            beforeTokens: before,
            afterTokens: -1,
            ok: true,
        }
        if (fb.notify) {
            await notify(
                `DCP fallback compacting context (was ~${Math.round(before / 1000)}k tokens)`,
            )
        }
    } catch (e) {
        // A failed governor pass must NEVER break the user's turn.
        logger.error("[governor] unexpected error (ignored)", e)
        state.governor.pendingCompaction = false
    }
}
```

Note: `session.summarize` is server-side async. `afterTokens` is reconciled on the next transform pass (Task 11): when `pendingCompaction` is true and `state.lastCompaction` advanced, measure the new rendered size, update `lastReclaim.afterTokens`, run `validateResume` against the new summary message, store `lastResumeValidationPassed`/`lastContinuityConfidence`, clear `pendingCompaction`, and notify "before -> after". This keeps the orchestrator non-blocking.

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS. (If `getCurrentParams` field names differ — `providerId` vs `providerID` — adjust to match `lib/token-utils.ts`. Verify against the actual signature before finalizing.)

- [ ] **Step 3: Commit**

```bash
git add lib/governor/index.ts
git commit -m "feat(governor): add orchestrator and token measurement"
```

---

## Task 11: Wire into message-transform handler + post-compaction reconciliation

**Files:**

- Modify: `lib/hooks.ts` (`createChatMessageTransformHandler`, near end ~line 151 after all pruning/injection)

- [ ] **Step 1: Call `runGovernor` after pruning/injection, before/around `saveContext`**

In `createChatMessageTransformHandler`, after the existing pruning + injection pipeline completes and `output.messages` is final, add a call (only when `state.sessionId` is set):

```typescript
// near end of createChatMessageTransformHandler, after stripStaleMetadata, before/around saveContext
if (state.sessionId) {
    await runGovernor({
        client,
        config,
        state,
        logger,
        messages: output.messages,
        rootDir: directory, // ctx.directory captured in closure
        notify: async (message: string) => {
            try {
                await client.tui.showToast({ body: { message, variant: "info" } })
            } catch {
                /* toast failure is non-fatal */
            }
        },
    })
}
```

Import `runGovernor` at the top of `lib/hooks.ts`: `import { runGovernor, measureRenderedTokens } from "./governor/index"`. Ensure `directory`/`client` are available in this handler's closure (they come from the plugin `ctx`; thread them through `createChatMessageTransformHandler`'s factory arguments if not already present — check the existing factory signature and add `directory` if missing).

- [ ] **Step 2: Add post-compaction reconciliation at the START of the handler**

At the start of the handler (after `checkSession`, where `state.lastCompaction` is known), reconcile a pending compaction:

```typescript
if (state.governor.pendingCompaction && state.sessionId) {
    const after = measureRenderedTokens(state, output.messages)
    if (state.governor.lastReclaim) state.governor.lastReclaim.afterTokens = after
    // Find the latest summary/assistant text to validate against
    const summaryText = output.messages
        .map((m) => extractPlainText(m)) // use existing text extraction util from lib/messages
        .join("\n")
    // contract was persisted to lastContractPath; read+validate (best-effort)
    try {
        const contract = JSON.parse(readFileSync(state.governor.lastContractPath!, "utf8"))
        const result = validateResume(contract, summaryText)
        state.governor.lastResumeValidationPassed = result.passed
        state.governor.lastContinuityConfidence = result.confidence
        if (!result.passed && config.fallback.notify) {
            await client.tui.showToast({
                body: {
                    message:
                        "DCP fallback: workflow continuity confidence is low. Run /dcp fallback resume to inspect.",
                    variant: "warning",
                },
            })
        }
    } catch (e) {
        logger.error("[governor] resume validation failed", e)
    }
    const before = state.governor.lastReclaim?.beforeTokens ?? 0
    if (config.fallback.notify) {
        await client.tui.showToast({
            body: {
                message: `DCP fallback compacted context: ${Math.round(before / 1000)}k -> ${Math.round(after / 1000)}k`,
                variant: "info",
            },
        })
    }
    state.governor.pendingCompaction = false
}
```

Use the project's existing plain-text extraction helper from `lib/messages` (find the function that turns a `WithParts` into text; reuse it rather than re-implementing). Import `readFileSync` from `node:fs` and `validateResume`/`measureRenderedTokens` from `./governor/index.ts`.

- [ ] **Step 3: Typecheck and run full suite**

Run: `npm run typecheck && npm test`
Expected: PASS. All governor unit tests + upstream tests pass.

- [ ] **Step 4: Commit**

```bash
git add lib/hooks.ts
git commit -m "feat(governor): wire governor into message-transform with reconciliation"
```

---

## Task 12: Contract injection via `experimental.session.compacting`

**Files:**

- Modify: `index.ts` (add the hook to the returned hooks object)

- [ ] **Step 1: Add the hook**

In `index.ts`, in the returned hooks object, add:

```typescript
experimental: {
    // ...existing experimental hooks (chat.system.transform, chat.messages.transform, text.complete)...
    session: {
        compacting: async (
            input: { sessionID: string },
            output: { context: string[]; prompt?: string },
        ) => {
            try {
                if (!config.fallback.enabled) return
                const contractPath = state.governor.lastContractPath
                if (!contractPath) return
                const contract = JSON.parse(readFileSync(contractPath, "utf8"))
                const md = renderContractMarkdown(contract)
                const instructions = [
                    "You are compacting an in-progress engineering session.",
                    "PRESERVE: objective, current step, active and recently-modified files, important decisions, constraints, validation/test results, known failures, and the next intended action.",
                    "DO NOT: invent completed work, hide uncertainty, drop constraints, omit failing tests, or summarize away the next action.",
                    "Prioritize correctness and continuity over token reduction.",
                    "",
                    "Workflow Continuation Contract:",
                    md,
                ].join("\n")
                if (config.fallback.customCompactionPrompt) {
                    output.prompt = config.fallback.customCompactionPrompt + "\n\n" + instructions
                } else {
                    output.context.push(instructions)
                }
            } catch (e) {
                logger.error("[governor] compacting hook failed (using default prompt)", e)
            }
        },
    },
},
```

Import at top of `index.ts`: `import { readFileSync } from "node:fs"` and `import { renderContractMarkdown } from "./lib/governor/index"`. Merge this `experimental.session` block into the EXISTING `experimental` object rather than overwriting it (the handler already returns `experimental.chat.*` and `experimental.text.complete`).

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS. Confirm the `experimental.session.compacting` signature matches `@opencode-ai/plugin` types (`input: {sessionID}`, `output: {context: string[]; prompt?: string}`).

- [ ] **Step 3: Commit**

```bash
git add index.ts
git commit -m "feat(governor): inject workflow contract into compaction prompt"
```

---

## Task 13: `/dcp fallback stats` and `/dcp fallback resume` commands

**Files:**

- Create: `lib/commands/fallback.ts`
- Modify: `lib/commands/index.ts` (export new handlers)
- Modify: `lib/hooks.ts` (`createCommandExecuteHandler`, add `fallback` branch)

- [ ] **Step 1: Write the command handlers**

```typescript
// lib/commands/fallback.ts
import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { resolveMaxLimit, parseBudget } from "../governor/index"

interface CommandCtx {
    client: any
    state: any
    config: any
    logger: any
    sessionId: string | null
    messages: any[]
}

const SENTINEL_STATS = "__DCP_FALLBACK_STATS_HANDLED__"
const SENTINEL_RESUME = "__DCP_FALLBACK_RESUME_HANDLED__"

export async function handleFallbackStatsCommand(ctx: CommandCtx): Promise<never> {
    const { state, config, client } = ctx
    const fb = config.fallback
    const maxLimit = resolveMaxLimit(config)
    const g = state.governor
    const lines = [
        "DCP Fallback (Context Governor) Stats",
        `  enabled: ${fb.enabled}`,
        `  strategy: ${fb.strategy}`,
        `  resolved max limit: ${maxLimit ?? "UNRESOLVABLE (disabled)"}`,
        maxLimit
            ? `  hardThreshold: ${parseBudget(fb.hardThreshold, maxLimit)} (${fb.hardThreshold})`
            : "",
        maxLimit
            ? `  targetAfterCompact: ${parseBudget(fb.targetAfterCompact, maxLimit)} (${fb.targetAfterCompact})`
            : "",
        maxLimit
            ? `  minimumPreserveBudget: ${parseBudget(fb.minimumPreserveBudget, maxLimit)} (${fb.minimumPreserveBudget})`
            : "",
        `  cooldownRemaining: ${g.cooldownRemaining}`,
        `  pendingCompaction: ${g.pendingCompaction}`,
        `  disabledReason: ${g.disabledReason ?? "(none)"}`,
        `  lastReclaim: ${g.lastReclaim ? `${Math.round(g.lastReclaim.beforeTokens / 1000)}k -> ${g.lastReclaim.afterTokens < 0 ? "pending" : Math.round(g.lastReclaim.afterTokens / 1000) + "k"} (ok=${g.lastReclaim.ok})` : "(none)"}`,
        `  lastContinuityConfidence: ${g.lastContinuityConfidence ?? "(n/a)"}`,
        `  lastResumeValidationPassed: ${g.lastResumeValidationPassed ?? "(n/a)"}`,
        `  lastContractPath: ${g.lastContractPath ?? "(none)"}`,
    ].filter(Boolean)
    await client.tui.showToast({ body: { message: lines.join("\n"), variant: "info" } })
    throw new Error(SENTINEL_STATS)
}

export async function handleFallbackResumeCommand(ctx: CommandCtx): Promise<never> {
    const { state, client } = ctx
    const g = state.governor
    let message: string
    if (g.lastContractPath && existsSync(g.lastContractPath)) {
        const mdPath = join(g.lastContractPath, "..", "workflow-state.md")
        message = existsSync(mdPath)
            ? readFileSync(mdPath, "utf8")
            : readFileSync(g.lastContractPath, "utf8")
    } else {
        message =
            "No saved workflow contract found. The governor has not compacted this session yet."
    }
    await client.tui.showToast({ body: { message, variant: "info" } })
    throw new Error(SENTINEL_RESUME)
}
```

- [ ] **Step 2: Export from barrel**

In `lib/commands/index.ts`, add: `export { handleFallbackStatsCommand, handleFallbackResumeCommand } from "./fallback"`.

- [ ] **Step 3: Add `fallback` branch in `createCommandExecuteHandler`**

In `lib/hooks.ts`, in the subcommand switch (where `context`/`stats`/`sweep`/etc. are dispatched), add a branch: when the first sub-arg is `fallback`, read the second sub-arg:

```typescript
case "fallback": {
    const sub = subArgs[1] // subArgs[0] === "fallback"
    if (sub === "resume") {
        await handleFallbackResumeCommand(commandCtx)
    } else {
        await handleFallbackStatsCommand(commandCtx) // default to stats
    }
    break
}
```

Import the handlers from `./commands/index.ts`. Match the existing sentinel-throw dispatch pattern (the handlers already throw their sentinels; ensure the outer catch treats `__DCP_FALLBACK_*` sentinels the same as existing `__DCP_*_HANDLED__` sentinels — check how existing sentinels are swallowed and add these prefixes if there's an allowlist).

- [ ] **Step 4: Update help text**

In `lib/commands/help.ts`, add lines documenting `/dcp fallback stats` and `/dcp fallback resume`.

- [ ] **Step 5: Typecheck and run full suite**

Run: `npm run typecheck && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/commands/fallback.ts lib/commands/index.ts lib/commands/help.ts lib/hooks.ts
git commit -m "feat(governor): add /dcp fallback stats and resume commands"
```

---

## Task 14: Build, format, and full verification

**Files:** none (verification only)

- [ ] **Step 1: Format**

Run: `npm run format`

- [ ] **Step 2: Typecheck, test, build**

Run: `npm run typecheck && npm test && npm run build`
Expected: typecheck clean; ALL tests pass (governor + upstream); `dist/` produced with `index.js` and `index.d.ts`.

- [ ] **Step 3: Verify the bundle exports the plugin**

Run: `node -e "import('./dist/index.js').then(m => console.log(typeof m.default || typeof m.server))"`
Expected: `function` (the plugin entry is exported).

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore: format, build, and verify governor bundle"
```

---

## Task 15: Local install verification (manual, for Nick)

**Files:** none (manual test)

- [ ] **Step 1: Link the plugin locally and load in opencode**

Per spec's "Test Plan for Nick": install this forked plugin in place of `@tarquinen/opencode-dcp` (they MUST NOT run together). Point opencode's plugin config at this package (e.g., `npm pack` + install the tarball, or a local path install), and REMOVE the original DCP plugin.

- [ ] **Step 2: Set a low threshold to force a trigger**

In project `.opencode/dcp.jsonc`, set `compress.maxContextLimit` to an absolute number (e.g., `100000`) and `fallback.hardThreshold` low (e.g., `"30%"`) and `fallback.minContextToAct` low (e.g., `"20%"`). Run a real session until context grows, observe the governor trigger.

- [ ] **Step 3: Verify behavior**

Confirm: toast appears ("DCP fallback compacting…" then "…compacted context: Xk -> Yk"); `.opencode/dcp-governor/workflow-state.json` + `.md` exist; `/dcp fallback stats` shows the reclaim; `/dcp fallback resume` prints the contract; the post-compaction summary preserves objective/next-action/known-failures (resume validation passes, or warns if not); cooldown prevents immediate re-trigger.

- [ ] **Step 4: Verify original DCP behavior intact**

Confirm normal DCP pruning, `/dcp sweep`, `/dcp compress`, `/dcp stats`, `/dcp context` still work unchanged.

- [ ] **Step 5: Document results**

Record outcomes (before/after token sizes, any continuity issues) in the spec's "Test Plan for Nick" section or a short `docs/test-notes.md`.

---

## Self-Review Checklist (run before declaring plan complete)

- Spec coverage: config namespace (T5), measurement post-DCP (T10/T11), hardThreshold/target/minPreserve/minContextToAct (T3/T4), cooldown (T4/T10), contract capture+persist outside context (T7/T9), contract injection into compaction (T12), native compaction trigger (T10), resume validation + low-confidence warning (T8/T11), failure policy / never break turn (T10 try-catch, capture-fail-skip), safe points (T4 `safePoint` param + test; T10 `isSafePoint()` checks `pendingCompaction` and running/pending `state.toolParameters`), stats + resume commands (T13), packaging/build (T14), Nick test plan (T15).
- Placeholder scan: all code steps contain real code; "(unknown)" markers are intentional per spec's uncertainty requirement, not placeholders.
- Type consistency: `FallbackConfig`, `GovernorRuntimeState`, `WorkflowContract`, `GovernorDecision`, `GovernorCaptureInput` defined in T2/T9, consumed consistently in T3/T4/T7/T10/T13.
- Open verification risks to confirm during implementation: exact `getCurrentParams` return field names (`providerId` vs `providerID`); existing `createChatMessageTransformHandler` factory signature (whether `client`/`directory` already threaded); the plain-text extraction helper name in `lib/messages`; sentinel-swallowing allowlist in command handler.
