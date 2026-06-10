// lib/governor/resume-dispatch.ts
import type { PluginConfig } from "../config"
import type { Logger } from "../logger"
import type { SessionState } from "../state/types"
import { renderContractMarkdown } from "./contract"
import type { WorkflowContract } from "./types"
import { recordGovernorEvent } from "./types"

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
    params: { providerId?: string; modelId?: string } | null | undefined
}

const DEFAULT_WATCHDOG_MS = 20_000
const DEFAULT_RETRY_DELAY_MS = 2_000
const DEFAULT_RETRIES = 2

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
    recordGovernorEvent(state.governor, "dispatch", `resume prompt to session ${sessionId}`)

    void Promise.resolve(
        client.session.prompt({
            path: { id: sessionId },
            body: {
                model: { providerID: providerId, modelID: modelId },
                parts: [{ type: "text", text }],
            },
        }),
    )
        .then(() => {
            clearResumeWatchdog(state)
        })
        .catch((err: unknown) => {
            logger.error("[governor] auto-resume dispatch failed", err)
            // Roll back the one-shot guard so a retry can re-dispatch; without
            // this a transient failure (e.g. "Session is busy") permanently
            // strands the session.
            state.governor.pendingResumeDispatch = false
            if (state.governor.resumeRetriesLeft > 0) {
                state.governor.resumeRetriesLeft--
                state.governor.resumeArmed = true
                const delay = config.fallback.resumeRetryDelayMs ?? DEFAULT_RETRY_DELAY_MS
                recordGovernorEvent(
                    state.governor,
                    "retry",
                    `resume dispatch failed; retrying in ${delay}ms (${state.governor.resumeRetriesLeft} left)`,
                )
                setTimeout(() => {
                    tryDispatchResume(input)
                }, delay)
                logger.info("[governor] auto-resume retry scheduled", {
                    retriesLeft: state.governor.resumeRetriesLeft,
                    delay,
                })
            } else {
                logger.error(
                    "[governor] auto-resume exhausted retries; session may need manual continue",
                )
            }
        })

    return true
}

/**
 * Arms a resume for the given session: the actual dispatch happens on the next
 * session.idle event (dispatching directly from session.compacted races with
 * the still-busy session and strands the prompt). A watchdog force-dispatches
 * if no idle event arrives.
 */
export function armResume(input: DispatchResumeInput & { sessionID: string }): void {
    const { state, config, logger } = input
    if (!config.fallback.autoResume) return

    state.governor.resumeArmed = true
    state.governor.armedSessionID = input.sessionID
    state.governor.armedContract = input.contract
    state.governor.resumeRetriesLeft = DEFAULT_RETRIES
    state.governor.pendingResumeDispatch = false
    recordGovernorEvent(state.governor, "arm", `session ${input.sessionID}`)

    clearResumeWatchdog(state)
    const watchdogMs = config.fallback.resumeWatchdogMs ?? DEFAULT_WATCHDOG_MS
    const timer = setTimeout(() => {
        if (!state.governor.resumeArmed) return
        logger.warn(
            "[governor] resume watchdog fired (no session.idle observed); dispatching anyway",
        )
        recordGovernorEvent(
            state.governor,
            "watchdog",
            "no session.idle observed; force-dispatching",
        )
        tryDispatchResume(input)
    }, watchdogMs)
    // Do not hold the process open for the watchdog.
    if (typeof (timer as any)?.unref === "function") (timer as any).unref()
    state.governor.watchdogTimer = timer
    logger.info("[governor] resume armed", { sessionID: input.sessionID, watchdogMs })
}

/**
 * Attempts the armed resume dispatch (called from the session.idle handler or
 * the watchdog). Disarms on dispatch; failed prompts roll back and retry via
 * dispatchResume's catch handler.
 */
export function tryDispatchResume(input: DispatchResumeInput): boolean {
    const { state } = input
    if (!state.governor.resumeArmed) return false
    const contract = state.governor.armedContract ?? input.contract

    state.governor.resumeArmed = false
    const dispatched = dispatchResume({ ...input, contract })
    if (!dispatched && state.governor.resumeRetriesLeft <= 0) {
        clearResumeWatchdog(state)
    }
    return dispatched
}

export function clearResumeWatchdog(state: SessionState): void {
    if (state.governor.watchdogTimer) {
        clearTimeout(state.governor.watchdogTimer)
        state.governor.watchdogTimer = null
    }
}
