// lib/compress/archive-footer.ts
// When a compressed span contains archive recall stubs, the summary would
// otherwise erase the pointers to the archived originals. These helpers
// collect the archive ids present in the span and append a compact footer so
// the ids survive compression.
import type { WithParts } from "../state"

const STUB_ID_PATTERN = /\[archived #(\d+):/g

/** Scans the selected messages' tool outputs for archive stub ids. */
export function collectArchivedIds(messages: WithParts[], messageIds: string[]): number[] {
    const selected = new Set(messageIds)
    const ids: number[] = []

    for (const msg of messages) {
        if (!selected.has(msg.info.id)) continue
        const parts = Array.isArray(msg.parts) ? msg.parts : []
        for (const part of parts) {
            if (part.type !== "tool") continue
            const output = (part as any).state?.output
            if (typeof output !== "string") continue
            for (const match of output.matchAll(STUB_ID_PATTERN)) {
                ids.push(Number(match[1]))
            }
        }
    }

    return ids
}

/** Appends an archive ids footer to a summary (no-op when there are none). */
export function appendArchiveFooter(summary: string, ids: number[]): string {
    if (ids.length === 0) return summary
    const list = ids.map((id) => `#${id}`).join(", ")
    return `${summary}\n\n[Archived originals: ${list} — recall(id) to retrieve]`
}
