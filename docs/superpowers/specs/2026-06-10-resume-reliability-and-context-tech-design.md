# Resume Reliability + Context Technology Upgrade — Design

Date: 2026-06-10
Status: Approved

## Problem

1. **Post-compaction pauses.** After compaction, the plugin dispatches its resume
   prompt on the `session.compacted` event. That event is published while the
   session is still busy (compaction call stack unwinding). The prompt is
   persisted as a user message but never processed — no assistant turn. The
   plugin also suppresses opencode's native auto-continue, so nothing resumes
   and the user must type "continue". DB evidence: 3 of 4 real compactions
   stranded. Aggravators: the one-shot guard `pendingResumeDispatch` is consumed
   before dispatch and never rolled back on failure (no retry possible), and
   governor logging is off unless top-level `debug` is set.

2. **Lossy compression.** `compress`/prune destroys original content. The model
   cannot recover exact errors, code, or outputs after compression.

3. **Missed free wins.** Stale tool outputs (superseded file reads, repeated
   `git status` / test runs) are kept until generic compression notices them.

4. **Hygiene gaps.** `fallback.autoResume` missing from VALID_CONFIG_KEYS;
   `dcp.schema.json` lacks the `fallback` section; contract `derived` is always
   `{}` so continuity validation always fails (constant low-confidence toasts);
   `maxCompactionAttempts`/`preserveTags` are dead config; runtime artifacts
   committed to the repo.

## Design

### 1. Core fix: idle-event resume dispatch + watchdog

- **Arm** on `session.compacted` (and on PATH A governor compaction): set
  `resumeArmed = true`, record `armedSessionID`, load/capture contract. Do not
  dispatch.
- **Dispatch** on the next `session.idle` event for the same sessionID
  (`event.properties.sessionID === state.sessionId === armedSessionID`).
  Send resume prompt via `client.session.prompt`, then disarm.
- **Guard rollback + retry:** if the prompt call rejects, roll back the armed
  state and retry (max 2 retries, short backoff ~2s).
- **Watchdog:** when arming, start a ~20s timer. If dispatch hasn't happened,
  attempt it anyway (prompts sent while busy persist; worst case 409 → retry).
  Watchdog cancels on successful dispatch.
- **Session-ID checks:** only arm/dispatch for the plugin's own session;
  ignore compactions of subagent/other sessions.
- **One resume per compaction cycle:** arming happens only on compaction
  events; dispatch disarms.

### 2. Lossless offload + recall (archive)

- **Storage:** per-project SQLite archive at
  `.opencode/dcp-governor/archive.db` (`node:sqlite`). Rows keyed by
  sessionID + messageID/partID with timestamp, tool name, auto label, full
  original content. FTS5 index for keyword search.
- **Stubs:** pruned/compressed content leaves a one-line stub, e.g.
  `[archived #42: bash output — "npm test, 14 failures" — recall("42")]`.
  Compress summaries get a footer listing covered archive IDs.
- **`recall` tool:** registered next to `compress`:
    - `recall({ id })` → exact archived content.
    - `recall({ query })` → FTS5 search, top matches with IDs/labels.
- **Single choke point:** `archiveBeforeDiscard()` helper used by dedup,
  purge-errors, supersede, and the compress tool, so every destructive
  operation is recoverable.
- **Retention:** rows older than `archive.retentionDays` (default 7) vacuumed
  at plugin load. Config: `archive.enabled` (default true),
  `archive.retentionDays`.
- **System prompt:** add a short paragraph: recall exists; compression is safe
  because content is recoverable.

### 3. Supersede-aware pruning

New automatic strategy `supersede` (default on):

- File read superseded by a later read/edit of the same path → prune older
  output (archive first).
- Idempotent commands (`git status`, `git diff`, `ls`, `glob`, identical test
  command lines) → only latest output survives.
- Respects protected patterns and the recent-turn window.
- Config: `strategies.supersede.enabled`, `strategies.supersede.idempotentPrefixes`
  (defaults provided).

### 4. Hygiene

- **Contract derivation (heuristic, no LLM):**
    - `objective` — last substantive user message (~200 chars).
    - `currentStep` — most recent assistant text + last-turn tool calls.
    - `nextIntendedAction` — last pending/in_progress todo if present, else
      trailing assistant sentence.
    - `validateResume`: skip fields still `(unknown)` instead of failing them.
- **Config/schema:** add `fallback.autoResume` to VALID_CONFIG_KEYS; add
  `fallback`, `archive`, `strategies.supersede` to `dcp.schema.json` and
  README.
- **Logging:** `fallback.debug: true` enables a governor-scoped logger (writes
  to the standard DCP log dir) even without top-level `debug`.
- **Observability:** `/dcp governor log` prints recent governor event trail
  (armed/dispatched/retried/watchdog-fired) from an in-memory ring buffer.
- **Dead config:** remove `preserveTags`; implement `maxCompactionAttempts` as
  a per-session cap on governor-triggered compactions.
  `targetAfterCompact`/`minimumPreserveBudget` stay informational and are
  documented as such.
- **Repo hygiene:** gitignore and remove committed
  `.opencode/dcp-governor/workflow-state.{json,md}`.

## Testing

- Unit tests for: arm/dispatch state machine (idle event, wrong session,
  duplicate idle, retry/rollback, watchdog), archive write/recall/FTS/retention,
  supersede detection (file re-read, edit supersedes read, idempotent command,
  protected pattern skip), contract derivation heuristics, validateResume
  skip-unknown behavior, config validation for new keys.
- Existing 22 suites must keep passing.

## Out of scope

- Prompt-cache-aware batched pruning (future spec).
- LLM-derived contract fields.
