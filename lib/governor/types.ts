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
    autoResume: boolean
    /** Watchdog delay before force-dispatching the resume when no session.idle
     *  event arrives (ms). Mainly tunable for tests. */
    resumeWatchdogMs?: number
    /** Delay before retrying a failed resume dispatch (ms). */
    resumeRetryDelayMs?: number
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

export interface GovernorLogEntry {
    at: number
    event: string
    detail?: string
}

/** Maximum entries retained in the governor event ring buffer. */
export const GOVERNOR_LOG_CAP = 50

/** Append an event to the governor ring buffer, dropping the oldest past the cap. */
export function recordGovernorEvent(
    state: GovernorRuntimeState,
    event: string,
    detail?: string,
): void {
    state.governorLog.push({ at: Date.now(), event, ...(detail !== undefined && { detail }) })
    if (state.governorLog.length > GOVERNOR_LOG_CAP) {
        state.governorLog.splice(0, state.governorLog.length - GOVERNOR_LOG_CAP)
    }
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
    /** Heuristically derived contract fields, cached during chat-transform for
     *  use by capture paths that have no access to messages (compacting hook,
     *  session.compacted fresh capture). */
    lastDerivedFields: {
        objective?: string
        currentStep?: string
        nextIntendedAction?: string
    } | null
    disabledReason: string | null
    /** Armed by session.compacted; the resume prompt is dispatched on the next
     *  session.idle event for the same session (dispatching immediately races
     *  with the still-busy session and strands the prompt). */
    resumeArmed: boolean
    armedSessionID: string | null
    /** Contract captured/loaded at arm time, used by the idle-event dispatch. */
    armedContract: WorkflowContract | null
    resumeRetriesLeft: number
    watchdogTimer: ReturnType<typeof setTimeout> | null
    /** Number of governor-initiated compactions in this session (PATH A cap). */
    compactionAttempts: number
    /** Ring buffer of recent governor events for `/dcp governor log`. */
    governorLog: GovernorLogEntry[]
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
        lastDerivedFields: null,
        disabledReason: null,
        resumeArmed: false,
        armedSessionID: null,
        armedContract: null,
        resumeRetriesLeft: 0,
        watchdogTimer: null,
        compactionAttempts: 0,
        governorLog: [],
    }
}
