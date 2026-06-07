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
