// tests/prune-archive.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

import { prune } from "../lib/messages/prune"
import { createSessionState, type WithParts } from "../lib/state"
import { createArchive, type ArchiveHandle } from "../lib/archive/index"
import { Logger } from "../lib/logger"
import { defaultConfig, type PluginConfig } from "../lib/config"

const silentLogger = new Logger(false)

function makeConfig(): PluginConfig {
    return JSON.parse(JSON.stringify(defaultConfig)) as PluginConfig
}

function toolMessage(id: string, callID: string, tool: string, output: string): WithParts {
    return {
        info: {
            id,
            role: "assistant",
            sessionID: "ses_prune_archive",
            time: { created: Date.now() },
        } as WithParts["info"],
        parts: [
            {
                id: `${id}-part`,
                type: "tool",
                callID,
                tool,
                sessionID: "ses_prune_archive",
                messageID: id,
                state: {
                    status: "completed",
                    input: {},
                    output,
                    title: tool,
                    metadata: {},
                    time: { start: 0, end: 1 },
                },
            } as any,
        ],
    }
}

async function setup(enabled = true): Promise<{
    root: string
    archive: ArchiveHandle
    state: ReturnType<typeof createSessionState>
}> {
    const root = mkdtempSync(join(tmpdir(), "dcp-prune-archive-"))
    const archive = await createArchive({ rootDir: root, enabled, retentionDays: 7 })
    const state = createSessionState()
    state.sessionId = "ses_prune_archive"
    state.archive = archive
    return { root, archive, state }
}

test("pruned tool output becomes a recall stub and content is archived", async () => {
    const { root, archive, state } = await setup()
    try {
        const originalOutput = "line one of output\nline two with more detail"
        const messages: WithParts[] = [toolMessage("msg-1", "call-1", "bash", originalOutput)]
        state.prune.tools.set("call-1", 1)

        prune(state, silentLogger, makeConfig(), messages)

        const part = messages[0].parts[0] as any
        assert.match(part.state.output, /\[archived #\d+: bash — /)
        assert.match(part.state.output, /recall\("\d+"\) to retrieve\]/)

        const idMatch = part.state.output.match(/#(\d+)/)
        const id = Number(idMatch![1])
        assert.equal(archive.getArchived(id).content, originalOutput)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("stub label is first line of output truncated to 60 chars", async () => {
    const { root, archive, state } = await setup()
    try {
        const longFirstLine = "x".repeat(100)
        const messages: WithParts[] = [toolMessage("msg-1", "call-1", "bash", longFirstLine)]
        state.prune.tools.set("call-1", 1)

        prune(state, silentLogger, makeConfig(), messages)

        const part = messages[0].parts[0] as any
        const labelMatch = part.state.output.match(/— "([^"]*)"/)
        assert.ok(labelMatch, "stub should contain a label")
        assert.equal(labelMatch![1].length, 60)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("archive disabled: falls back to old replacement constant", async () => {
    const { root, archive, state } = await setup(false)
    try {
        const messages: WithParts[] = [toolMessage("msg-1", "call-1", "bash", "some output")]
        state.prune.tools.set("call-1", 1)

        prune(state, silentLogger, makeConfig(), messages)

        const part = messages[0].parts[0] as any
        assert.match(part.state.output, /\[Output removed to save context/)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("no archive handle on state: falls back to old replacement constant", async () => {
    const state = createSessionState()
    state.sessionId = "ses_prune_archive"
    state.archive = null
    const messages: WithParts[] = [toolMessage("msg-1", "call-1", "bash", "some output")]
    state.prune.tools.set("call-1", 1)

    prune(state, silentLogger, makeConfig(), messages)

    const part = messages[0].parts[0] as any
    assert.match(part.state.output, /\[Output removed to save context/)
})

test("archive failure falls back to old constant without crashing", async () => {
    const state = createSessionState()
    state.sessionId = "ses_prune_archive"
    state.archive = {
        enabled: true,
        archiveContent: () => {
            throw new Error("disk full")
        },
        getArchived: () => {
            throw new Error("unused")
        },
        searchArchive: () => [],
        vacuumArchive: () => {},
        close: () => {},
    }
    const messages: WithParts[] = [toolMessage("msg-1", "call-1", "bash", "some output")]
    state.prune.tools.set("call-1", 1)

    prune(state, silentLogger, makeConfig(), messages)

    const part = messages[0].parts[0] as any
    assert.match(part.state.output, /\[Output removed to save context/)
})

test("protected tools (write/edit/question) are not archived or stubbed", async () => {
    const { root, archive, state } = await setup()
    try {
        const messages: WithParts[] = [toolMessage("msg-1", "call-1", "write", "file written")]
        state.prune.tools.set("call-1", 1)

        prune(state, silentLogger, makeConfig(), messages)

        const part = messages[0].parts[0] as any
        assert.equal(part.state.output, "file written")
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})
