import { PluginConfig } from "../config"
import { Logger } from "../logger"
import type { SessionState, WithParts } from "../state"
import { getFilePathsFromParameters, isFilePathProtected } from "../protected-patterns"
import { getTotalToolTokens } from "../token-utils"

/**
 * Supersede strategy - prunes tool outputs made stale by later activity:
 * - a `read` is superseded when a LATER read/edit/write targets the same filePath
 * - a `bash` call is superseded by a later identical bash command, but only
 *   when the command starts with a configured idempotent prefix (e.g. "git status")
 *
 * Respects protected file patterns. Turn protection is enforced upstream:
 * tool calls within the protection window are never added to
 * state.toolParameters (see lib/state/tool-cache.ts), so they cannot be
 * superseded here. Archive-first stubbing happens at prune time.
 *
 * Modifies the session state in place to add pruned tool call IDs.
 */
export const supersede = (
    state: SessionState,
    logger: Logger,
    config: PluginConfig,
    messages: WithParts[],
): void => {
    if (state.manualMode && !config.manualMode.automaticStrategies) {
        return
    }

    if (!config.strategies.supersede?.enabled) {
        return
    }

    const allToolIds = state.toolIdList
    if (allToolIds.length === 0) {
        return
    }

    const unprunedIds = allToolIds.filter((id) => !state.prune.tools.has(id))
    if (unprunedIds.length === 0) {
        return
    }

    const idempotentPrefixes = config.strategies.supersede.idempotentPrefixes ?? []

    // Ordered entries (toolIdList preserves chronological order).
    const entries = unprunedIds
        .map((id) => ({ id, metadata: state.toolParameters.get(id) }))
        .filter((e): e is { id: string; metadata: NonNullable<typeof e.metadata> } =>
            Boolean(e.metadata),
        )

    const newPruneIds: string[] = []

    // --- Reads superseded by later read/edit/write of the same file ---
    // Track latest index at which each filePath is targeted by read/edit/write.
    const lastTouchIndex = new Map<string, number>()
    for (const [index, entry] of entries.entries()) {
        const { tool, parameters } = entry.metadata
        if (tool !== "read" && tool !== "edit" && tool !== "write") continue
        const filePath = (parameters as Record<string, unknown>)?.filePath
        if (typeof filePath !== "string" || filePath === "") continue
        lastTouchIndex.set(filePath, index)
    }

    for (const [index, entry] of entries.entries()) {
        const { tool, parameters } = entry.metadata
        if (tool !== "read") continue
        const filePath = (parameters as Record<string, unknown>)?.filePath
        if (typeof filePath !== "string" || filePath === "") continue

        const filePaths = getFilePathsFromParameters(tool, parameters)
        if (isFilePathProtected(filePaths, config.protectedFilePatterns)) continue

        const lastTouch = lastTouchIndex.get(filePath)
        if (lastTouch !== undefined && lastTouch > index) {
            newPruneIds.push(entry.id)
        }
    }

    // --- Idempotent bash superseded by a later identical command ---
    const lastCommandIndex = new Map<string, number>()
    for (const [index, entry] of entries.entries()) {
        const { tool, parameters } = entry.metadata
        if (tool !== "bash") continue
        const command = (parameters as Record<string, unknown>)?.command
        if (typeof command !== "string" || command === "") continue
        lastCommandIndex.set(command, index)
    }

    for (const [index, entry] of entries.entries()) {
        const { tool, parameters } = entry.metadata
        if (tool !== "bash") continue
        const command = (parameters as Record<string, unknown>)?.command
        if (typeof command !== "string" || command === "") continue

        const isIdempotent = idempotentPrefixes.some((prefix) => command.startsWith(prefix))
        if (!isIdempotent) continue

        const lastRun = lastCommandIndex.get(command)
        if (lastRun !== undefined && lastRun > index) {
            newPruneIds.push(entry.id)
        }
    }

    if (newPruneIds.length > 0) {
        state.stats.totalPruneTokens += getTotalToolTokens(state, newPruneIds)
        for (const id of newPruneIds) {
            const entry = state.toolParameters.get(id)
            state.prune.tools.set(id, entry?.tokenCount ?? 0)
        }
        logger.debug(`Marked ${newPruneIds.length} superseded tool calls for pruning`)
    }
}
