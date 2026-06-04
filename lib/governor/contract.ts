// lib/governor/contract.ts
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { WorkflowContract } from "./types"

const DIR = join(".opencode", "dcp-governor")

export function renderContractMarkdown(c: WorkflowContract): string {
    const list = (items: string[]) =>
        items.length ? items.map((i) => `- ${i}`).join("\n") : "- (none)"
    return [
        `# Workflow Continuation Contract`,
        ``,
        `- Captured: ${new Date(c.capturedAt).toISOString()}`,
        `- Session: ${c.sessionId}`,
        `- Confidence: ${c.confidence}`,
        ``,
        `## Objective`,
        c.objective || "(unknown)",
        ``,
        `## Current Step`,
        c.currentStep || "(unknown)",
        ``,
        `## Active Plan/Spec`,
        c.activePlanOrSpecPath ?? "(none)",
        ``,
        `## Active Files`,
        list(c.activeFiles),
        ``,
        `## Recently Modified Files`,
        list(c.recentlyModifiedFiles),
        ``,
        `## Git Status`,
        c.gitStatusSummary || "(none)",
        ``,
        `## Git Diff Summary`,
        c.gitDiffSummary || "(none)",
        ``,
        `## Commands Run`,
        list(c.commandsRun),
        ``,
        `## Validation Results`,
        c.validationResults || "(none)",
        ``,
        `## Known Failures`,
        list(c.knownFailures),
        ``,
        `## Important Decisions`,
        list(c.importantDecisions),
        ``,
        `## Constraints`,
        list(c.constraints),
        ``,
        `## Open Questions / Blockers`,
        list(c.openQuestions),
        ``,
        `## Next Intended Action`,
        c.nextIntendedAction || "(unknown)",
        ``,
    ].join("\n")
}

export function persistContract(
    rootDir: string,
    contract: WorkflowContract,
): { jsonPath: string; mdPath: string } {
    const outDir = join(rootDir, DIR)
    mkdirSync(outDir, { recursive: true })
    const jsonPath = join(outDir, "workflow-state.json")
    const mdPath = join(outDir, "workflow-state.md")
    writeFileSync(jsonPath, JSON.stringify(contract, null, 2), "utf8")
    writeFileSync(mdPath, renderContractMarkdown(contract), "utf8")
    return { jsonPath, mdPath }
}
