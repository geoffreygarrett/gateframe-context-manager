// lib/archive/index.ts
// Lossless archive for pruned/compressed content. Content is stored in a
// per-project sqlite database and replaced in-context by a small recall stub.
import { join } from "node:path"
import { openArchiveDb, type ArchiveDb } from "./db"

export interface ArchiveEntryInput {
    sessionId: string
    callId?: string
    messageId?: string
    tool?: string
    label: string
    content: string
    /** Override for tests (defaults to Date.now()) */
    createdAt?: number
}

export interface ArchivedRow {
    id: number
    sessionId: string
    callId: string | null
    messageId: string | null
    tool: string | null
    label: string
    content: string
    createdAt: number
}

export interface ArchiveSearchHit {
    id: number
    tool: string | null
    label: string
    createdAt: number
    snippet: string
}

export interface ArchiveHandle {
    enabled: boolean
    archiveContent(entry: ArchiveEntryInput): number | null
    getArchived(id: number): ArchivedRow
    searchArchive(query: string, limit?: number): ArchiveSearchHit[]
    vacuumArchive(retentionDays: number): void
    close(): void
}

export interface CreateArchiveInput {
    rootDir: string
    enabled: boolean
    retentionDays?: number
}

export function archiveDbPath(rootDir: string): string {
    return join(rootDir, ".opencode", "dcp-governor", "archive.db")
}

/** Stub left in place of archived content. */
export function buildStub(id: number, tool: string | null | undefined, label: string): string {
    const toolName = tool || "output"
    return `[archived #${id}: ${toolName} — "${label}" — recall("${id}") to retrieve]`
}

function rowToArchived(row: Record<string, unknown>): ArchivedRow {
    return {
        id: Number(row.id),
        sessionId: String(row.session_id),
        callId: row.call_id == null ? null : String(row.call_id),
        messageId: row.message_id == null ? null : String(row.message_id),
        tool: row.tool == null ? null : String(row.tool),
        label: String(row.label),
        content: String(row.content),
        createdAt: Number(row.created_at),
    }
}

/**
 * Opens (or returns a disabled no-op) archive handle. When disabled, no db
 * file is created; archiveContent returns null and getArchived throws.
 */
export async function createArchive(input: CreateArchiveInput): Promise<ArchiveHandle> {
    const { rootDir, enabled } = input

    if (!enabled) {
        return {
            enabled: false,
            archiveContent: () => null,
            getArchived: () => {
                throw new Error("archive is disabled (archive.enabled: false)")
            },
            searchArchive: () => [],
            vacuumArchive: () => {},
            close: () => {},
        }
    }

    const db: ArchiveDb = await openArchiveDb(archiveDbPath(rootDir))

    const insertStmt = db.prepare(
        `INSERT INTO archive (session_id, call_id, message_id, tool, label, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    const getStmt = db.prepare(`SELECT * FROM archive WHERE id = ?`)
    const findByCallStmt = db.prepare(
        `SELECT id FROM archive WHERE session_id = ? AND call_id = ? ORDER BY id DESC LIMIT 1`,
    )
    const searchStmt = db.prepare(
        `SELECT a.id, a.tool, a.label, a.created_at,
                snippet(archive_fts, 1, '', '', '…', 12) AS snippet
         FROM archive_fts
         JOIN archive a ON a.id = archive_fts.rowid
         WHERE archive_fts MATCH ?
         ORDER BY rank
         LIMIT ?`,
    )
    const vacuumStmt = db.prepare(`DELETE FROM archive WHERE created_at < ?`)

    return {
        enabled: true,

        archiveContent(entry: ArchiveEntryInput): number | null {
            // Dedupe: the transform handler re-archives the same call on every
            // request; reuse the existing row when this call is already stored.
            if (entry.callId) {
                const existing = findByCallStmt.get(entry.sessionId, entry.callId)
                if (existing) return Number(existing.id)
            }
            const result = insertStmt.run(
                entry.sessionId,
                entry.callId ?? null,
                entry.messageId ?? null,
                entry.tool ?? null,
                entry.label,
                entry.content,
                entry.createdAt ?? Date.now(),
            )
            return Number(result.lastInsertRowid)
        },

        getArchived(id: number): ArchivedRow {
            const row = getStmt.get(id)
            if (!row) throw new Error(`archive entry #${id} not found`)
            return rowToArchived(row)
        },

        searchArchive(query: string, limit = 5): ArchiveSearchHit[] {
            // Quote each term to avoid FTS5 syntax errors on special chars.
            const sanitized = query
                .split(/\s+/)
                .filter(Boolean)
                .map((t) => `"${t.replace(/"/g, '""')}"`)
                .join(" ")
            if (!sanitized) return []
            const rows = searchStmt.all(sanitized, limit)
            return rows.map((row) => ({
                id: Number(row.id),
                tool: row.tool == null ? null : String(row.tool),
                label: String(row.label),
                createdAt: Number(row.created_at),
                snippet: String(row.snippet ?? ""),
            }))
        },

        vacuumArchive(retentionDays: number): void {
            const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
            vacuumStmt.run(cutoff)
        },

        close(): void {
            try {
                db.close()
            } catch {
                /* already closed */
            }
        },
    }
}
