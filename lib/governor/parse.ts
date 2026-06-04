// lib/governor/parse.ts
import type { Budget } from "./types.ts"

export function parseBudget(value: Budget, limit: number): number {
    if (typeof value === "number") return value
    const match = /^(\d+(?:\.\d+)?)%$/.exec(value)
    if (!match) throw new Error(`Invalid budget value: ${value}`)
    const pct = Number(match[1])
    return Math.round((pct / 100) * limit)
}

export function resolveMaxLimit(config: {
    compress?: { maxContextLimit?: number | `${number}%` }
}): number | null {
    const raw = config?.compress?.maxContextLimit
    if (typeof raw === "number" && raw > 0) return raw
    return null
}
