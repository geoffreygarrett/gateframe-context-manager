import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, mkdtempSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { createGovernorRuntimeState } from "../lib/governor/types.ts"
import type { WorkflowContract } from "../lib/governor/types.ts"
import { createChatMessageTransformHandler, createEventHandler } from "../lib/hooks.ts"

test("createGovernorRuntimeState initializes lastDispatchParams to null", () => {
    const s = createGovernorRuntimeState()
    assert.equal(s.lastDispatchParams, null)
})

test("chat-transform caches provider/model params on lastDispatchParams", async () => {
    const logger = { info() {}, error() {}, warn() {}, debug() {}, saveContext() {} } as any
    const state = {
        sessionId: "s1",
        lastCompaction: 0,
        prune: { messages: { byMessageId: new Map() } },
        governor: createGovernorRuntimeState(),
    } as any
    const config = {
        manualMode: { enabled: false },
        experimental: { allowSubAgents: false },
    } as any

    const handler = createChatMessageTransformHandler(
        undefined as any,
        state,
        logger,
        config,
        undefined as any,
        undefined as any,
        undefined as any,
    )

    const messages = [
        {
            info: {
                id: "m1",
                sessionID: "s1",
                role: "user",
                time: { created: 1 },
                model: { providerID: "anthropic", modelID: "claude-x" },
            },
            parts: [{ type: "text", text: "hello" }],
        },
    ]

    try {
        await handler({}, { messages } as any)
    } catch {
        /* later pipeline steps may throw with minimal stubs; cache runs first */
    }

    assert.deepEqual(state.governor.lastDispatchParams, {
        providerId: "anthropic",
        modelId: "claude-x",
    })
})

test("chat-transform does NOT dispatch resume during pending-compaction re-render", async () => {
    // Regression: the session.summarize() call inside runGovernor re-renders the
    // conversation, which re-fires this transform hook with pendingCompaction still
    // set. Resume must NOT be dispatched here (compaction is not committed yet) -
    // it must come solely from the authoritative session.compacted event handler.
    const dir = mkdtempSync(join(tmpdir(), "gov-"))
    const contractPath = join(dir, "contract.json")
    writeFileSync(contractPath, JSON.stringify(buildContract()))

    const promptCalls: any[] = []
    const client = {
        session: {
            prompt(arg: any) {
                promptCalls.push(arg)
                return Promise.resolve({})
            },
        },
        tui: {
            showToast() {
                return Promise.resolve({})
            },
        },
    } as any

    const logger = { info() {}, error() {}, warn() {}, debug() {}, saveContext() {} } as any
    const state = {
        sessionId: "s1",
        lastCompaction: 0,
        prune: { messages: { byMessageId: new Map() } },
        governor: createGovernorRuntimeState(),
    } as any
    state.governor.pendingCompaction = true
    state.governor.lastContractPath = contractPath
    state.governor.lastReclaim = { beforeTokens: 1000, afterTokens: 0 }

    const config = {
        manualMode: { enabled: false },
        experimental: { allowSubAgents: false },
        fallback: { enabled: true, autoResume: true, notify: false, hardThreshold: "85%" },
    } as any

    const handler = createChatMessageTransformHandler(
        client,
        state,
        logger,
        config,
        undefined as any,
        undefined as any,
        undefined as any,
    )

    const messages = [
        {
            info: {
                id: "m1",
                sessionID: "s1",
                role: "user",
                time: { created: 1 },
                model: { providerID: "anthropic", modelID: "claude-x" },
            },
            parts: [{ type: "text", text: "hello" }],
        },
    ]

    try {
        await handler({}, { messages } as any)
    } catch {
        /* later pipeline steps may throw with minimal stubs; reconciliation runs first */
    }

    assert.equal(promptCalls.length, 0)
})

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
        tui: {
            showToast() {
                return Promise.resolve({})
            },
        },
    }
}

function buildContract(): WorkflowContract {
    return {
        capturedAt: 0,
        sessionId: "s1",
        objective: "do the thing",
        currentStep: "in progress",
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
        nextIntendedAction: "fix edge case X",
        confidence: "low",
        source: "auto",
    }
}

function setup(opts: { autoResume?: boolean; failPrompts?: number; fallbackExtra?: any } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "gov-"))
    const contractPath = join(dir, "contract.json")
    writeFileSync(contractPath, JSON.stringify(buildContract()))

    const state = { sessionId: "s1", governor: createGovernorRuntimeState() } as any
    state.governor.lastContractPath = contractPath
    state.governor.lastDispatchParams = { providerId: "anthropic", modelId: "claude-x" }

    const calls: any[] = []
    let failures = opts.failPrompts ?? 0
    const client = {
        calls,
        session: {
            prompt(arg: any) {
                if (failures > 0) {
                    failures--
                    return Promise.reject(new Error("Session is busy"))
                }
                calls.push(arg)
                return Promise.resolve({})
            },
        },
        tui: {
            showToast() {
                return Promise.resolve({})
            },
        },
    } as any

    const config = {
        fallback: {
            enabled: true,
            autoResume: opts.autoResume ?? true,
            resumeWatchdogMs: 30,
            resumeRetryDelayMs: 5,
            ...opts.fallbackExtra,
        },
    } as any
    const handler = createEventHandler(state, silentLogger, client, config, dir)
    return { dir, state, client, config, handler }
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

test("session.compacted arms resume but does NOT dispatch immediately", async () => {
    const { state, client, handler } = setup()

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })

    assert.equal(client.calls.length, 0, "must not dispatch while session may still be busy")
    assert.equal(state.governor.resumeArmed, true)
    assert.equal(state.governor.armedSessionID, "s1")
    clearTimeout(state.governor.watchdogTimer)
})

test("session.idle after session.compacted dispatches exactly once", async () => {
    const { state, client, handler } = setup()

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })

    assert.equal(client.calls.length, 1)
    assert.ok(/fix edge case X/.test(client.calls[0].body.parts[0].text))
    assert.equal(client.calls[0].body.model.providerID, "anthropic")
    assert.equal(state.governor.resumeArmed, false)

    // duplicate idle: no second dispatch
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })
    assert.equal(client.calls.length, 1)
})

test("session.idle without prior compaction does not dispatch", async () => {
    const { client, handler } = setup()

    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })

    assert.equal(client.calls.length, 0)
})

test("session.idle for a different session does not dispatch and stays armed", async () => {
    const { state, client, handler } = setup()

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "other" } } })

    assert.equal(client.calls.length, 0)
    assert.equal(state.governor.resumeArmed, true)
    clearTimeout(state.governor.watchdogTimer)
})

test("session.compacted for a different session does not arm", async () => {
    const { state, client, handler } = setup()

    await handler({ event: { type: "session.compacted", properties: { sessionID: "subagent-x" } } })

    assert.equal(state.governor.resumeArmed, false)
    assert.equal(client.calls.length, 0)
})

test("is idempotent across duplicate session.compacted events (one dispatch per cycle)", async () => {
    const { client, handler } = setup()

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })

    assert.equal(client.calls.length, 1)
})

test("does not arm when autoResume is false", async () => {
    const { state, client, handler } = setup({ autoResume: false })

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })

    assert.equal(state.governor.resumeArmed, false)
    assert.equal(client.calls.length, 0)
})

test("each compaction cycle yields one dispatch", async () => {
    const { client, handler } = setup()

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })

    assert.equal(client.calls.length, 2)
})

test("failed dispatch rolls back the guard and retries", async () => {
    const { state, client, handler } = setup({ failPrompts: 1 })

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    await handler({ event: { type: "session.idle", properties: { sessionID: "s1" } } })

    // first attempt rejects; retry timer (5ms) should re-dispatch
    await tick(30)

    assert.equal(client.calls.length, 1, "retry should have dispatched after failure")
    assert.equal(state.governor.resumeArmed, false)
})

test("watchdog dispatches when no idle event arrives", async () => {
    const { state, client, handler } = setup()

    await handler({ event: { type: "session.compacted", properties: { sessionID: "s1" } } })
    assert.equal(client.calls.length, 0)

    // watchdog (30ms) fires without any session.idle
    await tick(60)

    assert.equal(client.calls.length, 1, "watchdog should have dispatched")
    assert.equal(state.governor.resumeArmed, false)
})
