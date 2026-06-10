# Resume Reliability + Context Tech Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix post-compaction stranded sessions (idle-event resume dispatch + watchdog), add lossless archive + recall, supersede pruning, contract derivation, and config/schema/logging hygiene.

**Architecture:** The resume dispatch moves from firing immediately on `session.compacted` (races with busy session) to an arm-on-compacted / dispatch-on-`session.idle` state machine with watchdog + retry. Pruned content is archived to SQLite (bun:sqlite at runtime, node:sqlite in tests) before destruction and recoverable via a new `recall` tool. A new `supersede` strategy prunes stale file reads/idempotent command outputs automatically.

**Tech Stack:** TypeScript ESM, @opencode-ai/plugin, node:test + tsx, tsup build, bun:sqlite / node:sqlite (FTS5).

**Spec:** `docs/superpowers/specs/2026-06-10-resume-reliability-and-context-tech-design.md`

---

### Task 1: Resume arm/dispatch state machine (core pause fix)

**Files:**

- Modify: `lib/governor/types.ts` (GovernorRuntimeState: add armed-state fields)
- Modify: `lib/governor/resume-dispatch.ts` (add arm/disarm/retry/watchdog)
- Modify: `lib/hooks.ts` (event handler: arm on session.compacted, dispatch on session.idle)
- Modify: `lib/governor/index.ts` (PATH A arming)
- Test: `tests/governor-event-resume.test.ts` (rewrite dispatch-timing tests)

**State model (replaces raw pendingResumeDispatch semantics, field stays for compat):**

```typescript
// added to GovernorRuntimeState in lib/governor/types.ts
resumeArmed: boolean // armed by compaction, waiting for idle
armedSessionID: string | null // session the arm belongs to
resumeRetriesLeft: number // retries remaining for the current cycle
watchdogTimer: ReturnType<typeof setTimeout> | null
```

- [ ] **Step 1: Write failing tests** — replace the "dispatches resume on session.compacted" test family in `tests/governor-event-resume.test.ts`:
    - `session.compacted` alone does NOT call client.session.prompt; it sets `state.governor.resumeArmed === true` and `armedSessionID`.
    - `session.compacted` followed by `session.idle` (same sessionID) calls prompt exactly once with the contract text; `resumeArmed` false afterwards.
    - `session.idle` without prior compacted event → no prompt.
    - `session.idle` for a DIFFERENT sessionID → no prompt, stays armed.
    - duplicate `session.idle` after dispatch → still one prompt total.
    - prompt rejection → resumeArmed restored, retry scheduled; after a later `session.idle` the prompt is attempted again (use fake timers or `retryDelayMs: 0` injection).
    - `autoResume: false` → compacted does not arm.
    - subagent/other-session compacted (event sessionID !== state.sessionId) → does not arm.
- [ ] **Step 2: Run tests, verify the new ones fail** — `npm test` (existing "dispatches on compacted" tests will also fail → update them as part of Step 1).
- [ ] **Step 3: Implement** — in `resume-dispatch.ts` add `armResume(state, sessionID, contract)` (stores contract on state or path), `tryDispatchResume(input)` (the current dispatchResume body + rollback on .catch: `resumeArmed = true` restore, decrement `resumeRetriesLeft`, schedule retry via setTimeout when > 0), and `startResumeWatchdog(input, ms = 20000)` storing the timer handle. In `hooks.ts` event handler: on `session.compacted` (and only when `event.properties.sessionID === state.sessionId`) load/capture contract, arm, start watchdog; on `session.idle` with matching sessionID and `resumeArmed`, call `tryDispatchResume`, clear watchdog. In `governor/index.ts` PATH A, arming replaces the bare `pendingResumeDispatch = false` reset.
- [ ] **Step 4: Run full suite green** — `npm test`.
- [ ] **Step 5: Commit** — `fix(governor): dispatch resume on session.idle with watchdog and retry`

### Task 2: Contract derivation heuristics + validateResume skip-unknown

**Files:**

- Create: `lib/governor/derive.ts` (+ `tests/governor-derive.test.ts`)
- Modify: `lib/governor/resume.ts` (skip `(unknown` fields)
- Modify: `lib/governor/index.ts`, `lib/hooks.ts`, `lib/governor/compaction-context.ts` (pass derived from messages)

- [ ] **Step 1: Failing tests** — `deriveContractFields(messages)` returns `{objective, currentStep, nextIntendedAction}`: objective = last user text part >10 chars not starting with "/" (truncate 200); currentStep = last assistant text (truncate 200) + names of tool parts in the last assistant message; nextIntendedAction = last `todowrite` pending/in_progress item content if present, else trailing assistant sentence. Empty history → `{}`. Also: `validateResume` with contract fields containing "(unknown" must not count them as missing.
- [ ] **Step 2: Verify fail** — `npm test`.
- [ ] **Step 3: Implement** — pure function over `WithParts[]`; wire into PATH A capture (`runGovernor` has messages), and into hooks' `session.compacted` fresh-capture path only when message history is available (else keep `{}`). `compaction-context.ts` captureContract call gains optional derived param.
- [ ] **Step 4: Suite green.**
- [ ] **Step 5: Commit** — `feat(governor): heuristic contract derivation; skip unknown fields in continuity validation`

### Task 3: Archive storage (dual sqlite backend) + archiveBeforeDiscard

**Files:**

- Create: `lib/archive/db.ts`, `lib/archive/index.ts` (+ `tests/archive.test.ts`)
- Modify: `lib/config.ts` (archive config keys), `lib/state/types.ts` (archive handle on state)

**Backend adapter:** `openArchiveDb(rootDir)` tries `await import("bun:sqlite")` → `new Database(path)`; on failure `await import("node:sqlite")` → `new DatabaseSync(path)`. Path: `.opencode/dcp-governor/archive.db`. Schema:

```sql
CREATE TABLE IF NOT EXISTS archive (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL, call_id TEXT, message_id TEXT,
  tool TEXT, label TEXT NOT NULL, content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS archive_fts USING fts5(label, content, content=archive, content_rowid=id);
-- triggers keep fts in sync on INSERT/DELETE
```

API: `archiveContent({sessionId, callId, messageId, tool, label, content}) → number (id)`; `getArchived(id)`; `searchArchive(query, limit=5)`; `vacuumArchive(retentionDays)`; `buildStub(id, tool, label)` → `[archived #42: bash output — "label" — recall("42") to retrieve]`.

- [ ] **Step 1: Failing tests** — insert/get roundtrip; FTS search finds by keyword in content; vacuum removes old rows (insert with backdated created_at); stub format; `archive.enabled:false` → archiveContent returns null and getArchived throws a clear error. Use temp dirs (`fs.mkdtempSync`).
- [ ] **Step 2: Verify fail.**
- [ ] **Step 3: Implement** db.ts (adapter, prepared statements; both backends expose `prepare().run/get/all` compatibly — wrap differences) and index.ts (API + config gating). Add config: `archive.enabled` (default true), `archive.retentionDays` (default 7) to VALID_CONFIG_KEYS, DEFAULT_CONFIG, validation, merge.
- [ ] **Step 4: Suite green** (node:sqlite path exercised under node; bun path is runtime-only).
- [ ] **Step 5: Commit** — `feat(archive): sqlite archive store with FTS search and retention vacuum`

### Task 4: Wire archive into prune/compress (stubs) + system prompt note

**Files:**

- Modify: `lib/messages/prune.ts` (pruneToolOutputs: archive then stub), `lib/compress/range.ts` + `lib/compress/message.ts` (summary footer with archive ids), `lib/prompts/system.ts` (recall paragraph)
- Test: `tests/prune-archive.test.ts`

- [ ] **Step 1: Failing tests** — when archive enabled and a tool output is pruned, `part.state.output` becomes the stub (contains `recall("N")`) instead of `PRUNED_TOOL_OUTPUT_REPLACEMENT`, and `getArchived(N).content` equals the original output; archive disabled → old constant used; archive failure (mock throw) → falls back to old constant, no crash.
- [ ] **Step 2: Verify fail.**
- [ ] **Step 3: Implement** — `prune.ts` takes archive handle from state (lazy-opened on first use, stored as `state.archive`); label = first 60 chars of output first line. Compress tools append `\n\n[Archived originals: #id1, #id2 — recall(id) to retrieve]` when ids exist for the compressed span. System prompt gains 2 sentences about recall + compression safety.
- [ ] **Step 4: Suite green.**
- [ ] **Step 5: Commit** — `feat(archive): leave recall stubs when pruning/compressing`

### Task 5: recall tool

**Files:**

- Create: `lib/recall/index.ts` (+ `tests/recall-tool.test.ts`)
- Modify: `index.ts` (register tool when archive enabled), `lib/config.ts` config plumbing if needed

- [ ] **Step 1: Failing tests** — `createRecallTool(ctx)` execute with `{id: "42"}` returns archived content; `{query: "npm test"}` returns formatted FTS matches (id, label, age); missing id → helpful error string; archive disabled → tool not registered (test via index-level factory guard function `shouldRegisterRecall(config)`).
- [ ] **Step 2: Verify fail.**
- [ ] **Step 3: Implement** following `createCompressRangeTool` pattern (`tool()` from @opencode-ai/plugin, args: optional `id` string, optional `query` string, one required). Register in `index.ts` tool map + add "recall" to primary_tools alongside compress.
- [ ] **Step 4: Suite green.**
- [ ] **Step 5: Commit** — `feat(recall): tool to retrieve archived content by id or search`

### Task 6: Supersede strategy

**Files:**

- Create: `lib/strategies/supersede.ts` (+ `tests/supersede.test.ts`)
- Modify: `lib/strategies/index.ts` (export + call site where dedup/purge run), `lib/config.ts` (strategies.supersede keys)

Rules (operates on state.toolParameters like dedup): a `read` tool call is superseded when a LATER call (higher turn) is `read`/`edit`/`write` targeting the same `filePath` parameter. A `bash` call is superseded by a later `bash` whose `command` is identical AND whose command starts with one of `strategies.supersede.idempotentPrefixes` (defaults: `["git status", "git diff", "git log", "ls", "npm test", "npm run test"]`). Respect protectedTools, protected file patterns, and skip anything within `turnProtection` window (reuse existing guard used by dedup). Archive-first happens automatically because pruning routes through Task 4's prune path.

- [ ] **Step 1: Failing tests** — older read pruned when same file re-read; read pruned when file later edited; different file untouched; non-idempotent bash (`rm -rf x`) never pruned even if identical; idempotent identical bash → older pruned; protected pattern skipped; disabled flag → no-op.
- [ ] **Step 2: Verify fail.**
- [ ] **Step 3: Implement** mirroring `deduplicate()` skeleton; config: `strategies.supersede.enabled` (default true), `strategies.supersede.idempotentPrefixes` (string[], defaults above) in VALID_CONFIG_KEYS/DEFAULT_CONFIG/validation/merge.
- [ ] **Step 4: Suite green.**
- [ ] **Step 5: Commit** — `feat(strategies): supersede-aware pruning of stale reads and idempotent command outputs`

### Task 7: Config/schema/logging/observability/dead-config

**Files:**

- Modify: `lib/config.ts`, `dcp.schema.json`, `README.md`, `lib/logger.ts` or governor logger wiring in `index.ts`, `lib/commands/fallback.ts` + `lib/commands/index.ts` + `lib/hooks.ts` (governor log command), `lib/governor/types.ts` (event ring buffer), `lib/governor/index.ts` (maxCompactionAttempts cap)
- Test: `tests/config-auto-resume.test.ts` (extend), `tests/governor-log.test.ts`

- [ ] **Step 1: Failing tests** — `fallback.autoResume` accepted without unknown-key warning; `archive.*`/`strategies.supersede.*` keys accepted; `preserveTags` now REJECTED as unknown (removed); governor event ring buffer records arm/dispatch/retry/watchdog entries (cap 50); `maxCompactionAttempts:1` → second governor PATH A act in same session skips with reason; `/dcp governor log` handler prints buffer entries.
- [ ] **Step 2: Verify fail.**
- [ ] **Step 3: Implement** —
    - VALID_CONFIG_KEYS: add `fallback.autoResume`, `archive`, `archive.enabled`, `archive.retentionDays`, `strategies.supersede`, `.enabled`, `.idempotentPrefixes`; remove `fallback.preserveTags` (and its validation + DEFAULT_CONFIG entry + copy at merge).
    - `dcp.schema.json`: add full `fallback` (incl. autoResume, minus preserveTags), `archive`, `strategies.supersede` sections.
    - Logger: `new Logger(config.debug || config.fallback.debug)` in `index.ts` (governor logging works with user's current `fallback.debug: true`).
    - Ring buffer: `governorLog: {at: number; event: string; detail?: string}[]` on GovernorRuntimeState; push from arm/dispatch/retry/watchdog/act/skip sites; `/dcp governor log` subcommand in hooks command handler + `handleGovernorLogCommand` in commands.
    - `maxCompactionAttempts`: counter `compactionAttempts` on GovernorRuntimeState; PATH A skips when `>= maxCompactionAttempts` with toast.
    - README: document fallback (incl. autoResume), archive, supersede, recall, `/dcp governor log`.
- [ ] **Step 4: Suite green.**
- [ ] **Step 5: Commit** — `feat(config): schema+keys for fallback/archive/supersede, governor log, maxCompactionAttempts; remove preserveTags`

### Task 8: Repo hygiene

- [ ] **Step 1:** Add to `.gitignore`: `.opencode/dcp-governor/`; `git rm --cached .opencode/dcp-governor/workflow-state.json .opencode/dcp-governor/workflow-state.md`.
- [ ] **Step 2:** Commit — `chore: stop tracking runtime governor artifacts`

### Task 9: Verify, build, deploy

- [ ] **Step 1:** `npm test` — all suites pass.
- [ ] **Step 2:** `npm run typecheck` — clean.
- [ ] **Step 3:** `npm run build` — dist updated; verify `session.idle` branch present in `dist/index.js` (`grep -c "session.idle" dist/index.js` ≥ 1).
- [ ] **Step 4:** `bash scripts/deploy-local.sh` — deploys to `~/.config/opencode/plugins/dcp-governor.js`; verify with `grep -c "session.idle" ~/.config/opencode/plugins/dcp-governor.js`.
- [ ] **Step 5:** Final commit + report. User restarts opencode to load the new plugin.
