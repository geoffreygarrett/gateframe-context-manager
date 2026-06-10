// lib/governor/derive.ts
// Heuristic (zero-LLM) derivation of Workflow Continuation Contract fields
// from the in-memory message history. Best-effort: fields that cannot be
// derived are simply omitted so captureContract falls back to its
// "(unknown ...)" placeholders, which validateResume now skips.

export interface DerivedContractFields {
    objective?: string
    currentStep?: string
    nextIntendedAction?: string
}

interface MessageLike {
    info?: { role?: string }
    parts?: any[]
}

const MAX_FIELD_LENGTH = 200

function truncate(text: string): string {
    const clean = text.trim().replace(/\s+/g, " ")
    return clean.length > MAX_FIELD_LENGTH ? clean.slice(0, MAX_FIELD_LENGTH) + "..." : clean
}

function textOf(msg: MessageLike): string {
    const parts = Array.isArray(msg.parts) ? msg.parts : []
    return parts
        .filter((p) => p?.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join("\n")
        .trim()
}

function toolNamesOf(msg: MessageLike): string[] {
    const parts = Array.isArray(msg.parts) ? msg.parts : []
    return parts.filter((p) => p?.type === "tool" && typeof p.tool === "string").map((p) => p.tool)
}

/** A user message counts as "substantive" when it is a real instruction:
 *  longer than a continue-nudge and not a slash command. */
function isSubstantiveUserText(text: string): boolean {
    if (text.length <= 10) return false
    if (text.startsWith("/")) return false
    return true
}

function deriveObjective(messages: MessageLike[]): string | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i]
        if (msg.info?.role !== "user") continue
        const text = textOf(msg)
        if (isSubstantiveUserText(text)) return truncate(text)
    }
    return undefined
}

function deriveCurrentStep(messages: MessageLike[]): string | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i]
        if (msg.info?.role !== "assistant") continue
        const text = textOf(msg)
        const tools = toolNamesOf(msg)
        if (!text && tools.length === 0) continue
        const pieces: string[] = []
        if (text) pieces.push(truncate(text))
        if (tools.length > 0) pieces.push(`(tools: ${[...new Set(tools)].join(", ")})`)
        return pieces.join(" ")
    }
    return undefined
}

function deriveNextActionFromTodos(messages: MessageLike[]): string | undefined {
    // Find the most recent todowrite call and take the first in_progress
    // (preferred) or pending item.
    for (let i = messages.length - 1; i >= 0; i--) {
        const parts = Array.isArray(messages[i].parts) ? messages[i].parts! : []
        for (let j = parts.length - 1; j >= 0; j--) {
            const p = parts[j]
            if (p?.type !== "tool" || p.tool !== "todowrite") continue
            const todos = p.state?.input?.todos
            if (!Array.isArray(todos)) continue
            const inProgress = todos.find((t: any) => t?.status === "in_progress")
            if (inProgress?.content) return truncate(String(inProgress.content))
            const pending = todos.find((t: any) => t?.status === "pending")
            if (pending?.content) return truncate(String(pending.content))
            return undefined
        }
    }
    return undefined
}

function deriveNextActionFromAssistantText(messages: MessageLike[]): string | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i]
        if (msg.info?.role !== "assistant") continue
        const text = textOf(msg)
        if (!text) continue
        // Last sentence-ish fragment of the trailing assistant message.
        const sentences = text
            .split(/(?<=[.!?])\s+|\n+/)
            .map((s) => s.trim())
            .filter((s) => s.length > 10)
        const last = sentences[sentences.length - 1]
        return last ? truncate(last) : undefined
    }
    return undefined
}

export function deriveContractFields(messages: MessageLike[]): DerivedContractFields {
    if (!Array.isArray(messages) || messages.length === 0) return {}
    const fields: DerivedContractFields = {}

    const objective = deriveObjective(messages)
    if (objective) fields.objective = objective

    const currentStep = deriveCurrentStep(messages)
    if (currentStep) fields.currentStep = currentStep

    const nextAction =
        deriveNextActionFromTodos(messages) ?? deriveNextActionFromAssistantText(messages)
    if (nextAction) fields.nextIntendedAction = nextAction

    return fields
}
