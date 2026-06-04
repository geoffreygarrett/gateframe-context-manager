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
