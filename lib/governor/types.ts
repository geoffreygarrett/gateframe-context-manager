// lib/governor/types.ts

/** A budget expressed as an absolute token count or a percentage of the max limit. */
export type Budget = number | `${number}%`

export interface FallbackConfig {
    enabled: boolean
    strategy: "compact"
    hardThreshold: Budget
    targetAfterCompact: Budget
    minimumPreserveBudget: Budget
    maxCompactionAttempts: number
    cooldownTurns: number
    minContextToAct: Budget
    notify: boolean
    debug: boolean
    customCompactionPrompt: string | null
    preserveTags: string[]
    autoResume: boolean
}

export interface WorkflowContract {
    capturedAt: number
    sessionId: string
    objective: string
    currentStep: string
    activePlanOrSpecPath: string | null
    activeFiles: string[]
    recentlyModifiedFiles: string[]
    gitStatusSummary: string
    gitDiffSummary: string
    commandsRun: string[]
    validationResults: string
    knownFailures: string[]
    importantDecisions: string[]
    constraints: string[]
    openQuestions: string[]
    nextIntendedAction: string
    confidence: "high" | "medium" | "low"
    source: "auto"
}

export type GovernorAction = "act" | "skip"

export interface GovernorDecision {
    action: GovernorAction
    reason: string
    measuredTokens: number
    maxLimit: number
    hardThresholdTokens: number
    targetTokens: number
    minPreserveTokens: number
    minActTokens: number
}

export interface GovernorRuntimeState {
    cooldownRemaining: number
    lastReclaim: { at: number; beforeTokens: number; afterTokens: number; ok: boolean } | null
    lastContractPath: string | null
    lastContinuityConfidence: "high" | "medium" | "low" | null
    lastResumeValidationPassed: boolean | null
    pendingCompaction: boolean
    pendingResumeDispatch: boolean
    lastResumeDispatchedAt: number | null
    /** Last known model params, cached during chat-transform for use in the
     *  session.compacted event handler (which has no access to messages). */
    lastDispatchParams: { providerId?: string; modelId?: string } | null
    disabledReason: string | null
}

export interface GovernorCaptureInput {
    sessionId: string
    rootDir: string
    derived: Partial<{
        objective: string
        currentStep: string
        activePlanOrSpecPath: string | null
        activeFiles: string[]
        commandsRun: string[]
        validationResults: string
        knownFailures: string[]
        importantDecisions: string[]
        constraints: string[]
        openQuestions: string[]
        nextIntendedAction: string
        confidence: "high" | "medium" | "low"
    }>
}

export function createGovernorRuntimeState(): GovernorRuntimeState {
    return {
        cooldownRemaining: 0,
        lastReclaim: null,
        lastContractPath: null,
        lastContinuityConfidence: null,
        lastResumeValidationPassed: null,
        pendingCompaction: false,
        pendingResumeDispatch: false,
        lastResumeDispatchedAt: null,
        lastDispatchParams: null,
        disabledReason: null,
    }
}
