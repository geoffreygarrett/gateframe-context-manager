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
        "Objective: Build the parser. Currently implementing tokenizer. Next: fix edge case X. Note: edge case X fails. Constraint: no new deps. File lib/tokenizer.ts."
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
