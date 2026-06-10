// lib/governor/index.ts
import type { WithParts, SessionState } from "../state/types"
import type { PluginConfig } from "../config"
import { countAllMessageTokens, getCurrentTokenUsage, getCurrentParams } from "../token-utils"
import { resolveMaxLimit } from "./parse"
import { evaluateGovernor } from "./threshold"
import { captureContract, persistContract } from "./contract"
import { deriveContractFields } from "./derive"
import { recordGovernorEvent } from "./types"

export * from "./types"
export { parseBudget, resolveMaxLimit } from "./parse"
export { evaluateGovernor } from "./threshold"
export { validateResume } from "./resume"
export { captureContract, persistContract, renderContractMarkdown } from "./contract"
export { deriveContractFields } from "./derive"

export interface RunGovernorCtx {
    client: any
    config: PluginConfig
    state: SessionState
    logger: {
        info: (m: string) => void
        error: (m: string, e?: unknown) => void
        debug: (m: string) => void
    }
    messages: WithParts[]
    rootDir: string
    notify: (message: string) => Promise<void> | void
}

/**
 * A safe point means no tool/edit/shell is currently running and no reclaim is pending.
 * Spec "Safe-Point Requirements": do not compact while a tool call/edit/shell is running
 * or while another reclaim is in progress.
 */
export function isSafePoint(state: SessionState): boolean {
    if (state.governor.pendingCompaction) return false
    for (const entry of state.toolParameters.values()) {
        if (entry.status === "running" || entry.status === "pending") return false
    }
    return true
}

/** Measure the rendered post-DCP context size in tokens. */
export function measureRenderedTokens(state: SessionState, messages: WithParts[]): number {
    const provider = getCurrentTokenUsage(state, messages)
    if (provider > 0) return provider
    let sum = state.systemPromptTokens ?? 0
    for (const m of messages) sum += countAllMessageTokens(m)
    return sum
}

export async function runGovernor(ctx: RunGovernorCtx): Promise<void> {
    const { client, config, state, logger, messages, rootDir, notify } = ctx
    const fb = config.fallback
    let measuredTokens = 0
    try {
        if (!fb.enabled || state.isSubAgent) return
        if (state.governor.pendingCompaction) return

        const maxLimit = resolveMaxLimit(config)
        if (maxLimit === null) {
            if (!state.governor.disabledReason) {
                state.governor.disabledReason =
                    "compress.maxContextLimit is not an absolute number; governor disabled"
                await notify(`DCP governor disabled: ${state.governor.disabledReason}`)
            }
            return
        }

        measuredTokens = measureRenderedTokens(state, messages)
        const decision = evaluateGovernor({
            config: fb,
            maxLimit,
            measuredTokens,
            cooldownRemaining: state.governor.cooldownRemaining,
            safePoint: isSafePoint(state),
            compactionAttempts: state.governor.compactionAttempts,
        })

        if (state.governor.cooldownRemaining > 0) state.governor.cooldownRemaining--

        if (decision.action === "skip") {
            if (fb.debug) logger.info(`[governor] skip: ${decision.reason}`)
            // Only log noteworthy skips (above threshold but blocked) to avoid
            // flooding the ring buffer on every quiet turn.
            if (measuredTokens >= decision.hardThresholdTokens) {
                const alreadyLogged = state.governor.governorLog.some(
                    (e) => e.event === "skip" && e.detail === decision.reason,
                )
                recordGovernorEvent(state.governor, "skip", decision.reason)
                if (
                    !alreadyLogged &&
                    /max compaction attempts/i.test(decision.reason) &&
                    fb.notify
                ) {
                    await notify(
                        `DCP governor: ${decision.reason}; not compacting again this session`,
                    )
                }
            }
            return
        }

        // Capture contract BEFORE compaction. If capture fails, do NOT compact.
        let contractPaths
        try {
            const contract = captureContract({
                sessionId: state.sessionId ?? "unknown",
                rootDir,
                derived: deriveContractFields(messages),
            })
            contractPaths = persistContract(rootDir, contract)
            state.governor.lastContractPath = contractPaths.jsonPath
        } catch (e) {
            logger.error("[governor] contract capture failed; skipping compaction", e)
            return
        }

        const params = getCurrentParams(state, messages, logger as any)
        if (!params?.providerId || !params?.modelId || !state.sessionId) {
            logger.error("[governor] missing provider/model/session; skipping compaction")
            return
        }

        // Mark pending so we don't re-trigger; arm cooldown.
        // This MUST happen before dispatching summarize: session.summarize
        // re-renders the conversation, which re-fires this transform hook.
        // The pendingCompaction guard (checked at the top of runGovernor) is
        // what prevents that reentrant pass from triggering a second compaction.
        state.governor.pendingCompaction = true
        state.governor.compactionAttempts++
        recordGovernorEvent(
            state.governor,
            "act",
            `compacting at ~${Math.round(measuredTokens / 1000)}k tokens (attempt ${state.governor.compactionAttempts})`,
        )
        // Reset the one-shot resume guard so this new compaction cycle is
        // allowed exactly one auto-resume turn. The arm/dispatch itself happens
        // in the session.compacted -> session.idle event flow (see hooks.ts);
        // summarize() below triggers that same native event for PATH A.
        state.governor.pendingResumeDispatch = false
        state.governor.cooldownRemaining = fb.cooldownTurns

        const before = measuredTokens
        // Optimistic record; afterTokens is reconciled on the next real turn.
        state.governor.lastReclaim = {
            at: Date.now(),
            beforeTokens: before,
            afterTokens: -1,
            ok: true,
        }
        if (fb.notify) {
            await notify(
                `DCP fallback compacting context (was ~${Math.round(before / 1000)}k tokens)`,
            )
        }

        // FIRE-AND-FORGET: do NOT await summarize inside the transform hook.
        // Awaiting here deadlocks — summarize is an HTTP call to the same server
        // that is currently blocked waiting for this hook to return. Dispatch it
        // detached so the hook returns immediately; errors surface asynchronously.
        const sessionId = state.sessionId
        void client.session
            .summarize({
                path: { id: sessionId },
                body: { providerID: params.providerId, modelID: params.modelId },
            })
            .catch((e: unknown) => {
                logger.error("[governor] session.summarize failed", e)
                state.governor.lastReclaim = {
                    at: Date.now(),
                    beforeTokens: before,
                    afterTokens: -1,
                    ok: false,
                }
                // Clear the flag so a failed dispatch doesn't strand the governor.
                state.governor.pendingCompaction = false
            })
    } catch (e) {
        // A failed governor pass must NEVER break the user's turn.
        logger.error("[governor] unexpected error (ignored)", e)
        // Record the failed attempt so `/dcp fallback stats` reflects it.
        // Cooldown stays armed to avoid tight retry loops on a failing provider.
        if (state.governor.pendingCompaction) {
            state.governor.lastReclaim = {
                at: Date.now(),
                beforeTokens: measuredTokens,
                afterTokens: -1,
                ok: false,
            }
        }
        state.governor.pendingCompaction = false
    }
}
