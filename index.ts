import type { Plugin } from "@opencode-ai/plugin"
import { getConfig } from "./lib/config"
import { buildCompactionInstructions } from "./lib/governor/compaction-context"
import { createCompressMessageTool, createCompressRangeTool } from "./lib/compress"
import { createRecallTool, shouldRegisterRecall } from "./lib/recall"
import { shouldSuppressNativeAutocontinue } from "./lib/governor/resume-dispatch"
import {
    compressDisabledByOpencode,
    hasExplicitToolPermission,
    type HostPermissionSnapshot,
} from "./lib/host-permissions"
import { Logger } from "./lib/logger"
import { createSessionState } from "./lib/state"
import { PromptStore } from "./lib/prompts/store"
import {
    createChatMessageTransformHandler,
    createCommandExecuteHandler,
    createEventHandler,
    createSystemPromptHandler,
    createTextCompleteHandler,
} from "./lib/hooks"
import { configureClientAuth, isSecureMode } from "./lib/auth"
import { startAutoUpdate } from "./lib/update"

const server: Plugin = (async (ctx) => {
    const config = getConfig(ctx)

    if (!config.enabled) {
        return {}
    }

    const logger = new Logger(config.debug || config.fallback.debug)
    const state = createSessionState()
    const prompts = new PromptStore(logger, ctx.directory, config.experimental.customPrompts)
    const hostPermissions: HostPermissionSnapshot = {
        global: undefined,
        agents: {},
    }

    if (isSecureMode()) {
        configureClientAuth(ctx.client)
        // logger.info("Secure mode detected, configured client authentication")
    }

    logger.info("DCP initialized", {
        strategies: config.strategies,
    })

    startAutoUpdate(ctx, config.autoUpdate)

    const compressToolContext = {
        client: ctx.client,
        state,
        logger,
        config,
        prompts,
    }

    return {
        "experimental.chat.system.transform": createSystemPromptHandler(
            state,
            logger,
            config,
            prompts,
        ),
        "experimental.chat.messages.transform": createChatMessageTransformHandler(
            ctx.client,
            state,
            logger,
            config,
            prompts,
            hostPermissions,
            ctx.directory,
        ) as any,
        "experimental.text.complete": createTextCompleteHandler(),
        "experimental.session.compacting": async (
            input: { sessionID: string },
            output: { context: string[]; prompt?: string },
        ) => {
            try {
                const instructions = buildCompactionInstructions({
                    fallbackEnabled: config.fallback.enabled,
                    lastContractPath: state.governor.lastContractPath,
                    sessionId: input.sessionID ?? state.sessionId ?? "unknown",
                    rootDir: ctx.directory,
                    derived: state.governor.lastDerivedFields ?? {},
                })
                if (!instructions) return
                // A native compaction with workflow instructions is proceeding;
                // arm exactly one resume dispatch for the post-compaction event.
                state.governor.pendingResumeDispatch = false
                if (config.fallback.customCompactionPrompt) {
                    output.prompt = config.fallback.customCompactionPrompt + "\n\n" + instructions
                } else {
                    output.context.push(instructions)
                }
            } catch (e) {
                logger.error("[governor] compacting hook failed (using default prompt)", e)
            }
        },
        // When this plugin will itself dispatch the post-compaction resume
        // (fallback.enabled && fallback.autoResume), suppress opencode's native
        // auto-continue so the session is resumed exactly once, via the plugin's
        // authoritative path carrying the full Workflow Continuation Contract.
        // If autoResume is off (or fallback disabled), the hook is NOT registered,
        // leaving native auto-continue ON so the session is never stranded. The
        // hook type does not exist in older SDKs, so it is registered via a cast.
        ...((shouldSuppressNativeAutocontinue(config) && {
            "experimental.compaction.autocontinue": async (
                _input: unknown,
                output: { enabled: boolean },
            ) => {
                output.enabled = false
            },
        }) as {}),
        "command.execute.before": createCommandExecuteHandler(
            ctx.client,
            state,
            logger,
            config,
            ctx.directory,
            hostPermissions,
        ),
        event: createEventHandler(state, logger, ctx.client, config, ctx.directory),
        tool: {
            ...(config.compress.permission !== "deny" && {
                compress:
                    config.compress.mode === "message"
                        ? createCompressMessageTool(compressToolContext)
                        : createCompressRangeTool(compressToolContext),
            }),
            ...(shouldRegisterRecall(config) && {
                recall: createRecallTool({
                    state,
                    logger,
                    config,
                    directory: ctx.directory,
                }),
            }),
        },
        config: async (opencodeConfig) => {
            if (
                config.compress.permission !== "deny" &&
                compressDisabledByOpencode(opencodeConfig.permission)
            ) {
                config.compress.permission = "deny"
            }

            if (config.commands.enabled && config.compress.permission !== "deny") {
                opencodeConfig.command ??= {}
                opencodeConfig.command["dcp"] = {
                    template: "",
                    description: "Show available DCP commands",
                }
            }

            const toolsToAdd: string[] = []
            if (config.compress.permission !== "deny" && !config.experimental.allowSubAgents) {
                toolsToAdd.push("compress")
            }
            if (shouldRegisterRecall(config) && !config.experimental.allowSubAgents) {
                toolsToAdd.push("recall")
            }

            if (toolsToAdd.length > 0) {
                const existingPrimaryTools = opencodeConfig.experimental?.primary_tools ?? []
                opencodeConfig.experimental = {
                    ...opencodeConfig.experimental,
                    primary_tools: [...existingPrimaryTools, ...toolsToAdd],
                }
            }

            if (!hasExplicitToolPermission(opencodeConfig.permission, "compress")) {
                const permission = opencodeConfig.permission ?? {}
                opencodeConfig.permission = {
                    ...permission,
                    compress: config.compress.permission,
                } as typeof permission
            }

            hostPermissions.global = opencodeConfig.permission
            hostPermissions.agents = Object.fromEntries(
                Object.entries(opencodeConfig.agent ?? {}).map(([name, agent]) => [
                    name,
                    agent?.permission,
                ]),
            )
        },
    }
}) satisfies Plugin

export default server
