// lib/governor/resume-dispatch.ts
import type { PluginConfig } from "../config"
import type { Logger } from "../logger"
import type { SessionState } from "../state/types"
import { renderContractMarkdown } from "./contract"
import type { WorkflowContract } from "./types"

/**
 * Builds the text for the auto-resume continuation turn dispatched after an
 * emergency compaction. Embeds the full Workflow Continuation Contract so the
 * model can resume even if the compacted summary is thin.
 */
/**
 * Whether to suppress opencode's native post-compaction auto-continue
 * (v1.16.2+).
 *
 * Returns true when fallback is enabled AND autoResume is on, meaning the
 * plugin will itself dispatch a continuation turn after compaction (see
 * `dispatchResume`). In that case native auto-continue must be suppressed to
 * avoid a double continuation. When the plugin is not going to resume, native
 * auto-continue is left in place.
 */
export function shouldSuppressNativeAutocontinue(config: PluginConfig): boolean {
    return !!(config.fallback?.enabled && config.fallback?.autoResume)
}

export function buildResumePrompt(contract: WorkflowContract): string {
    return [
        "Context was compacted to stay within limits. Resume the work below.",
        "Continue from the Next Intended Action; do not restart completed work.",
        "",
        renderContractMarkdown(contract),
    ].join("\n")
}

export interface DispatchResumeInput {
    client: any
    state: SessionState
    logger: Logger
    config: PluginConfig
    contract: WorkflowContract
    params:
        | { providerId?: string; modelId?: string }
        | null
        | undefined
}

/**
 * Dispatches a real continuation turn after an emergency compaction.
 *
 * Fire-and-forget by design: this runs inside the chat-message transform hook,
 * so awaiting session.prompt would deadlock. Returns true when a dispatch was
 * initiated, false when skipped (disabled, already dispatched, or missing
 * session/params).
 */
export function dispatchResume(input: DispatchResumeInput): boolean {
    const { client, state, logger, config, contract, params } = input

    if (!config.fallback.autoResume) return false
    if (state.governor.pendingResumeDispatch) return false
    if (!state.sessionId) return false
    if (!params || !params.providerId || !params.modelId) return false

    const sessionId = state.sessionId
    const { providerId, modelId } = params
    const text = buildResumePrompt(contract)

    state.governor.pendingResumeDispatch = true
    state.governor.lastResumeDispatchedAt = Date.now()

    void Promise.resolve(
        client.session.prompt({
            path: { id: sessionId },
            body: {
                model: { providerID: providerId, modelID: modelId },
                parts: [{ type: "text", text }],
            },
        }),
    ).catch((err: unknown) => {
        logger.error("[governor] auto-resume dispatch failed", err)
    })

    return true
}
