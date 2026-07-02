{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.programs.gateframe-context-manager;
  json = pkgs.formats.json { };
  types = lib.types;

  package =
    if cfg.package != null then
      cfg.package
    else if pkgs ? gateframe-context-manager then
      pkgs.gateframe-context-manager
    else
      throw "programs.gateframe-context-manager.package is null and pkgs.gateframe-context-manager is missing. Add the flake overlay or set package explicitly.";

  numberOrPercent = types.oneOf [
    types.int
    types.float
    types.str
  ];

  strList = types.listOf types.str;

  defaultCommandProtectedTools = [
    "task"
    "skill"
    "todowrite"
    "todoread"
    "compress"
    "batch"
    "plan_enter"
    "plan_exit"
    "write"
    "edit"
  ];

  defaultCompressProtectedTools = [
    "task"
    "skill"
    "todowrite"
    "todoread"
  ];

  defaultIdempotentPrefixes = [
    "git status"
    "git diff"
    "git log"
    "git branch"
    "git show"
    "ls"
    "pwd"
    "cat"
    "npm test"
    "npm run test"
    "npm run typecheck"
    "npm run lint"
  ];

  dcpConfig = lib.recursiveUpdate {
    "$schema" = "file://${package}/share/gateframe-context-manager/dcp.schema.json";

    enabled = cfg.plugin.enable;
    autoUpdate = cfg.autoUpdate;
    debug = cfg.debug;
    pruneNotification = cfg.pruneNotification;
    pruneNotificationType = cfg.pruneNotificationType;
    protectedFilePatterns = cfg.protectedFilePatterns;

    commands = {
      enabled = cfg.commands.enable;
      protectedTools = cfg.commands.protectedTools;
    };

    manualMode = {
      enabled = cfg.manualMode.enable;
      automaticStrategies = cfg.manualMode.automaticStrategies;
    };

    turnProtection = {
      enabled = cfg.turnProtection.enable;
      turns = cfg.turnProtection.turns;
    };

    experimental = {
      allowSubAgents = cfg.experimental.allowSubAgents;
      customPrompts = cfg.experimental.customPrompts;
    };

    compress = {
      mode = cfg.compress.mode;
      permission = cfg.compress.permission;
      showCompression = cfg.compress.showCompression;
      summaryBuffer = cfg.compress.summaryBuffer;
      maxContextLimit = cfg.compress.maxContextLimit;
      minContextLimit = cfg.compress.minContextLimit;
      modelMaxLimits = cfg.compress.modelMaxLimits;
      modelMinLimits = cfg.compress.modelMinLimits;
      nudgeFrequency = cfg.compress.nudgeFrequency;
      iterationNudgeThreshold = cfg.compress.iterationNudgeThreshold;
      nudgeForce = cfg.compress.nudgeForce;
      protectedTools = cfg.compress.protectedTools;
      protectTags = cfg.compress.protectTags;
      protectUserMessages = cfg.compress.protectUserMessages;
    };

    fallback = {
      enabled = cfg.fallback.enable;
      strategy = cfg.fallback.strategy;
      hardThreshold = cfg.fallback.hardThreshold;
      targetAfterCompact = cfg.fallback.targetAfterCompact;
      minimumPreserveBudget = cfg.fallback.minimumPreserveBudget;
      maxCompactionAttempts = cfg.fallback.maxCompactionAttempts;
      cooldownTurns = cfg.fallback.cooldownTurns;
      minContextToAct = cfg.fallback.minContextToAct;
      notify = cfg.fallback.notify;
      debug = cfg.fallback.debug;
      customCompactionPrompt = cfg.fallback.customCompactionPrompt;
      autoResume = cfg.fallback.autoResume;
    };

    archive = {
      enabled = cfg.archive.enable;
      retentionDays = cfg.archive.retentionDays;
    };

    strategies = {
      deduplication = {
        enabled = cfg.strategies.deduplication.enable;
        protectedTools = cfg.strategies.deduplication.protectedTools;
      };

      purgeErrors = {
        enabled = cfg.strategies.purgeErrors.enable;
        turns = cfg.strategies.purgeErrors.turns;
        protectedTools = cfg.strategies.purgeErrors.protectedTools;
      };

      supersede = {
        enabled = cfg.strategies.supersede.enable;
        idempotentPrefixes = cfg.strategies.supersede.idempotentPrefixes;
      };
    };
  } cfg.extraSettings;
in
{
  options.programs.gateframe-context-manager = {
    enable = lib.mkEnableOption "Gateframe Context Manager OpenCode plugin";

    package = lib.mkOption {
      type = types.nullOr types.package;
      default = null;
      description = "Gateframe Context Manager package. Defaults to pkgs.gateframe-context-manager.";
    };

    installPackage = lib.mkOption {
      type = types.bool;
      default = true;
      description = "Install the package into home.packages.";
    };

    installPlugin = lib.mkOption {
      type = types.bool;
      default = true;
      description = "Install the OpenCode local plugin wrapper under xdg.configHome/opencode/plugins.";
    };

    manageConfig = lib.mkOption {
      type = types.bool;
      default = true;
      description = "Generate xdg.configHome/opencode/dcp.json.";
    };

    pluginFilename = lib.mkOption {
      type = types.str;
      default = "dcp-governor.js";
      description = "Filename used under the OpenCode local plugins directory.";
    };

    verifyOnActivation = lib.mkOption {
      type = types.bool;
      default = true;
      description = "Run the plugin import/export check during Home Manager activation.";
    };

    plugin.enable = lib.mkOption {
      type = types.bool;
      default = true;
      description = "Value rendered as the plugin config key `enabled`. This is separate from the Home Manager module enable flag.";
    };

    autoUpdate = lib.mkOption {
      type = types.bool;
      default = false;
      description = "Allow the plugin to self-update. Default is false because Nix owns updates.";
    };

    debug = lib.mkOption {
      type = types.bool;
      default = false;
      description = "Enable plugin debug logging.";
    };

    pruneNotification = lib.mkOption {
      type = types.enum [
        "off"
        "minimal"
        "detailed"
      ];
      default = "detailed";
      description = "Notification verbosity for pruning/compression events.";
    };

    pruneNotificationType = lib.mkOption {
      type = types.enum [
        "chat"
        "toast"
      ];
      default = "chat";
      description = "Where pruning/compression notifications are shown.";
    };

    protectedFilePatterns = lib.mkOption {
      type = strList;
      default = [ ];
      description = "Glob-like file patterns protected from pruning/compression where supported by the plugin.";
    };

    commands = {
      enable = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Enable /dcp slash commands.";
      };

      protectedTools = lib.mkOption {
        type = strList;
        default = defaultCommandProtectedTools;
        description = "Tool names or wildcard patterns protected from command-driven pruning.";
      };
    };

    manualMode = {
      enable = lib.mkOption {
        type = types.bool;
        default = false;
        description = "Start new sessions with manual mode enabled.";
      };

      automaticStrategies = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Keep automatic strategies running while manual mode is enabled.";
      };
    };

    turnProtection = {
      enable = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Protect recent tool outputs from pruning.";
      };

      turns = lib.mkOption {
        type = types.ints.positive;
        default = 2;
        description = "Number of recent turns to protect from pruning.";
      };
    };

    experimental = {
      allowSubAgents = lib.mkOption {
        type = types.bool;
        default = false;
        description = "Allow context-manager processing in subagent sessions.";
      };

      customPrompts = lib.mkOption {
        type = types.bool;
        default = false;
        description = "Enable user-editable prompt overrides under dcp-prompts directories.";
      };
    };

    compress = {
      mode = lib.mkOption {
        type = types.enum [
          "range"
          "message"
        ];
        default = "range";
        description = "Compression mode.";
      };

      permission = lib.mkOption {
        type = types.enum [
          "ask"
          "allow"
          "deny"
        ];
        default = "allow";
        description = "Permission mode for the compress tool.";
      };

      showCompression = lib.mkOption {
        type = types.bool;
        default = false;
        description = "Show compression summaries in notifications.";
      };

      summaryBuffer = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Let active summary tokens extend the effective maxContextLimit used for nudges.";
      };

      maxContextLimit = lib.mkOption {
        type = numberOrPercent;
        default = "70%";
        description = "Soft upper compression-nudge threshold as tokens or percentage string.";
      };

      minContextLimit = lib.mkOption {
        type = numberOrPercent;
        default = "45%";
        description = "Soft lower compression-reminder threshold as tokens or percentage string.";
      };

      modelMaxLimits = lib.mkOption {
        type = types.attrsOf numberOrPercent;
        default = { };
        description = "Per-model override for maxContextLimit, keyed by exact provider/model ID.";
      };

      modelMinLimits = lib.mkOption {
        type = types.attrsOf numberOrPercent;
        default = { };
        description = "Per-model override for minContextLimit, keyed by exact provider/model ID.";
      };

      nudgeFrequency = lib.mkOption {
        type = types.ints.positive;
        default = 5;
        description = "How often the context-limit nudge fires above maxContextLimit.";
      };

      iterationNudgeThreshold = lib.mkOption {
        type = types.ints.positive;
        default = 15;
        description = "Messages after a user message before adding iteration compression reminders.";
      };

      nudgeForce = lib.mkOption {
        type = types.enum [
          "strong"
          "soft"
        ];
        default = "soft";
        description = "Compression nudge strength.";
      };

      protectedTools = lib.mkOption {
        type = strList;
        default = defaultCompressProtectedTools;
        description = "Tool names or wildcard patterns appended to compression summaries instead of being lost.";
      };

      protectTags = lib.mkOption {
        type = types.bool;
        default = false;
        description = "Preserve content wrapped in <protect>...</protect> during compression.";
      };

      protectUserMessages = lib.mkOption {
        type = types.bool;
        default = false;
        description = "Protect user messages from compression.";
      };
    };

    fallback = {
      enable = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Enable the emergency context governor fallback.";
      };

      strategy = lib.mkOption {
        type = types.enum [ "compact" ];
        default = "compact";
        description = "Fallback reclaim strategy. The plugin currently supports native compaction only.";
      };

      hardThreshold = lib.mkOption {
        type = numberOrPercent;
        default = "85%";
        description = "Context size that triggers emergency compaction.";
      };

      targetAfterCompact = lib.mkOption {
        type = numberOrPercent;
        default = "55%";
        description = "Target context size after emergency compaction.";
      };

      minimumPreserveBudget = lib.mkOption {
        type = numberOrPercent;
        default = "25%";
        description = "Minimum context that must be preserved by compaction.";
      };

      maxCompactionAttempts = lib.mkOption {
        type = types.ints.unsigned;
        default = 2;
        description = "Maximum governor-initiated compactions per session. Zero disables the cap.";
      };

      cooldownTurns = lib.mkOption {
        type = types.ints.unsigned;
        default = 4;
        description = "Turns to wait after compaction before the governor may act again.";
      };

      minContextToAct = lib.mkOption {
        type = numberOrPercent;
        default = "60%";
        description = "Do not compact below this context size.";
      };

      notify = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Show a notification when the governor compacts.";
      };

      debug = lib.mkOption {
        type = types.bool;
        default = false;
        description = "Enable verbose governor logging.";
      };

      customCompactionPrompt = lib.mkOption {
        type = types.nullOr types.str;
        default = null;
        description = "Custom prompt prepended to the native compaction request.";
      };

      autoResume = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Automatically dispatch a continuation turn after emergency compaction.";
      };
    };

    archive = {
      enable = lib.mkOption {
        type = types.bool;
        default = true;
        description = "Archive pruned tool outputs and register the recall tool.";
      };

      retentionDays = lib.mkOption {
        type = types.ints.positive;
        default = 30;
        description = "Days to retain archived outputs before vacuuming.";
      };
    };

    strategies = {
      deduplication = {
        enable = lib.mkOption {
          type = types.bool;
          default = true;
          description = "Enable duplicate tool-output pruning.";
        };

        protectedTools = lib.mkOption {
          type = strList;
          default = [ ];
          description = "Tool names or wildcard patterns excluded from deduplication.";
        };
      };

      purgeErrors = {
        enable = lib.mkOption {
          type = types.bool;
          default = true;
          description = "Enable pruning of old errored tool inputs.";
        };

        turns = lib.mkOption {
          type = types.ints.positive;
          default = 4;
          description = "Turns after which errored tool inputs are eligible for pruning.";
        };

        protectedTools = lib.mkOption {
          type = strList;
          default = [ ];
          description = "Tool names or wildcard patterns excluded from error purging.";
        };
      };

      supersede = {
        enable = lib.mkOption {
          type = types.bool;
          default = true;
          description = "Enable pruning of tool outputs superseded by newer equivalent results.";
        };

        idempotentPrefixes = lib.mkOption {
          type = strList;
          default = defaultIdempotentPrefixes;
          description = "Bash command prefixes considered idempotent for supersede pruning.";
        };
      };
    };

    extraSettings = lib.mkOption {
      type = json.type;
      default = { };
      description = "Raw dcp.json settings recursively merged over the typed module output. Use only for future plugin keys not yet represented by this module.";
    };
  };

  config = lib.mkIf cfg.enable {
    home.packages = lib.optional cfg.installPackage package;

    assertions = [
      {
        assertion = !(cfg.verifyOnActivation && !cfg.installPlugin);
        message = "programs.gateframe-context-manager.verifyOnActivation requires installPlugin = true.";
      }
    ];

    xdg.configFile."opencode/plugins/${cfg.pluginFilename}" = lib.mkIf cfg.installPlugin {
      source = "${package}/share/opencode/plugins/dcp-governor.js";
      force = true;
    };

    xdg.configFile."opencode/dcp.json" = lib.mkIf cfg.manageConfig {
      source = json.generate "dcp.json" dcpConfig;
      force = true;
    };

    home.activation.gateframeContextManagerCheck = lib.mkIf (cfg.installPlugin && cfg.verifyOnActivation) (
      lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        $DRY_RUN_CMD ${package}/bin/opencode-dcp-governor-check
      ''
    );
  };
}
