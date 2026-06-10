// tests/governor-derive.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { deriveContractFields } from "../lib/governor/derive"
import { validateResume } from "../lib/governor/resume"
import type { WorkflowContract } from "../lib/governor/types"

function userMsg(text: string) {
    return {
        info: { id: "u", role: "user", sessionID: "s1", time: { created: 1 } },
        parts: [{ type: "text", text }],
    } as any
}

function assistantMsg(text: string, tools: string[] = []) {
    return {
        info: { id: "a", role: "assistant", sessionID: "s1", time: { created: 2 } },
        parts: [
            ...(text ? [{ type: "text", text }] : []),
            ...tools.map((t, i) => ({
                type: "tool",
                tool: t,
                callID: `c${i}`,
                state: { status: "completed", input: {}, output: "" },
            })),
        ],
    } as any
}

function todoMsg(todos: { content: string; status: string }[]) {
    return {
        info: { id: "t", role: "assistant", sessionID: "s1", time: { created: 3 } },
        parts: [
            {
                type: "tool",
                tool: "todowrite",
                callID: "todo1",
                state: { status: "completed", input: { todos }, output: "" },
            },
        ],
    } as any
}

test("derives objective from last substantive user message", () => {
    const fields = deriveContractFields([
        userMsg("implement the parser and make tests pass"),
        assistantMsg("Working on it"),
    ])
    assert.equal(fields.objective, "implement the parser and make tests pass")
})

test("skips short and slash-command user messages for objective", () => {
    const fields = deriveContractFields([
        userMsg("implement the parser and make tests pass"),
        assistantMsg("ok"),
        userMsg("/dcp stats"),
        userMsg("cont"),
    ])
    assert.equal(fields.objective, "implement the parser and make tests pass")
})

test("truncates objective to 200 chars", () => {
    const long = "x".repeat(500)
    const fields = deriveContractFields([userMsg(long)])
    assert.ok((fields.objective ?? "").length <= 203) // 200 + ellipsis
})

test("derives currentStep from last assistant text and tools", () => {
    const fields = deriveContractFields([
        userMsg("implement the parser please"),
        assistantMsg("Editing tokenizer to handle unicode", ["edit", "bash"]),
    ])
    assert.ok(fields.currentStep?.includes("Editing tokenizer to handle unicode"))
    assert.ok(fields.currentStep?.includes("edit"))
    assert.ok(fields.currentStep?.includes("bash"))
})

test("derives nextIntendedAction from pending/in_progress todos", () => {
    const fields = deriveContractFields([
        userMsg("implement the parser please"),
        todoMsg([
            { content: "write tests", status: "completed" },
            { content: "fix unicode edge case", status: "in_progress" },
            { content: "update docs", status: "pending" },
        ]),
    ])
    assert.equal(fields.nextIntendedAction, "fix unicode edge case")
})

test("falls back to trailing assistant sentence for nextIntendedAction", () => {
    const fields = deriveContractFields([
        userMsg("implement the parser please"),
        assistantMsg("Tests added. Next I will wire the tokenizer into the CLI"),
    ])
    assert.ok(
        fields.nextIntendedAction?.includes("wire the tokenizer into the CLI"),
        `got: ${fields.nextIntendedAction}`,
    )
})

test("returns empty object for empty history", () => {
    assert.deepEqual(deriveContractFields([]), {})
})

function contractWithUnknowns(): WorkflowContract {
    return {
        capturedAt: 0,
        sessionId: "s1",
        objective: "(unknown — verify before relying on summary)",
        currentStep: "(unknown)",
        activePlanOrSpecPath: null,
        activeFiles: ["lib/real-file.ts"],
        recentlyModifiedFiles: [],
        gitStatusSummary: "",
        gitDiffSummary: "",
        commandsRun: [],
        validationResults: "(unknown)",
        knownFailures: [],
        importantDecisions: [],
        constraints: [],
        openQuestions: [],
        nextIntendedAction: "(unknown — do not assume completion)",
        confidence: "low",
        source: "auto",
    }
}

test("validateResume skips fields containing (unknown instead of failing them", () => {
    const summary = "The session touched lib/real-file.ts while working."
    const result = validateResume(contractWithUnknowns(), summary)
    assert.equal(result.passed, true, `missing: ${result.missing.join(", ")}`)
    assert.equal(result.confidence, "high")
})

test("validateResume still fails on real missing fields", () => {
    const contract = contractWithUnknowns()
    contract.objective = "build the widget factory"
    contract.nextIntendedAction = "ship the widget API"
    const result = validateResume(contract, "a summary about something else entirely")
    assert.equal(result.passed, false)
})
