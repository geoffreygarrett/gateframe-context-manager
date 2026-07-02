import { readFileSync } from "node:fs"
import type { SessionState, WithParts } from "./state"
import type { Logger } from "./logger"
import type { PluginConfig } from "./config"
import {
    runGovernor,
    measureRenderedTokens,
    validateResume,
    resolveMaxLimit,
    parseBudget,
    deriveContractFields,
} from "./governor/index"
import { armResume, tryDispatchResume } from "./governor/resume-dispatch"
import { captureContract, persistContract } from "./governor/contract"
import type { WorkflowContract } from "./governor/types"
import { getCurrentParams } from "./token-utils"
import { assignMessageRefs } from "./message-ids"
import {
    buildPriorityMap,
    buildToolIdList,
    injectCompressNudges,
    injectExtendedSubAgentResults,
    injectMessageIds,
    prune,
    stripHallucinations,
    stripHallucinationsFromString,
    stripStaleMetadata,
    syncCompressionBlocks,
} from "./messages"
import { renderSystemPrompt, type PromptStore } from "./prompts"
import { buildProtectedToolsExtension } from "./prompts/extensions/system"
import {
    applyPendingCompressionDurations,
    buildCompressionTimingKey,
    consumeCompressionStart,
    resolveCompressionDuration,
} from "./compress/timing"
import { filterMessages, filterMessagesInPlace } from "./messages/shape"
import {
    applyPendingManualTrigger,
    handleContextCommand,
    handleDecompressCommand,
    handleFallbackResumeCommand,
    handleFallbackStatsCommand,
    handleGovernorLogCommand,
    handleHelpCommand,
    handleManualToggleCommand,
    handleManualTriggerCommand,
    handleRecompressCommand,
    handleStatsCommand,
    handleSweepCommand,
} from "./commands"
import { type HostPermissionSnapshot } from "./host-permissions"
import { compressPermission, syncCompressPermissionState } from "./compress-permission"
import { checkSession, ensureSessionInitialized, saveSessionState, syncToolCache } from "./state"
import { cacheSystemPromptTokens } from "./ui/utils"
import { createArchive } from "./archive/index"

const INTERNAL_AGENT_SIGNATURES = [
    "You are a title generator",
    "You are a helpful AI assistant tasked with summarizing conversations",
    "You are an anchored context summarization assistant for coding sessions",
    "Summarize what was done in this conversation",
]

export function createSystemPromptHandler(
    state: SessionState,
    logger: Logger,
    config: PluginConfig,
    prompts: PromptStore,
) {
    return async (
        input: { sessionID?: string; model: { limit: { context: number } } },
        output: { system: string[] },
    ) => {
        if (input.model?.limit?.context) {
            state.modelContextLimit = input.model.limit.context
            logger.debug("Cached model context limit", { limit: state.modelContextLimit })
        }

        if (state.isSubAgent && !config.experimental.allowSubAgents) {
            return
        }

        const systemText = output.system.join("\n")
        if (INTERNAL_AGENT_SIGNATURES.some((sig) => systemText.includes(sig))) {
            logger.info("Skipping DCP system prompt injection for internal agent")
            return
        }

        const effectivePermission =
            input.sessionID && state.sessionId === input.sessionID
                ? compressPermission(state, config)
                : config.compress.permission

        if (effectivePermission === "deny") {
            return
        }

        prompts.reload()
        const runtimePrompts = prompts.getRuntimePrompts()
        const newPrompt = renderSystemPrompt(
            runtimePrompts,
            buildProtectedToolsExtension(config.compress.protectedTools),
            !!state.manualMode,
            state.isSubAgent && config.experimental.allowSubAgents,
        )
        if (output.system.length > 0) {
            output.system[output.system.length - 1] += "\n\n" + newPrompt
        } else {
            output.system.push(newPrompt)
        }
    }
}

function extractMessageText(msg: WithParts): string {
    const parts = Array.isArray(msg.parts) ? msg.parts : []
    const texts: string[] = []
    for (const part of parts) {
        if (part.type === "text") texts.push(part.text)
    }
    return texts.join("\n")
}

/**
 * Lazily opens the lossless archive on first use (and vacuums old rows once).
 * Failures are non-fatal: prune falls back to the plain replacement constant.
 */
async function ensureArchive(
    state: SessionState,
    logger: Logger,
    config: PluginConfig,
    directory: string,
): Promise<void> {
    if (state.archive !== null || config.archive?.enabled !== true) return
    const retentionDays = config.archive.retentionDays ?? 7
    try {
        state.archive = await createArchive({
            rootDir: directory,
            enabled: true,
            retentionDays,
        })
        try {
            state.archive.vacuumArchive(retentionDays)
        } catch {
            /* vacuum is best-effort */
        }
    } catch (e) {
        logger.warn("[archive] failed to open archive db; recall stubs disabled", e)
        // Leave a disabled handle so we don't retry on every transform.
        state.archive = {
            enabled: false,
            archiveContent: () => null,
            getArchived: () => {
                throw new Error("archive unavailable")
            },
            searchArchive: () => [],
            vacuumArchive: () => {},
            close: () => {},
        }
    }
}

export function createChatMessageTransformHandler(
    client: any,
    state: SessionState,
    logger: Logger,
    config: PluginConfig,
    prompts: PromptStore,
    hostPermissions: HostPermissionSnapshot,
    directory: string,
) {
    return async (input: {}, output: { messages: WithParts[] }) => {
        const receivedMessages = Array.isArray(output.messages) ? output.messages.length : 0
        const messages = filterMessagesInPlace(output.messages)
        if (messages.length !== receivedMessages) {
            logger.warn("Skipping messages with unexpected shape during chat transform", {
                received: receivedMessages,
                usable: messages.length,
            })
        }

        await checkSession(client, state, logger, output.messages, config.manualMode.enabled)

        await ensureArchive(state, logger, config, directory)

        const currentParams = getCurrentParams(state, output.messages, logger)
        if (currentParams.providerId && currentParams.modelId) {
            state.governor.lastDispatchParams = {
                providerId: currentParams.providerId,
                modelId: currentParams.modelId,
            }
        }

        try {
            const derived = deriveContractFields(output.messages)
            if (Object.keys(derived).length > 0) {
                state.governor.lastDerivedFields = derived
            }
        } catch {
            /* derivation is best-effort */
        }

        if (state.governor.pendingCompaction && state.sessionId) {
            try {
                const after = measureRenderedTokens(state, output.messages)
                if (state.governor.lastReclaim) state.governor.lastReclaim.afterTokens = after
                const summaryText = output.messages.map((m) => extractMessageText(m)).join("\n")
                if (state.governor.lastContractPath) {
                    const contract = JSON.parse(
                        readFileSync(state.governor.lastContractPath, "utf8"),
                    )
                    const result = validateResume(contract, summaryText)
                    state.governor.lastResumeValidationPassed = result.passed
                    state.governor.lastContinuityConfidence = result.confidence
                    if (!result.passed && config.fallback.notify) {
                        try {
                            await client.tui.showToast({
                                body: {
                                    message:
                                        "DCP fallback: workflow continuity confidence is low. Run /dcp fallback resume to inspect.",
                                    variant: "warning",
                                },
                            })
                        } catch {
                            /* toast failure is non-fatal */
                        }
                    }

                    // NOTE: Resume is NOT dispatched here. This reconciliation
                    // block runs during the session.summarize()-induced re-render,
                    // which fires BEFORE compaction is committed. Dispatching here
                    // would resume against un-compacted context and consume the
                    // one-shot pendingResumeDispatch guard, no-op'ing the real
                    // resume. Resume is dispatched solely from the authoritative
                    // session.compacted event handler (see createEventHandler).
                }

                const before = state.governor.lastReclaim?.beforeTokens ?? 0
                if (config.fallback.notify) {
                    try {
                        await client.tui.showToast({
                            body: {
                                message: `DCP fallback compacted context: ${Math.round(before / 1000)}k -> ${Math.round(after / 1000)}k`,
                                variant: "info",
                            },
                        })
                    } catch {
                        /* toast failure is non-fatal */
                    }
                }

                // Target-based rule: if compaction left us still above the hard
                // threshold, warn and continue safely (no repeated compaction).
                const maxLimit = resolveMaxLimit(config)
                if (maxLimit !== null) {
                    const hardThresholdTokens = parseBudget(config.fallback.hardThreshold, maxLimit)
                    if (after >= hardThresholdTokens && config.fallback.notify) {
                        try {
                            await client.tui.showToast({
                                body: {
                                    message:
                                        "DCP fallback compacted but context is still above the hard threshold; continuing safely.",
                                    variant: "warning",
                                },
                            })
                        } catch {
                            /* toast failure is non-fatal */
                        }
                    }
                }
            } catch (e) {
                logger.error("[governor] post-compaction reconciliation failed", e)
            } finally {
                state.governor.pendingCompaction = false
            }
        }

        syncCompressPermissionState(state, config, hostPermissions, output.messages)

        if (state.isSubAgent && !config.experimental.allowSubAgents) {
            return
        }

        stripHallucinations(output.messages)
        cacheSystemPromptTokens(state, output.messages)
        assignMessageRefs(state, output.messages)
        syncCompressionBlocks(state, logger, output.messages)
        syncToolCache(state, config, logger, output.messages)
        buildToolIdList(state, output.messages)
        prune(state, logger, config, output.messages)
        await injectExtendedSubAgentResults(
            client,
            state,
            logger,
            output.messages,
            config.experimental.allowSubAgents,
        )
        const compressionPriorities = buildPriorityMap(config, state, output.messages)
        prompts.reload()
        injectCompressNudges(
            state,
            config,
            logger,
            output.messages,
            prompts.getRuntimePrompts(),
            compressionPriorities,
        )
        injectMessageIds(state, config, output.messages, compressionPriorities)
        applyPendingManualTrigger(state, output.messages, logger)
        stripStaleMetadata(output.messages)

        if (state.sessionId) {
            await logger.saveContext(state.sessionId, output.messages)
        }

        if (state.sessionId) {
            await runGovernor({
                client,
                config,
                state,
                logger,
                messages: output.messages,
                rootDir: directory,
                notify: async (message: string) => {
                    try {
                        await client.tui.showToast({ body: { message, variant: "info" } })
                    } catch {
                        /* toast failure is non-fatal */
                    }
                },
            })
        }
    }
}

export function createCommandExecuteHandler(
    client: any,
    state: SessionState,
    logger: Logger,
    config: PluginConfig,
    workingDirectory: string,
    hostPermissions: HostPermissionSnapshot,
) {
    function markDcpCommandHandled(output: { parts: any[] }): void {
        // Clear command output parts so OpenCode won't forward the /dcp message to the model.
        output.parts.length = 0
    }

    return async (
        input: { command: string; sessionID: string; arguments: string },
        output: { parts: any[] },
    ) => {
        if (!config.commands.enabled) {
            return
        }

        if (input.command === "dcp") {
            const messagesResponse = await client.session.messages({
                path: { id: input.sessionID },
            })
            const messages = filterMessages(messagesResponse.data || messagesResponse)

            await ensureSessionInitialized(
                client,
                state,
                input.sessionID,
                logger,
                messages,
                config.manualMode.enabled,
            )

            syncCompressPermissionState(state, config, hostPermissions, messages)

            const effectivePermission = compressPermission(state, config)
            if (effectivePermission === "deny") {
                return
            }

            const args = (input.arguments || "").trim().split(/\s+/).filter(Boolean)
            const subcommand = args[0]?.toLowerCase() || ""
            const subArgs = args.slice(1)

            const commandCtx = {
                client,
                state,
                config,
                logger,
                sessionId: input.sessionID,
                messages,
            }

            if (subcommand === "context") {
                await handleContextCommand(commandCtx)
                markDcpCommandHandled(output)
                return
            }

            if (subcommand === "stats") {
                await handleStatsCommand(commandCtx)
                markDcpCommandHandled(output)
                return
            }

            if (subcommand === "fallback") {
                if (subArgs[0]?.toLowerCase() === "resume") {
                    await handleFallbackResumeCommand(commandCtx)
                    markDcpCommandHandled(output)
                    return
                }
                if (subArgs[0]?.toLowerCase() === "log") {
                    await handleGovernorLogCommand(commandCtx)
                    markDcpCommandHandled(output)
                    return
                }
                await handleFallbackStatsCommand(commandCtx)
                markDcpCommandHandled(output)
                return
            }

            if (subcommand === "governor") {
                if (subArgs[0]?.toLowerCase() === "log") {
                    await handleGovernorLogCommand(commandCtx)
                    markDcpCommandHandled(output)
                    return
                }
                await handleFallbackStatsCommand(commandCtx)
                markDcpCommandHandled(output)
                return
            }

            if (subcommand === "sweep") {
                await handleSweepCommand({
                    ...commandCtx,
                    args: subArgs,
                    workingDirectory,
                })
                markDcpCommandHandled(output)
                return
            }

            if (subcommand === "manual") {
                await handleManualToggleCommand(commandCtx, subArgs[0]?.toLowerCase())
                markDcpCommandHandled(output)
                return
            }

            if (subcommand === "compress") {
                const userFocus = subArgs.join(" ").trim()
                const prompt = await handleManualTriggerCommand(commandCtx, "compress", userFocus)
                if (!prompt) {
                    markDcpCommandHandled(output)
                    return
                }

                state.manualMode = "compress-pending"
                state.pendingManualTrigger = {
                    sessionId: input.sessionID,
                    prompt,
                }
                const rawArgs = (input.arguments || "").trim()
                output.parts.length = 0
                output.parts.push({
                    type: "text",
                    text: rawArgs ? `/dcp ${rawArgs}` : `/dcp ${subcommand}`,
                })
                return
            }

            if (subcommand === "decompress") {
                await handleDecompressCommand({
                    ...commandCtx,
                    args: subArgs,
                })
                markDcpCommandHandled(output)
                return
            }

            if (subcommand === "recompress") {
                await handleRecompressCommand({
                    ...commandCtx,
                    args: subArgs,
                })
                markDcpCommandHandled(output)
                return
            }

            await handleHelpCommand(commandCtx)
            markDcpCommandHandled(output)
            return
        }
    }
}

export function createTextCompleteHandler() {
    return async (
        _input: { sessionID: string; messageID: string; partID: string },
        output: { text: string },
    ) => {
        output.text = stripHallucinationsFromString(output.text)
    }
}

export function createEventHandler(
    state: SessionState,
    logger: Logger,
    client: any,
    config: PluginConfig,
    directory: string,
) {
    return async (input: { event: any }) => {
        const eventTime =
            typeof input.event?.time === "number" && Number.isFinite(input.event.time)
                ? input.event.time
                : typeof input.event?.properties?.time === "number" &&
                    Number.isFinite(input.event.properties.time)
                  ? input.event.properties.time
                  : undefined

        if (input.event.type === "session.compacted") {
            if (!config.fallback?.enabled || !config.fallback?.autoResume) return
            // Only handle compactions of OUR session; subagent/other-session
            // compactions must not arm (or steal) this session's resume.
            const compactedSessionID = input.event.properties?.sessionID
            if (!state.sessionId || compactedSessionID !== state.sessionId) return
            try {
                const lastContractPath = state.governor.lastContractPath
                let contract: WorkflowContract
                if (lastContractPath) {
                    contract = JSON.parse(readFileSync(lastContractPath, "utf8"))
                } else {
                    contract = captureContract({
                        sessionId: state.sessionId,
                        rootDir: directory,
                        derived: state.governor.lastDerivedFields ?? {},
                    })
                    persistContract(directory, contract)
                }
                // Arm only: session.compacted fires while the session is still
                // busy (compaction call stack unwinding). Dispatching here races
                // and strands the prompt. The dispatch happens on session.idle.
                armResume({
                    client,
                    state,
                    logger,
                    config,
                    contract,
                    params: state.governor.lastDispatchParams,
                    sessionID: compactedSessionID,
                })
            } catch (err) {
                logger.error("session.compacted resume arming failed", err)
            }
            return
        }

        if (input.event.type === "session.idle") {
            if (!state.governor.resumeArmed) return
            const idleSessionID = input.event.properties?.sessionID
            if (!idleSessionID || idleSessionID !== state.governor.armedSessionID) return
            try {
                tryDispatchResume({
                    client,
                    state,
                    logger,
                    config,
                    contract: state.governor.armedContract as WorkflowContract,
                    params: state.governor.lastDispatchParams,
                })
            } catch (err) {
                logger.error("session.idle resume dispatch failed", err)
            }
            return
        }

        if (input.event.type !== "message.part.updated") {
            return
        }

        const part = input.event.properties?.part
        if (part?.type !== "tool" || part.tool !== "compress") {
            return
        }

        if (part.state.status === "pending") {
            if (typeof part.callID !== "string" || typeof part.messageID !== "string") {
                return
            }

            const startedAt = eventTime ?? Date.now()
            const key = buildCompressionTimingKey(part.messageID, part.callID)
            if (state.compressionTiming.startsByCallId.has(key)) {
                return
            }
            state.compressionTiming.startsByCallId.set(key, startedAt)
            logger.debug("Recorded compression start", {
                messageID: part.messageID,
                callID: part.callID,
                startedAt,
            })
            return
        }

        if (part.state.status === "completed") {
            if (typeof part.callID !== "string" || typeof part.messageID !== "string") {
                return
            }

            const key = buildCompressionTimingKey(part.messageID, part.callID)
            const start = consumeCompressionStart(state, part.messageID, part.callID)
            const durationMs = resolveCompressionDuration(start, eventTime, part.state.time)
            if (typeof durationMs !== "number") {
                return
            }

            state.compressionTiming.pendingByCallId.set(key, {
                messageId: part.messageID,
                callId: part.callID,
                durationMs,
            })

            const updates = applyPendingCompressionDurations(state)
            if (updates === 0) {
                return
            }

            await saveSessionState(state, logger)

            logger.info("Attached compression time to blocks", {
                messageID: part.messageID,
                callID: part.callID,
                blocks: updates,
                durationMs,
            })
            return
        }

        if (part.state.status === "running") {
            return
        }

        if (typeof part.callID === "string" && typeof part.messageID === "string") {
            state.compressionTiming.startsByCallId.delete(
                buildCompressionTimingKey(part.messageID, part.callID),
            )
        }
    }
}
