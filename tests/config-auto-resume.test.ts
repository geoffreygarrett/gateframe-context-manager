// tests/config-auto-resume.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { validateConfigTypes, mergeLayer, defaultConfig } from "../lib/config"

test("fallback.autoResume defaults to true", () => {
    assert.equal(defaultConfig.fallback.autoResume, true)
})

test("validateConfigTypes accepts boolean fallback.autoResume", () => {
    const errors = validateConfigTypes({ fallback: { autoResume: false } })
    assert.equal(
        errors.some((e) => e.key === "fallback.autoResume"),
        false,
    )
})

test("validateConfigTypes rejects non-boolean fallback.autoResume", () => {
    const errors = validateConfigTypes({ fallback: { autoResume: "yes" } })
    const err = errors.find((e) => e.key === "fallback.autoResume")
    assert.ok(err, "expected a validation error for fallback.autoResume")
    assert.equal(err?.expected, "boolean")
    assert.equal(err?.actual, "string")
})

test("mergeLayer overrides fallback.autoResume when provided", () => {
    const merged = mergeLayer(defaultConfig, { fallback: { autoResume: false } })
    assert.equal(merged.fallback.autoResume, false)
})

test("mergeLayer preserves fallback.autoResume default when not provided", () => {
    const merged = mergeLayer(defaultConfig, { fallback: {} })
    assert.equal(merged.fallback.autoResume, true)
})

// --- Task 7: key hygiene ---
import { getInvalidConfigKeys } from "../lib/config"

test("fallback.autoResume is a known config key", () => {
    const invalid = getInvalidConfigKeys({ fallback: { autoResume: true } })
    assert.deepEqual(invalid, [])
})

test("archive and supersede keys are known config keys", () => {
    const invalid = getInvalidConfigKeys({
        archive: { enabled: true, retentionDays: 7 },
        strategies: { supersede: { enabled: true, idempotentPrefixes: ["git status"] } },
    })
    assert.deepEqual(invalid, [])
})

test("fallback.preserveTags is rejected as an unknown key", () => {
    const invalid = getInvalidConfigKeys({ fallback: { preserveTags: ["spec"] } })
    assert.deepEqual(invalid, ["fallback.preserveTags"])
})

test("defaultConfig has no preserveTags", () => {
    assert.equal("preserveTags" in (defaultConfig.fallback as any), false)
})
