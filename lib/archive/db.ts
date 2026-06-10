// lib/archive/db.ts
// Dual-backend sqlite adapter: prefers bun:sqlite (plugin runtime is Bun),
// falls back to node:sqlite (tests run under node). Both expose a compatible
// prepare().run/.get/.all surface; differences are wrapped here.
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"

export interface ArchiveStatement {
    run(...params: unknown[]): { lastInsertRowid: number | bigint; changes: number | bigint }
    get(...params: unknown[]): Record<string, unknown> | undefined
    all(...params: unknown[]): Record<string, unknown>[]
}

export interface ArchiveDb {
    exec(sql: string): void
    prepare(sql: string): ArchiveStatement
    close(): void
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS archive (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  call_id TEXT,
  message_id TEXT,
  tool TEXT,
  label TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS archive_call_idx ON archive(session_id, call_id);
CREATE VIRTUAL TABLE IF NOT EXISTS archive_fts USING fts5(label, content, content=archive, content_rowid=id);
CREATE TRIGGER IF NOT EXISTS archive_ai AFTER INSERT ON archive BEGIN
  INSERT INTO archive_fts(rowid, label, content) VALUES (new.id, new.label, new.content);
END;
CREATE TRIGGER IF NOT EXISTS archive_ad AFTER DELETE ON archive BEGIN
  INSERT INTO archive_fts(archive_fts, rowid, label, content) VALUES ('delete', old.id, old.label, old.content);
END;
`

export async function openArchiveDb(dbPath: string): Promise<ArchiveDb> {
    mkdirSync(dirname(dbPath), { recursive: true })

    let db: ArchiveDb

    try {
        // Bun runtime (opencode plugins run under Bun). The specifier is built
        // dynamically so tsc (node typings only) does not try to resolve it.
        const mod: any = await import("bun" + ":sqlite")
        const raw = new mod.Database(dbPath, { create: true })
        db = {
            exec: (sql: string) => raw.exec(sql),
            prepare: (sql: string) => {
                const stmt = raw.prepare(sql)
                return {
                    run: (...params: unknown[]) => {
                        const result = stmt.run(...(params as any[]))
                        return {
                            lastInsertRowid: result.lastInsertRowid,
                            changes: result.changes,
                        }
                    },
                    get: (...params: unknown[]) =>
                        (stmt.get(...(params as any[])) as Record<string, unknown> | null) ??
                        undefined,
                    all: (...params: unknown[]) =>
                        stmt.all(...(params as any[])) as Record<string, unknown>[],
                }
            },
            close: () => raw.close(),
        }
    } catch {
        // Node runtime (tests)
        const mod = await import("node:sqlite")
        const raw = new mod.DatabaseSync(dbPath)
        db = {
            exec: (sql: string) => raw.exec(sql),
            prepare: (sql: string) => {
                const stmt = raw.prepare(sql)
                return {
                    run: (...params: unknown[]) => stmt.run(...(params as any[])),
                    get: (...params: unknown[]) =>
                        stmt.get(...(params as any[])) as Record<string, unknown> | undefined,
                    all: (...params: unknown[]) =>
                        stmt.all(...(params as any[])) as Record<string, unknown>[],
                }
            },
            close: () => raw.close(),
        }
    }

    db.exec(SCHEMA)
    return db
}
