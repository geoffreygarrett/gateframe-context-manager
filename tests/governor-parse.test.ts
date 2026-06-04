// tests/governor-parse.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { parseBudget, resolveMaxLimit } from "../lib/governor/parse.ts"

test("parseBudget: absolute number returns itself", () => {
    assert.equal(parseBudget(42000, 100000), 42000)
})

test("parseBudget: percentage resolves against limit", () => {
    assert.equal(parseBudget("85%", 100000), 85000)
})

test("parseBudget: percentage rounds to nearest integer", () => {
    assert.equal(parseBudget("33%", 100000), 33000)
    assert.equal(parseBudget("12.5%", 80000), 10000)
})

test("parseBudget: invalid string throws", () => {
    assert.throws(() => parseBudget("abc" as any, 100000))
})

test("resolveMaxLimit: numeric compress.maxContextLimit returned directly", () => {
    assert.equal(resolveMaxLimit({ compress: { maxContextLimit: 120000 } } as any), 120000)
})

test("resolveMaxLimit: unresolvable returns null", () => {
    assert.equal(resolveMaxLimit({ compress: {} } as any), null)
    assert.equal(resolveMaxLimit({} as any), null)
})
