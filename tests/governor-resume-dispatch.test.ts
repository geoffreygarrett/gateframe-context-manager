// tests/governor-resume-dispatch.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildResumePrompt, dispatchResume } from "../lib/governor/resume-dispatch"
import { createGovernorRuntimeState } from "../lib/governor/types"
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

const silentLogger = { info() {}, error() {}, warn() {}, debug() {} } as any

function makeClient() {
    const calls: any[] = []
    return {
        calls,
        session: {
            prompt(arg: any) {
                calls.push(arg)
                return Promise.resolve({})
            },
        },
    }
}

const params = { providerId: "anthropic", modelId: "claude-x" }

test("buildResumePrompt includes objective, next action, and continue instruction", () => {
    const text = buildResumePrompt(contract())
    assert.ok(text.includes("Build the parser"), "should include objective")
    assert.ok(text.includes("fix edge case X"), "should include next intended action")
    assert.ok(/compact/i.test(text), "should mention compaction context")
    assert.ok(/resume|continue/i.test(text), "should instruct to resume/continue")
    assert.ok(text.includes("# Workflow Continuation Contract"), "should embed contract markdown")
})

test("dispatchResume sends a real session.prompt turn (no noReply, no ignored)", () => {
    const client = makeClient()
    const state = { sessionId: "sess-1", governor: createGovernorRuntimeState() } as any
    const cfg = { fallback: { autoResume: true } } as any

    const dispatched = dispatchResume({
        client: client as any,
        state,
        logger: silentLogger,
        config: cfg,
        contract: contract(),
        params,
    })

    assert.equal(dispatched, true)
    assert.equal(client.calls.length, 1)
    const body = client.calls[0].body
    assert.equal(client.calls[0].path.id, "sess-1")
    assert.equal(body.noReply, undefined, "must not set noReply")
    assert.equal(body.model.providerID, "anthropic")
    assert.equal(body.model.modelID, "claude-x")
    assert.equal(body.parts[0].type, "text")
    assert.equal(body.parts[0].ignored, undefined, "must not mark part as ignored")
    assert.ok(body.parts[0].text.includes("fix edge case X"))
})

test("dispatchResume marks pendingResumeDispatch and records timestamp", () => {
    const client = makeClient()
    const state = { sessionId: "sess-1", governor: createGovernorRuntimeState() } as any
    const cfg = { fallback: { autoResume: true } } as any

    dispatchResume({
        client: client as any,
        state,
        logger: silentLogger,
        config: cfg,
        contract: contract(),
        params,
    })

    assert.equal(state.governor.pendingResumeDispatch, true)
    assert.equal(typeof state.governor.lastResumeDispatchedAt, "number")
})

test("dispatchResume does nothing when autoResume is disabled", () => {
    const client = makeClient()
    const state = { sessionId: "sess-1", governor: createGovernorRuntimeState() } as any
    const cfg = { fallback: { autoResume: false } } as any

    const dispatched = dispatchResume({
        client: client as any,
        state,
        logger: silentLogger,
        config: cfg,
        contract: contract(),
        params,
    })

    assert.equal(dispatched, false)
    assert.equal(client.calls.length, 0)
})

test("dispatchResume dispatches only once (guard prevents resume loop)", () => {
    const client = makeClient()
    const state = { sessionId: "sess-1", governor: createGovernorRuntimeState() } as any
    const cfg = { fallback: { autoResume: true } } as any

    const first = dispatchResume({
        client: client as any,
        state,
        logger: silentLogger,
        config: cfg,
        contract: contract(),
        params,
    })
    const second = dispatchResume({
        client: client as any,
        state,
        logger: silentLogger,
        config: cfg,
        contract: contract(),
        params,
    })

    assert.equal(first, true)
    assert.equal(second, false)
    assert.equal(client.calls.length, 1)
})

test("dispatchResume does nothing without a sessionId or params", () => {
    const client = makeClient()
    const cfg = { fallback: { autoResume: true } } as any

    const noSession = dispatchResume({
        client: client as any,
        state: { sessionId: null, governor: createGovernorRuntimeState() } as any,
        logger: silentLogger,
        config: cfg,
        contract: contract(),
        params,
    })
    const noParams = dispatchResume({
        client: client as any,
        state: { sessionId: "sess-1", governor: createGovernorRuntimeState() } as any,
        logger: silentLogger,
        config: cfg,
        contract: contract(),
        params: null,
    })

    assert.equal(noSession, false)
    assert.equal(noParams, false)
    assert.equal(client.calls.length, 0)
})
