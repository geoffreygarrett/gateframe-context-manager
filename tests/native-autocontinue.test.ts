import { test } from "node:test"
import assert from "node:assert/strict"
import { shouldSuppressNativeAutocontinue } from "../lib/governor/resume-dispatch"
import type { PluginConfig } from "../lib/config"

function makeConfig(fallback: Record<string, unknown>): PluginConfig {
    return { fallback: { enabled: true, autoResume: true, ...fallback } } as unknown as PluginConfig
}

test("suppresses native auto-continue when fallback enabled and autoResume on", () => {
    assert.equal(
        shouldSuppressNativeAutocontinue(makeConfig({ enabled: true, autoResume: true })),
        true,
    )
})

test("does NOT suppress when autoResume is off", () => {
    assert.equal(
        shouldSuppressNativeAutocontinue(makeConfig({ enabled: true, autoResume: false })),
        false,
    )
})

test("does NOT suppress when fallback disabled", () => {
    assert.equal(
        shouldSuppressNativeAutocontinue(makeConfig({ enabled: false, autoResume: true })),
        false,
    )
})
