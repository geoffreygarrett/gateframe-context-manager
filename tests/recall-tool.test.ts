import assert from "node:assert/strict"
import test from "node:test"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { mkdtempSync, rmSync } from "node:fs"
import { createRecallTool, shouldRegisterRecall } from "../lib/recall"
import { createArchive } from "../lib/archive"
import { createSessionState, type SessionState } from "../lib/state"
import { defaultConfig, type PluginConfig } from "../lib/config"
import { Logger } from "../lib/logger"

function buildConfig(overrides?: Partial<PluginConfig["archive"]>): PluginConfig {
    const config = structuredClone(defaultConfig)
    config.archive = { ...config.archive, ...overrides }
    return config
}

async function buildState(rootDir: string): Promise<SessionState> {
    const state = createSessionState()
    state.archive = await createArchive({ rootDir, enabled: true, retentionDays: 7 })
    return state
}

function buildTool(state: SessionState, config: PluginConfig) {
    return createRecallTool({
        state,
        logger: new Logger(false),
        config,
        directory: "/tmp/unused",
    })
}

const toolCtx = { sessionID: "test-session" } as any

test("recall by id returns archived content", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-recall-"))
    try {
        const state = await buildState(dir)
        const id = state.archive!.archiveContent({
            sessionId: "s1",
            tool: "bash",
            label: "npm test output",
            content: "162 passing\n0 failing",
        })
        const recall = buildTool(state, buildConfig())
        const result = await recall.execute({ id: String(id) }, toolCtx)
        assert.ok(String(result).includes("162 passing"))
        assert.ok(String(result).includes("npm test output"))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test("recall by query returns formatted FTS matches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-recall-"))
    try {
        const state = await buildState(dir)
        state.archive!.archiveContent({
            sessionId: "s1",
            tool: "bash",
            label: "npm test run",
            content: "npm test output with failures",
        })
        state.archive!.archiveContent({
            sessionId: "s1",
            tool: "read",
            label: "config file",
            content: "totally unrelated content",
        })
        const recall = buildTool(state, buildConfig())
        const result = await recall.execute({ query: "npm test" }, toolCtx)
        const text = String(result)
        assert.ok(text.includes("#1"))
        assert.ok(text.includes("npm test run"))
        assert.ok(!text.includes("config file"))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test("recall with missing id returns helpful error string", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-recall-"))
    try {
        const state = await buildState(dir)
        const recall = buildTool(state, buildConfig())
        const result = await recall.execute({ id: "999" }, toolCtx)
        assert.ok(String(result).includes("#999"))
        assert.ok(String(result).toLowerCase().includes("not found"))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test("recall with neither id nor query returns usage error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-recall-"))
    try {
        const state = await buildState(dir)
        const recall = buildTool(state, buildConfig())
        const result = await recall.execute({}, toolCtx)
        assert.ok(String(result).toLowerCase().includes("provide"))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test("recall by query with no matches reports empty result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-recall-"))
    try {
        const state = await buildState(dir)
        const recall = buildTool(state, buildConfig())
        const result = await recall.execute({ query: "zzznomatch" }, toolCtx)
        assert.ok(String(result).toLowerCase().includes("no archived"))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test("recall opens archive lazily when state.archive is null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dcp-recall-"))
    try {
        // Seed the archive db first
        const seeder = await createArchive({ rootDir: dir, enabled: true, retentionDays: 7 })
        const id = seeder.archiveContent({
            sessionId: "s1",
            tool: "bash",
            label: "seeded entry",
            content: "seeded content here",
        })
        seeder.close()

        const state = createSessionState()
        assert.equal(state.archive, null)
        const recall = createRecallTool({
            state,
            logger: new Logger(false),
            config: buildConfig(),
            directory: dir,
        })
        const result = await recall.execute({ id: String(id) }, toolCtx)
        assert.ok(String(result).includes("seeded content here"))
        assert.ok(state.archive !== null)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test("shouldRegisterRecall reflects archive.enabled", () => {
    assert.equal(shouldRegisterRecall(buildConfig({ enabled: true })), true)
    assert.equal(shouldRegisterRecall(buildConfig({ enabled: false })), false)
})
