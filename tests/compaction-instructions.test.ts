import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildCompactionInstructions } from "../lib/governor/compaction-context"
import type { WorkflowContract } from "../lib/governor/types"

function makeContract(overrides: Partial<WorkflowContract> = {}): WorkflowContract {
    return {
        capturedAt: Date.now(),
        sessionId: "ses_test",
        objective: "Ship the auto-resume feature",
        currentStep: "Wiring the compaction hook",
        activePlanOrSpecPath: null,
        activeFiles: [],
        recentlyModifiedFiles: [],
        gitStatusSummary: "(clean)",
        gitDiffSummary: "(no diff)",
        commandsRun: [],
        validationResults: "(unknown)",
        knownFailures: [],
        importantDecisions: [],
        constraints: [],
        openQuestions: [],
        nextIntendedAction: "Run the full test suite",
        confidence: "low",
        source: "auto",
        ...overrides,
    }
}

test("returns null when fallback disabled", () => {
    const result = buildCompactionInstructions({
        fallbackEnabled: false,
        lastContractPath: null,
        sessionId: "ses_x",
        rootDir: tmpdir(),
    })
    assert.equal(result, null)
})

test("uses existing contract from lastContractPath when set (governor path)", () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-compact-"))
    const contractPath = join(dir, "workflow-state.json")
    writeFileSync(contractPath, JSON.stringify(makeContract({ objective: "FROM_DISK_OBJECTIVE" })))

    const result = buildCompactionInstructions({
        fallbackEnabled: true,
        lastContractPath: contractPath,
        sessionId: "ses_x",
        rootDir: dir,
    })

    assert.ok(result)
    assert.match(result!, /Workflow Continuation Contract/)
    assert.match(result!, /FROM_DISK_OBJECTIVE/)
})

test("captures a fresh contract on-demand when no lastContractPath (native path)", () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-compact-"))

    const result = buildCompactionInstructions({
        fallbackEnabled: true,
        lastContractPath: null,
        sessionId: "ses_native",
        rootDir: dir,
    })

    assert.ok(result, "should return instructions even without a prior contract")
    assert.match(result!, /Workflow Continuation Contract/)
    assert.match(result!, /ses_native/)
    // Persisted to disk so reconciliation can read it later
    const persisted = join(dir, ".opencode", "dcp-governor", "workflow-state.json")
    assert.ok(existsSync(persisted), "fresh contract should be persisted")
})

test("falls back gracefully if reading lastContractPath fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-compact-"))
    // Point at a path that does not exist
    const result = buildCompactionInstructions({
        fallbackEnabled: true,
        lastContractPath: join(dir, "nonexistent.json"),
        sessionId: "ses_recover",
        rootDir: dir,
    })

    // Should recover by capturing a fresh contract rather than returning null
    assert.ok(result, "should recover by capturing fresh contract")
    assert.match(result!, /Workflow Continuation Contract/)
    assert.match(result!, /ses_recover/)
})
