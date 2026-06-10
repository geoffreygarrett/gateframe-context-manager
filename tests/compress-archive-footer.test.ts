// tests/compress-archive-footer.test.ts
import { test } from "node:test"
import assert from "node:assert/strict"

import { appendArchiveFooter, collectArchivedIds } from "../lib/compress/archive-footer"
import type { WithParts } from "../lib/state"

function toolMessage(id: string, callID: string, output: string): WithParts {
    return {
        info: {
            id,
            role: "assistant",
            sessionID: "ses_footer",
            time: { created: Date.now() },
        } as WithParts["info"],
        parts: [
            {
                id: `${id}-part`,
                type: "tool",
                callID,
                tool: "bash",
                sessionID: "ses_footer",
                messageID: id,
                state: {
                    status: "completed",
                    input: {},
                    output,
                    title: "bash",
                    metadata: {},
                    time: { start: 0, end: 1 },
                },
            } as any,
        ],
    }
}

test("collectArchivedIds finds stub ids in selected messages only", () => {
    const messages = [
        toolMessage("m1", "c1", '[archived #7: bash — "x" — recall("7") to retrieve]'),
        toolMessage("m2", "c2", '[archived #9: read — "y" — recall("9") to retrieve]'),
        toolMessage("m3", "c3", '[archived #11: bash — "z" — recall("11") to retrieve]'),
    ]
    const ids = collectArchivedIds(messages, ["m1", "m3"])
    assert.deepEqual(ids, [7, 11])
})

test("collectArchivedIds returns empty for plain outputs", () => {
    const messages = [toolMessage("m1", "c1", "normal output")]
    assert.deepEqual(collectArchivedIds(messages, ["m1"]), [])
})

test("appendArchiveFooter appends ids footer", () => {
    const result = appendArchiveFooter("Summary text.", [7, 11])
    assert.equal(
        result,
        'Summary text.\n\n[Archived originals: #7, #11 — recall(id) to retrieve]',
    )
})

test("appendArchiveFooter is a no-op for empty ids", () => {
    assert.equal(appendArchiveFooter("Summary text.", []), "Summary text.")
})
