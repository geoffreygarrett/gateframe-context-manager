import { test } from "node:test"
import assert from "node:assert/strict"
import { evaluateGovernor } from "../lib/governor/threshold"
import type { FallbackConfig } from "../lib/governor/types"

const baseConfig: FallbackConfig = {
    enabled: true,
    strategy: "compact",
    hardThreshold: "85%",
    targetAfterCompact: "55%",
    minimumPreserveBudget: "25%",
    maxCompactionAttempts: 1,
    cooldownTurns: 4,
    minContextToAct: "60%",
    notify: true,
    debug: false,
    customCompactionPrompt: null,
    preserveTags: ["spec", "plan"],
}

const ACT = {
    config: baseConfig,
    maxLimit: 100000,
    measuredTokens: 90000,
    cooldownRemaining: 0,
    safePoint: true,
}

test("acts when above hardThreshold, not cooling, above minContextToAct, at safe point", () => {
    const d = evaluateGovernor(ACT)
    assert.equal(d.action, "act")
})

test("skips when below hardThreshold", () => {
    const d = evaluateGovernor({ ...ACT, measuredTokens: 80000 })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /below hard threshold/i)
})

test("skips when cooling down even if above threshold", () => {
    const d = evaluateGovernor({ ...ACT, measuredTokens: 95000, cooldownRemaining: 2 })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /cooldown/i)
})

test("skips when not at a safe point even if above threshold", () => {
    const d = evaluateGovernor({ ...ACT, measuredTokens: 95000, safePoint: false })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /safe point/i)
})

test("skips when below minContextToAct (guards tiny contexts)", () => {
    const d = evaluateGovernor({
        ...ACT,
        config: { ...baseConfig, hardThreshold: "50%" },
        measuredTokens: 55000, // above 50% hard but below 60% minContextToAct
    })
    assert.equal(d.action, "skip")
    assert.match(d.reason, /minimum context/i)
})

test("computes resolved token fields", () => {
    const d = evaluateGovernor(ACT)
    assert.equal(d.hardThresholdTokens, 85000)
    assert.equal(d.targetTokens, 55000)
    assert.equal(d.minPreserveTokens, 25000)
    assert.equal(d.minActTokens, 60000)
})
