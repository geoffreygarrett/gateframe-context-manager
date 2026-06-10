// lib/recall/index.ts
// Tool to retrieve archived (pruned/compressed) content by id or FTS search.
import { tool } from "@opencode-ai/plugin"
import { createArchive, type ArchiveHandle } from "../archive"
import type { PluginConfig } from "../config"
import type { Logger } from "../logger"
import type { SessionState } from "../state"

export interface RecallToolContext {
    state: SessionState
    logger: Logger
    config: PluginConfig
    directory: string
}

const DESCRIPTION = [
    "Retrieve the full original content of archived tool outputs.",
    'Archived content is referenced in-context by stubs like [archived #42: bash — "label" — recall("42") to retrieve].',
    "Provide `id` to fetch one entry verbatim, or `query` to full-text search archived content.",
].join(" ")

export function shouldRegisterRecall(config: PluginConfig): boolean {
    return config.archive?.enabled === true
}

async function ensureArchive(ctx: RecallToolContext): Promise<ArchiveHandle> {
    if (ctx.state.archive === null) {
        ctx.state.archive = await createArchive({
            rootDir: ctx.directory,
            enabled: ctx.config.archive?.enabled === true,
            retentionDays: ctx.config.archive?.retentionDays,
        })
    }
    return ctx.state.archive
}

function formatAge(createdAt: number): string {
    const ms = Date.now() - createdAt
    const minutes = Math.floor(ms / 60_000)
    if (minutes < 1) return "just now"
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h ago`
    const days = Math.floor(hours / 24)
    return `${days}d ago`
}

export function createRecallTool(ctx: RecallToolContext): ReturnType<typeof tool> {
    return tool({
        description: DESCRIPTION,
        args: {
            id: tool.schema
                .string()
                .optional()
                .describe('Archive entry id from a stub (e.g. "42")'),
            query: tool.schema
                .string()
                .optional()
                .describe("Full-text search over archived labels and content"),
        },
        async execute(args) {
            const { id, query } = args as { id?: string; query?: string }

            let archive: ArchiveHandle
            try {
                archive = await ensureArchive(ctx)
            } catch (e) {
                ctx.logger.warn("[recall] failed to open archive", e)
                return "Archive unavailable: failed to open archive database."
            }

            if (id !== undefined && id !== "") {
                const numericId = Number.parseInt(id, 10)
                if (!Number.isFinite(numericId)) {
                    return `Invalid id "${id}" - provide the numeric id from the stub, e.g. recall with id "42".`
                }
                try {
                    const row = archive.getArchived(numericId)
                    const tool = row.tool ?? "output"
                    return `Archived #${row.id} (${tool} — "${row.label}", ${formatAge(row.createdAt)}):\n\n${row.content}`
                } catch (e) {
                    return `Archive entry #${numericId} not found. It may have been vacuumed (retention: ${
                        ctx.config.archive?.retentionDays ?? 7
                    } days). ${e instanceof Error && e.message.includes("disabled") ? "Archive is disabled." : ""}`.trim()
                }
            }

            if (query !== undefined && query !== "") {
                const hits = archive.searchArchive(query)
                if (hits.length === 0) {
                    return `No archived content matched "${query}".`
                }
                const lines = hits.map(
                    (hit) =>
                        `#${hit.id} — ${hit.tool ?? "output"} — "${hit.label}" (${formatAge(hit.createdAt)})\n  ${hit.snippet}`,
                )
                return [
                    `Found ${hits.length} archived ${hits.length === 1 ? "entry" : "entries"} matching "${query}":`,
                    "",
                    ...lines,
                    "",
                    "Use recall with the id to retrieve full content.",
                ].join("\n")
            }

            return 'Provide either "id" (from an archive stub) or "query" (full-text search).'
        },
    })
}
