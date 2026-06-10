// tests/archive.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

import {
    createArchive,
    buildStub,
    type ArchiveHandle,
} from "../lib/archive/index"

function tempRoot(): string {
    return mkdtempSync(join(tmpdir(), "dcp-archive-test-"))
}

async function openTestArchive(rootDir: string, enabled = true): Promise<ArchiveHandle> {
    return createArchive({ rootDir, enabled, retentionDays: 7 })
}

test("archiveContent + getArchived roundtrip", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root)
        const id = archive.archiveContent({
            sessionId: "ses_test",
            callId: "call_1",
            messageId: "msg_1",
            tool: "bash",
            label: "npm test output",
            content: "144 passing tests\nall green",
        })
        assert.ok(typeof id === "number" && id > 0)
        const row = archive.getArchived(id!)
        assert.equal(row.content, "144 passing tests\nall green")
        assert.equal(row.tool, "bash")
        assert.equal(row.label, "npm test output")
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("db file is created under .opencode/dcp-governor", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root)
        archive.archiveContent({
            sessionId: "s",
            tool: "read",
            label: "x",
            content: "y",
        })
        assert.ok(existsSync(join(root, ".opencode", "dcp-governor", "archive.db")))
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("searchArchive finds rows by keyword in content", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root)
        archive.archiveContent({
            sessionId: "s",
            tool: "bash",
            label: "test run",
            content: "vitest reported 12 failures in auth module",
        })
        archive.archiveContent({
            sessionId: "s",
            tool: "read",
            label: "readme",
            content: "installation instructions for the plugin",
        })
        const hits = archive.searchArchive("vitest failures")
        assert.equal(hits.length, 1)
        assert.equal(hits[0].label, "test run")
        assert.ok(hits[0].id > 0)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("searchArchive respects limit", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root)
        for (let i = 0; i < 10; i++) {
            archive.archiveContent({
                sessionId: "s",
                tool: "bash",
                label: `run ${i}`,
                content: `common keyword payload ${i}`,
            })
        }
        const hits = archive.searchArchive("keyword", 3)
        assert.equal(hits.length, 3)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("vacuumArchive removes rows older than retention", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root)
        const oldId = archive.archiveContent({
            sessionId: "s",
            tool: "bash",
            label: "ancient",
            content: "old output",
            createdAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
        })
        const newId = archive.archiveContent({
            sessionId: "s",
            tool: "bash",
            label: "fresh",
            content: "new output",
        })
        archive.vacuumArchive(7)
        assert.throws(() => archive.getArchived(oldId!))
        assert.equal(archive.getArchived(newId!).content, "new output")
        // vacuumed rows must also disappear from FTS
        const hits = archive.searchArchive("old output")
        assert.equal(hits.length, 0)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("buildStub formats the recall stub", () => {
    const stub = buildStub(42, "bash", "npm test output")
    assert.equal(stub, '[archived #42: bash — "npm test output" — recall("42") to retrieve]')
})

test("disabled archive: archiveContent returns null, getArchived throws", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root, false)
        const id = archive.archiveContent({
            sessionId: "s",
            tool: "bash",
            label: "x",
            content: "y",
        })
        assert.equal(id, null)
        assert.throws(() => archive.getArchived(1), /archive.*disabled/i)
        // no db file should be created when disabled
        assert.ok(!existsSync(join(root, ".opencode", "dcp-governor", "archive.db")))
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("archiveContent dedupes by callId: same call archived once", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root)
        const first = archive.archiveContent({
            sessionId: "ses_test",
            callId: "call_dup",
            tool: "bash",
            label: "git status",
            content: "On branch master",
        })
        const second = archive.archiveContent({
            sessionId: "ses_test",
            callId: "call_dup",
            tool: "bash",
            label: "git status",
            content: "On branch master",
        })
        assert.equal(second, first)
        const hits = archive.searchArchive("branch master")
        assert.equal(hits.length, 1)
        // entries without callId are never deduped
        const a = archive.archiveContent({
            sessionId: "ses_test",
            label: "no call id",
            content: "anonymous content",
        })
        const b = archive.archiveContent({
            sessionId: "ses_test",
            label: "no call id",
            content: "anonymous content",
        })
        assert.notEqual(a, b)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test("getArchived throws a clear error for missing id", async () => {
    const root = tempRoot()
    try {
        const archive = await openTestArchive(root)
        assert.throws(() => archive.getArchived(9999), /not found/i)
        archive.close()
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})
