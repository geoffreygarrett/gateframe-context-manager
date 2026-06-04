// tests/governor-contract.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { execSync } from "node:child_process"
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
    captureContract,
    persistContract,
    renderContractMarkdown,
} from "../lib/governor/contract"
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

test("captureContract uses conservative uncertainty markers when nothing is derived", () => {
    const dir = mkdtempSync(join(tmpdir(), "gov-cap-"))
    const c = captureContract({ sessionId: "ses_x", rootDir: dir, derived: {} })
    // Spec: preserve uncertainty, never claim false completion.
    assert.match(c.objective, /unknown/i)
    assert.match(c.currentStep, /unknown/i)
    assert.match(c.nextIntendedAction, /unknown — do not assume completion/i)
    assert.equal(c.confidence, "low")
    assert.equal(c.source, "auto")
    assert.equal(c.sessionId, "ses_x")
    // Non-git dir: git calls fail safely -> clean/no-diff sentinels.
    assert.equal(c.gitStatusSummary, "(clean)")
    assert.equal(c.gitDiffSummary, "(no diff)")
    assert.deepEqual(c.recentlyModifiedFiles, [])
})

test("captureContract derives recentlyModifiedFiles from git status --porcelain", () => {
    const dir = mkdtempSync(join(tmpdir(), "gov-git-"))
    execSync("git init -q", { cwd: dir })
    execSync("git config user.email t@t.t && git config user.name t", {
        cwd: dir,
    })
    writeFileSync(join(dir, "a.txt"), "hello\n")
    const c = captureContract({
        sessionId: "ses_g",
        rootDir: dir,
        derived: { objective: "do the thing" },
    })
    assert.equal(c.objective, "do the thing")
    assert.ok(c.recentlyModifiedFiles.includes("a.txt"))
    assert.notEqual(c.gitStatusSummary, "(clean)")
})
