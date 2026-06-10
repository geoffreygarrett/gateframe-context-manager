/**
 * DCP Fallback (Context Governor) command handlers.
 * `/dcp fallback stats`  - show governor configuration and runtime state.
 * `/dcp fallback resume` - print the saved Workflow Continuation Contract.
 * `/dcp governor log`    - print the governor event ring buffer.
 */

import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import type { Logger } from "../logger"
import type { PluginConfig } from "../config"
import type { SessionState, WithParts } from "../state"
import { resolveMaxLimit, parseBudget } from "../governor/index"

export interface FallbackCommandContext {
    client: any
    state: SessionState
    config: PluginConfig
    logger: Logger
    sessionId: string
    messages: WithParts[]
}

export async function handleFallbackStatsCommand(ctx: FallbackCommandContext): Promise<void> {
    const { state, config, client, logger } = ctx
    const fb = config.fallback
    const maxLimit = resolveMaxLimit(config)
    const g = state.governor

    const lines = [
        "DCP Fallback (Context Governor) Stats",
        `  enabled: ${fb.enabled}`,
        `  strategy: ${fb.strategy}`,
        `  resolved max limit: ${maxLimit ?? "UNRESOLVABLE (disabled)"}`,
        maxLimit
            ? `  hardThreshold: ${parseBudget(fb.hardThreshold, maxLimit)} (${fb.hardThreshold})`
            : "",
        maxLimit
            ? `  targetAfterCompact: ${parseBudget(fb.targetAfterCompact, maxLimit)} (${fb.targetAfterCompact})`
            : "",
        maxLimit
            ? `  minimumPreserveBudget: ${parseBudget(fb.minimumPreserveBudget, maxLimit)} (${fb.minimumPreserveBudget})`
            : "",
        maxLimit
            ? `  minContextToAct: ${parseBudget(fb.minContextToAct, maxLimit)} (${fb.minContextToAct})`
            : `  minContextToAct: ${fb.minContextToAct}`,
        `  cooldownRemaining: ${g.cooldownRemaining}`,
        `  pendingCompaction: ${g.pendingCompaction}`,
        `  disabledReason: ${g.disabledReason ?? "(none)"}`,
        `  lastReclaim: ${
            g.lastReclaim
                ? `${Math.round(g.lastReclaim.beforeTokens / 1000)}k -> ${
                      g.lastReclaim.afterTokens < 0
                          ? "pending"
                          : Math.round(g.lastReclaim.afterTokens / 1000) + "k"
                  } (ok=${g.lastReclaim.ok})`
                : "(none)"
        }`,
        `  lastContinuityConfidence: ${g.lastContinuityConfidence ?? "(n/a)"}`,
        `  lastResumeValidationPassed: ${g.lastResumeValidationPassed ?? "(n/a)"}`,
        `  lastContractPath: ${g.lastContractPath ?? "(none)"}`,
    ].filter(Boolean)

    await client.tui.showToast({ body: { message: lines.join("\n"), variant: "info" } })
    logger.info("Fallback stats command executed")
}

export async function handleFallbackResumeCommand(ctx: FallbackCommandContext): Promise<void> {
    const { state, client, logger } = ctx
    const g = state.governor

    let message: string
    if (g.lastContractPath && existsSync(g.lastContractPath)) {
        const mdPath = join(g.lastContractPath, "..", "workflow-state.md")
        message = existsSync(mdPath)
            ? readFileSync(mdPath, "utf8")
            : readFileSync(g.lastContractPath, "utf8")
    } else {
        message =
            "No saved workflow contract found. The governor has not compacted this session yet."
    }

    await client.tui.showToast({ body: { message, variant: "info" } })
    logger.info("Fallback resume command executed")
}

export async function handleGovernorLogCommand(ctx: FallbackCommandContext): Promise<void> {
    const { state, client, logger } = ctx
    const entries = state.governor.governorLog

    let message: string
    if (entries.length === 0) {
        message = "No governor events recorded this session."
    } else {
        const lines = entries.map((e) => {
            const ts = new Date(e.at).toISOString().slice(11, 19)
            return `  ${ts} ${e.event}${e.detail ? ` — ${e.detail}` : ""}`
        })
        message = ["DCP Governor Event Log", ...lines].join("\n")
    }

    await client.tui.showToast({ body: { message, variant: "info" } })
    logger.info("Governor log command executed")
}
