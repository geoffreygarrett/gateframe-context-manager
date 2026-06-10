import { parseBudget } from "./parse"
import type { FallbackConfig, GovernorDecision } from "./types"

export interface EvaluateInput {
    config: FallbackConfig
    maxLimit: number
    measuredTokens: number
    cooldownRemaining: number
    /** False if a tool/edit/shell/reclaim is in progress (spec Safe-Point Requirements). */
    safePoint: boolean
    /** Governor-initiated compactions already performed this session. */
    compactionAttempts?: number
}

export function evaluateGovernor(input: EvaluateInput): GovernorDecision {
    const { config, maxLimit, measuredTokens, cooldownRemaining, safePoint } = input
    const compactionAttempts = input.compactionAttempts ?? 0
    const hardThresholdTokens = parseBudget(config.hardThreshold, maxLimit)
    const targetTokens = parseBudget(config.targetAfterCompact, maxLimit)
    const minPreserveTokens = parseBudget(config.minimumPreserveBudget, maxLimit)
    const minActTokens = parseBudget(config.minContextToAct, maxLimit)

    const base = {
        measuredTokens,
        maxLimit,
        hardThresholdTokens,
        targetTokens,
        minPreserveTokens,
        minActTokens,
    }

    if (!safePoint) {
        return {
            action: "skip",
            reason: "not at a safe point (tool/edit/shell/reclaim in progress)",
            ...base,
        }
    }
    if (config.maxCompactionAttempts > 0 && compactionAttempts >= config.maxCompactionAttempts) {
        return {
            action: "skip",
            reason: `max compaction attempts reached (${compactionAttempts}/${config.maxCompactionAttempts})`,
            ...base,
        }
    }
    if (cooldownRemaining > 0) {
        return {
            action: "skip",
            reason: `cooldown active (${cooldownRemaining} turns remaining)`,
            ...base,
        }
    }
    if (measuredTokens < minActTokens) {
        return {
            action: "skip",
            reason: `below minimum context to act (${measuredTokens} < ${minActTokens})`,
            ...base,
        }
    }
    if (measuredTokens < hardThresholdTokens) {
        return {
            action: "skip",
            reason: `below hard threshold (${measuredTokens} < ${hardThresholdTokens})`,
            ...base,
        }
    }
    return {
        action: "act",
        reason: `above hard threshold (${measuredTokens} >= ${hardThresholdTokens})`,
        ...base,
    }
}
