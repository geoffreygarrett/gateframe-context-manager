import assert from "node:assert/strict"
import test from "node:test"
import { supersede } from "../lib/strategies/supersede"
import { createSessionState, type SessionState } from "../lib/state"
import { defaultConfig, type PluginConfig } from "../lib/config"
import { Logger } from "../lib/logger"

const logger = new Logger(false)

function buildConfig(): PluginConfig {
    return structuredClone(defaultConfig)
}

interface ToolFixture {
    id: string
    tool: string
    parameters: Record<string, unknown>
    turn?: number
}

function buildState(tools: ToolFixture[]): SessionState {
    const state = createSessionState()
    state.currentTurn = 100
    for (const [index, fixture] of tools.entries()) {
        state.toolIdList.push(fixture.id)
        state.toolParameters.set(fixture.id, {
            tool: fixture.tool,
            parameters: fixture.parameters,
            status: "completed",
            turn: fixture.turn ?? index,
            tokenCount: 10,
        })
    }
    return state
}

test("older read pruned when same file is re-read later", () => {
    const state = buildState([
        { id: "t1", tool: "read", parameters: { filePath: "/src/a.ts" } },
        { id: "t2", tool: "read", parameters: { filePath: "/src/a.ts" } },
    ])
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t1"), true)
    assert.equal(state.prune.tools.has("t2"), false)
})

test("read pruned when file is later edited", () => {
    const state = buildState([
        { id: "t1", tool: "read", parameters: { filePath: "/src/a.ts" } },
        {
            id: "t2",
            tool: "edit",
            parameters: { filePath: "/src/a.ts", oldString: "x", newString: "y" },
        },
    ])
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t1"), true)
    assert.equal(state.prune.tools.has("t2"), false)
})

test("read pruned when file is later written", () => {
    const state = buildState([
        { id: "t1", tool: "read", parameters: { filePath: "/src/a.ts" } },
        { id: "t2", tool: "write", parameters: { filePath: "/src/a.ts", content: "new" } },
    ])
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t1"), true)
})

test("read of a different file is untouched", () => {
    const state = buildState([
        { id: "t1", tool: "read", parameters: { filePath: "/src/a.ts" } },
        { id: "t2", tool: "read", parameters: { filePath: "/src/b.ts" } },
    ])
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t1"), false)
    assert.equal(state.prune.tools.has("t2"), false)
})

test("non-idempotent identical bash is never pruned", () => {
    const state = buildState([
        { id: "t1", tool: "bash", parameters: { command: "rm -rf build" } },
        { id: "t2", tool: "bash", parameters: { command: "rm -rf build" } },
    ])
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t1"), false)
    assert.equal(state.prune.tools.has("t2"), false)
})

test("idempotent identical bash prunes the older call", () => {
    const state = buildState([
        { id: "t1", tool: "bash", parameters: { command: "git status" } },
        { id: "t2", tool: "bash", parameters: { command: "git status" } },
    ])
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t1"), true)
    assert.equal(state.prune.tools.has("t2"), false)
})

test("idempotent bash with different commands is untouched", () => {
    const state = buildState([
        { id: "t1", tool: "bash", parameters: { command: "git status" } },
        { id: "t2", tool: "bash", parameters: { command: "git status --short" } },
    ])
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t1"), false)
    assert.equal(state.prune.tools.has("t2"), false)
})

test("protected file pattern is skipped", () => {
    const config = buildConfig()
    config.protectedFilePatterns = ["**/secrets/**"]
    const state = buildState([
        { id: "t1", tool: "read", parameters: { filePath: "/src/secrets/key.ts" } },
        { id: "t2", tool: "edit", parameters: { filePath: "/src/secrets/key.ts" } },
    ])
    supersede(state, logger, config, [])
    assert.equal(state.prune.tools.has("t1"), false)
})

test("disabled flag makes supersede a no-op", () => {
    const config = buildConfig()
    config.strategies.supersede.enabled = false
    const state = buildState([
        { id: "t1", tool: "read", parameters: { filePath: "/src/a.ts" } },
        { id: "t2", tool: "read", parameters: { filePath: "/src/a.ts" } },
    ])
    supersede(state, logger, config, [])
    assert.equal(state.prune.tools.size, 0)
})

test("already pruned ids are not re-processed", () => {
    const state = buildState([
        { id: "t1", tool: "read", parameters: { filePath: "/src/a.ts" } },
        { id: "t2", tool: "read", parameters: { filePath: "/src/a.ts" } },
    ])
    state.prune.tools.set("t1", 10)
    supersede(state, logger, buildConfig(), [])
    assert.equal(state.prune.tools.has("t2"), false)
})

test("custom idempotentPrefixes are honored", () => {
    const config = buildConfig()
    config.strategies.supersede.idempotentPrefixes = ["cargo check"]
    const state = buildState([
        { id: "t1", tool: "bash", parameters: { command: "cargo check" } },
        { id: "t2", tool: "bash", parameters: { command: "cargo check" } },
        { id: "t3", tool: "bash", parameters: { command: "git status" } },
        { id: "t4", tool: "bash", parameters: { command: "git status" } },
    ])
    supersede(state, logger, config, [])
    assert.equal(state.prune.tools.has("t1"), true)
    assert.equal(state.prune.tools.has("t3"), false)
})
