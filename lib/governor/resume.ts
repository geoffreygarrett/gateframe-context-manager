// lib/governor/resume.ts
import type { WorkflowContract } from "./types"

export interface ResumeValidation {
    passed: boolean
    missing: string[]
    confidence: "high" | "medium" | "low"
}

function mentions(haystack: string, needle: string): boolean {
    const h = haystack.toLowerCase()
    const n = needle.trim().toLowerCase()
    return n.length > 0 && h.includes(n)
}

export function validateResume(
    contract: WorkflowContract,
    compactedSummary: string,
): ResumeValidation {
    const missing: string[] = []

    if (contract.objective && !mentions(compactedSummary, contract.objective)) {
        missing.push("objective")
    }
    if (contract.currentStep && !mentions(compactedSummary, contract.currentStep)) {
        missing.push("currentStep")
    }
    if (contract.nextIntendedAction && !mentions(compactedSummary, contract.nextIntendedAction)) {
        missing.push("nextIntendedAction")
    }
    const failuresPreserved =
        contract.knownFailures.length === 0 ||
        contract.knownFailures.some((f) => mentions(compactedSummary, f))
    if (!failuresPreserved) missing.push("knownFailures")

    const activeFilesPreserved =
        contract.activeFiles.length === 0 ||
        contract.activeFiles.some((f) => mentions(compactedSummary, f))
    if (!activeFilesPreserved) missing.push("activeFiles")

    const passed = missing.length === 0
    const confidence: ResumeValidation["confidence"] = passed
        ? "high"
        : missing.length <= 1
          ? "medium"
          : "low"
    return { passed, missing, confidence }
}
