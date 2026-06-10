// lib/governor/compaction-context.ts
import { readFileSync } from "node:fs"
import { captureContract, persistContract, renderContractMarkdown } from "./contract"
import type { WorkflowContract } from "./types"

export interface BuildCompactionInstructionsInput {
    fallbackEnabled: boolean
    lastContractPath: string | null
    sessionId: string
    rootDir: string
    derived?: {
        objective?: string
        currentStep?: string
        nextIntendedAction?: string
    }
}

const PREAMBLE = [
    "You are compacting an in-progress engineering session.",
    "PRESERVE: objective, current step, active and recently-modified files, important decisions, constraints, validation/test results, known failures, and the next intended action.",
    "DO NOT: invent completed work, hide uncertainty, drop constraints, omit failing tests, or summarize away the next action.",
    "Prioritize correctness and continuity over token reduction.",
    "",
    "Workflow Continuation Contract:",
]

/**
 * Builds the Workflow Continuation Contract instructions to inject into the
 * compaction prompt.
 *
 * Returns null only when the fallback feature is disabled. Otherwise it ALWAYS
 * returns instructions so that continuity context is present on EVERY
 * compaction — including opencode's native compaction, where the governor never
 * ran and therefore never captured a contract.
 *
 * Resolution order:
 *   1. If a prior contract exists at lastContractPath, render that (the governor
 *      already captured rich state before its emergency compaction).
 *   2. Otherwise (native compaction, or unreadable prior contract), capture a
 *      fresh contract on-demand and persist it so post-compaction reconciliation
 *      can read it back.
 *
 * captureContract is cheap (git status/diff + conservative defaults, no LLM
 * call), so calling it inside the compacting hook is safe.
 */
export function buildCompactionInstructions(
    input: BuildCompactionInstructionsInput,
): string | null {
    const { fallbackEnabled, lastContractPath, sessionId, rootDir, derived } = input

    if (!fallbackEnabled) return null

    let contract: WorkflowContract | null = null

    if (lastContractPath) {
        try {
            contract = JSON.parse(readFileSync(lastContractPath, "utf8")) as WorkflowContract
        } catch {
            // Unreadable/stale path — fall through to a fresh capture below.
            contract = null
        }
    }

    if (!contract) {
        contract = captureContract({
            sessionId: sessionId || "unknown",
            rootDir,
            derived: derived ?? {},
        })
        // Persist so the reconciliation block can read this contract back.
        try {
            persistContract(rootDir, contract)
        } catch {
            // Persistence is best-effort; we can still inject the markdown.
        }
    }

    return [...PREAMBLE, renderContractMarkdown(contract)].join("\n")
}
