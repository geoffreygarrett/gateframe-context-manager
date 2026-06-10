// tests/governor-log.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import {
    createGovernorRuntimeState,
    recordGovernorEvent,
    GOVERNOR_LOG_CAP,
} from "../lib/governor/types"
import { evaluateGovernor } from "../lib/governor/threshold"
import { handleGovernorLogCommand } from "../lib/commands/fallback"
import type { FallbackConfig } from "../lib/governor/types"

const baseFallback: FallbackConfig = {
    enabled: true,
    strategy: "compact",
    hardThreshold: "85%",
    targetAfterCompact: "40%",
    minimumPreserveBudget: "20%",
    maxCompactionAttempts: 1,
    cooldownTurns: 2,
    minContextToAct: "30%",
    notify: false,
    debug: false,
    customCompactionPrompt: null,
    autoResume: true,
}

test("createGovernorRuntimeState initializes governorLog and compactionAttempts", () => {
    const s = createGovernorRuntimeState()
    assert.deepEqual(s.governorLog, [])
    assert.equal(s.compactionAttempts, 0)
})

test("recordGovernorEvent appends entries with timestamp and detail", () => {
    const s = createGovernorRuntimeState()
    recordGovernorEvent(s, "arm", "session s1")
    recordGovernorEvent(s, "dispatch")
    assert.equal(s.governorLog.length, 2)
    assert.equal(s.governorLog[0].event, "arm")
    assert.equal(s.governorLog[0].detail, "session s1")
    assert.ok(typeof s.governorLog[0].at === "number")
    assert.equal(s.governorLog[1].event, "dispatch")
    assert.equal(s.governorLog[1].detail, undefined)
})

test("recordGovernorEvent caps the ring buffer at 50 entries", () => {
    const s = createGovernorRuntimeState()
    for (let i = 0; i < 60; i++) {
        recordGovernorEvent(s, "event", `entry ${i}`)
    }
    assert.equal(GOVERNOR_LOG_CAP, 50)
    assert.equal(s.governorLog.length, 50)
    // Oldest entries are dropped; newest retained.
    assert.equal(s.governorLog[0].detail, "entry 10")
    assert.equal(s.governorLog[49].detail, "entry 59")
})

test("evaluateGovernor skips when compactionAttempts >= maxCompactionAttempts", () => {
    const decision = evaluateGovernor({
        config: baseFallback,
        maxLimit: 100_000,
        measuredTokens: 95_000,
        cooldownRemaining: 0,
        safePoint: true,
        compactionAttempts: 1,
    })
    assert.equal(decision.action, "skip")
    assert.match(decision.reason, /max compaction attempts/i)
})

test("evaluateGovernor acts when compactionAttempts below the cap", () => {
    const decision = evaluateGovernor({
        config: { ...baseFallback, maxCompactionAttempts: 2 },
        maxLimit: 100_000,
        measuredTokens: 95_000,
        cooldownRemaining: 0,
        safePoint: true,
        compactionAttempts: 1,
    })
    assert.equal(decision.action, "act")
})

function makeToastClient() {
    const toasts: string[] = []
    return {
        toasts,
        tui: {
            showToast({ body }: any) {
                toasts.push(body.message)
                return Promise.resolve({})
            },
        },
    }
}

test("handleGovernorLogCommand prints buffer entries", async () => {
    const client = makeToastClient()
    const state = { governor: createGovernorRuntimeState() } as any
    recordGovernorEvent(state.governor, "arm", "session s1")
    recordGovernorEvent(state.governor, "watchdog", "fired")

    await handleGovernorLogCommand({
        client,
        state,
        config: {} as any,
        logger: { info() {}, error() {}, warn() {}, debug() {} } as any,
        sessionId: "s1",
        messages: [],
    })

    assert.equal(client.toasts.length, 1)
    assert.match(client.toasts[0], /arm/)
    assert.match(client.toasts[0], /session s1/)
    assert.match(client.toasts[0], /watchdog/)
})

test("handleGovernorLogCommand reports an empty buffer", async () => {
    const client = makeToastClient()
    const state = { governor: createGovernorRuntimeState() } as any

    await handleGovernorLogCommand({
        client,
        state,
        config: {} as any,
        logger: { info() {}, error() {}, warn() {}, debug() {} } as any,
        sessionId: "s1",
        messages: [],
    })

    assert.equal(client.toasts.length, 1)
    assert.match(client.toasts[0], /no governor events/i)
})
