jest.mock("nanoid", () => ({ nanoid: () => "test-id" }));
jest.mock("../app/client/api", () => ({
  getHeaders: () => ({}),
  getClientApi: jest.fn(),
  ClientApi: jest.fn(),
}));

import { prepareOpenAIResponsesRequest } from "../app/client/platforms/openai-responses-builder";
import {
  applyOpenAIResponsesModelConstraints,
  applyOpenAIResponsesContextOnModelChange,
  resolveOpenAIConfig,
} from "../app/utils/openai-responses";
import { resolveOpenAIContextBudget } from "../app/utils/context-budget";
import { ServiceProvider } from "../app/constant";
import { applyPublicAppConfig, useAccessStore } from "../app/store/access";
import { useChatStore } from "../app/store/chat";
import {
  DEFAULT_CONFIG,
  type ModelConfig,
  type ModelConfigMeta,
  useAppConfig,
} from "../app/store/config";
import type { PublicAppConfig } from "../app/utils/public-app-config";

function publicConfig(): PublicAppConfig {
  return {
    schemaVersion: 1,
    configVersion: "gpt6-migration",
    configHash: "gpt6-migration-hash",
    updatedAt: "2026-09-23T00:00:00.000Z",
    defaults: {
      model: "gpt-6-luna",
      providerName: ServiceProvider.OpenAI,
      reasoningEffort: "xhigh",
      reasoningMode: "standard",
      reasoningContext: "auto",
      inputImageDetail: "high",
      promptCacheMode: "explicit",
      promptCacheKey: "",
      temperature: 1,
      textVerbosity: "medium",
      store: false,
    },
    forced: { baseUrlLocked: true, apiKeyLocked: true },
    allowedModels: ["gpt-6-luna@OpenAI", "gpt-image-2.5-flare@OpenAI"],
    lockedFields: [
      "customModels",
      "baseUrl",
      "apiKey",
      "temperature",
      "textVerbosity",
      "reasoningMode",
      "reasoningContext",
      "inputImageDetail",
      "promptCacheMode",
      "promptCacheKey",
    ],
    reasoningEffortDefaults: {
      default: "medium",
      models: { "gpt-6-luna": "xhigh" },
    },
    reasoningEffortAllowlist: {
      default: ["low", "medium"],
      models: {
        "gpt-6-sol": ["low", "medium", "high"],
        "gpt-6-luna": ["low", "medium", "high", "xhigh", "max"],
      },
    },
    serverFlags: {
      needCode: false,
      hideUserApiKey: true,
      hideBalanceQuery: true,
      disableFastLink: false,
      disableGPT4: false,
    },
    legacy: {
      customModels: "-all,gpt-6-luna@openai,gpt-image-2.5-flare@openai",
      defaultModel: "gpt-6-luna",
      openaiReasoningEffort: "*=medium;gpt-6-luna=xhigh",
    },
  };
}

const imageParameters: Partial<ModelConfig> = {
  size: "3840x2160",
  quality: "high",
  background: "opaque",
  output_format: "webp",
  output_compression: 72,
};

function modelConfig(model: string): ModelConfig {
  return {
    ...DEFAULT_CONFIG.modelConfig,
    model: model as any,
    providerName: ServiceProvider.OpenAI,
    reasoningEffort: "medium",
    max_output_tokens: 75000,
    ...imageParameters,
  };
}

function overrideMeta(
  source: "user_override" | "conversation_override",
): ModelConfigMeta {
  return {
    model: { source, updatedAt: Date.parse("2026-09-23T00:00:00Z") },
    providerName: { source, updatedAt: Date.parse("2026-09-23T00:00:00Z") },
    reasoningEffort: {
      source: "server_default",
      updatedAt: Date.parse("2026-09-23T00:00:00Z"),
    },
    max_output_tokens: {
      source,
      updatedAt: Date.parse("2026-09-23T00:00:00Z"),
    },
  };
}

function session(id: string, model: string, syncGlobalConfig = false) {
  return {
    id,
    topic: "preserved topic",
    memoryPrompt: "preserved summary",
    messages: [
      {
        id: `${id}-message`,
        role: "assistant" as const,
        model,
        content: `![saved image](https://example.test/${id}.png)`,
        date: "2026/09/22 10:00:00",
      },
    ],
    stat: { tokenCount: 10, wordCount: 4, charCount: 20 },
    lastUpdate: 123,
    lastSummarizeIndex: 0,
    customInstructions: "preserved conversation instructions",
    mask: {
      id: `mask-${id}`,
      avatar: "gpt-bot",
      name: "m",
      context: [],
      syncGlobalConfig,
      modelConfig: modelConfig(model),
      modelConfigMeta: overrideMeta("conversation_override"),
      lang: "cn" as const,
      builtin: false,
      createdAt: 123,
      plugin: [],
    },
  };
}

describe("GPT-6 and Flare public configuration migration", () => {
  beforeEach(() => {
    useAppConfig.setState({
      modelConfig: modelConfig("gpt-5.6-luna"),
      modelConfigMeta: overrideMeta("user_override"),
      serverConfigSnapshot: undefined,
      customModels: "",
    });
    useAccessStore.setState({
      allowedModels: [],
      lockedFields: [],
      serverConfigSnapshot: undefined,
      openaiReasoningEffort: "medium",
      openaiMaxOutputTokens: undefined,
    });
    useChatStore.setState({
      sessions: [],
      temporarySession: undefined,
      currentSessionIndex: -1,
    } as any);
  });

  test.each(["gpt-6-luna", "gpt-6-sol", "gpt-6-astra"])(
    "%s restores earlier context settings without fetching a public config",
    async (model) => {
      const settings = useAppConfig.persist;
      const chats = useChatStore.persist;
      const previousSettings = settings.getOptions();
      const previousChats = chats.getOptions();
      const original = {
        ...modelConfig(model),
        reasoningContext: "all_turns" as const,
      };
      const saved = session("desktop", model);
      saved.mask.modelConfig.reasoningContext = "current_turn";
      try {
        settings.setOptions({
          storage: {
            getItem: async () => ({
              version: previousSettings.version,
              state: {
                ...useAppConfig.getState(),
                modelConfig: { ...original },
              },
            }),
            setItem: jest.fn(),
            removeItem: jest.fn(),
          },
        });
        await settings.rehydrate();
        const global = useAppConfig.getState().modelConfig;
        expect(global).toMatchObject({
          reasoningContext: "auto",
          preferredReasoningContext: "all_turns",
        });
        chats.setOptions({
          storage: {
            getItem: async () => ({
              version: previousChats.version,
              state: {
                ...useChatStore.getState(),
                sessions: [saved],
                currentSessionIndex: 0,
              },
            }),
            setItem: jest.fn(),
            removeItem: jest.fn(),
          },
        });
        await chats.rehydrate();
        const current = useChatStore.getState().currentSession()
          .mask.modelConfig;
        expect(current).toMatchObject({
          reasoningContext: "auto",
          preferredReasoningContext: "current_turn",
        });
        useChatStore.getState().newSession({
          ...saved.mask,
          modelConfig: { ...original, reasoningContext: "current_turn" },
        });
        const independent = useChatStore.getState().currentSession()
          .mask.modelConfig;
        expect(independent).toMatchObject({
          reasoningContext: "auto",
          preferredReasoningContext: "current_turn",
        });
        for (const config of [global, current, independent]) {
          const prepared = prepareOpenAIResponsesRequest({
            modelConfig: config,
            messages: [{ role: "user", content: "hello" }],
          });
          expect(prepared.payload.reasoning).not.toHaveProperty("context");
          const compatible = { ...config, model: "gpt-6.1-sol" };
          applyOpenAIResponsesContextOnModelChange(compatible, model, "OpenAI");
          expect(compatible.reasoningContext).toBe(
            config.preferredReasoningContext,
          );
        }
      } finally {
        settings.setOptions(previousSettings);
        chats.setOptions(previousChats);
      }
    },
  );

  test.each([false, true])(
    "an independent legacy mask keeps its own history and reasoning choices (has meta=%s)",
    (hasMeta) => {
      const deployment = publicConfig();
      deployment.defaults.contextBudgetTokens = 16384;
      deployment.allowedModels.push("gpt-6.3-astra@OpenAI");
      const global = {
        ...modelConfig("gpt-6.3-astra"),
        historyMode: "tokens" as const,
        preferredReasoningEffort: "none" as const,
        reasoningEffort: "low" as const,
        preferredReasoningMode: "pro" as const,
      };
      const own = { source: "user_override", updatedAt: 1 } as const;
      useAppConfig.setState({
        modelConfig: global,
        modelConfigMeta: {
          ...overrideMeta("user_override"),
          reasoningEffort: own,
          historyMode: own,
          contextBudgetTokens: own,
        },
        serverConfigSnapshot: deployment,
      });
      const mask = session("independent", "gpt-6-luna").mask;
      mask.modelConfig.historyMessageCount = 0;
      mask.modelConfig.reasoningEffort = "high";
      const local = { source: "conversation_override", updatedAt: 2 } as const;
      mask.modelConfigMeta = hasMeta
        ? { historyMessageCount: local, reasoningEffort: local }
        : {};
      useChatStore.getState().newSession(mask);
      for (let i = 0; i < 2; i++) {
        const { modelConfig: cfg, modelConfigMeta: meta } = useChatStore
          .getState()
          .currentSession().mask;
        expect(resolveOpenAIContextBudget(cfg, meta, 16384)).toBe(0);
        expect(cfg.reasoningEffort).toBe("high");
        expect(cfg.preferredReasoningEffort).toBeUndefined();
        expect(cfg.preferredReasoningMode).toBeUndefined();
        applyPublicAppConfig(deployment);
      }
    },
  );
  test("reset retains administrator Pro for the next supported model", () => {
    const deployment = publicConfig();
    deployment.defaults.model = "gpt-6.3-astra";
    deployment.allowedModels.push("gpt-6.3-astra@OpenAI", "gpt-6.2-sol@OpenAI");
    deployment.configuredReasoningMode = "pro";
    deployment.forced.reasoningMode = "standard";
    useAppConfig.setState({ serverConfigSnapshot: deployment });
    useAppConfig.getState().reset();
    const reset = useAppConfig.getState().modelConfig;
    expect(reset.reasoningMode).toBe("standard");
    const next = { ...reset, model: "gpt-6.2-sol" };
    applyOpenAIResponsesModelConstraints(next);
    expect(resolveOpenAIConfig(next)).toMatchObject({
      mode: "pro",
      canUpdate: false,
    });
  });
  test("migrates global, ordinary and temporary GPT-5.6 configs to Luna", () => {
    const ordinary = session("ordinary", "gpt-5.6-terra");
    const synced = session("synced", "gpt-5.6-sol", true);
    const temporary = session("temporary", "gpt-5.6-luna");
    useChatStore.setState({
      sessions: [ordinary, synced],
      temporarySession: temporary,
      currentSessionIndex: 0,
    } as any);

    applyPublicAppConfig(publicConfig());

    const global = useAppConfig.getState();
    const chat = useChatStore.getState();
    const configurations = [
      global.modelConfig,
      ...chat.sessions.map((item) => item.mask.modelConfig),
      chat.temporarySession!.mask.modelConfig,
    ];
    for (const config of configurations) {
      expect(config).toMatchObject({
        model: "gpt-6-luna",
        providerName: ServiceProvider.OpenAI,
        reasoningEffort: "xhigh",
        max_output_tokens: 75000,
      });
    }
    expect(chat.sessions[0].messages).toEqual(ordinary.messages);
    expect(chat.sessions[1].messages).toEqual(synced.messages);
    expect(chat.temporarySession!.messages).toEqual(temporary.messages);
    expect(global.modelConfigMeta?.model?.locked).not.toBe(true);
    expect(chat.sessions[0].mask.modelConfigMeta?.model?.locked).not.toBe(true);
    expect(chat.temporarySession!.mask.modelConfigMeta?.model?.locked).not.toBe(
      true,
    );
    expect(useAccessStore.getState().allowedModels).toEqual(
      publicConfig().allowedModels,
    );
  });

  test.each([1, 2, 3])(
    "keeps image mode and image settings after %s configuration loads",
    (loads) => {
      useAppConfig.setState({ modelConfig: modelConfig("gpt-image-2") });
      const ordinary = session("ordinary-image", "gpt-image-2");
      const synced = session("synced-image", "gpt-image-2", true);
      const temporary = session("temporary-image", "gpt-image-2-2026-04-21");
      useChatStore.setState({
        sessions: [ordinary, synced],
        temporarySession: temporary,
        currentSessionIndex: 0,
      } as any);

      for (let load = 0; load < loads; load += 1) {
        applyPublicAppConfig(publicConfig());
      }

      const global = useAppConfig.getState();
      const chat = useChatStore.getState();
      for (const config of [
        global.modelConfig,
        ...chat.sessions.map((item) => item.mask.modelConfig),
        chat.temporarySession!.mask.modelConfig,
      ]) {
        expect(config).toMatchObject({
          model: "gpt-image-2.5-flare",
          providerName: ServiceProvider.OpenAI,
          ...imageParameters,
        });
      }
      expect(chat.sessions[0].messages).toEqual(ordinary.messages);
      expect(chat.sessions[1].messages).toEqual(synced.messages);
      expect(chat.temporarySession!.messages).toEqual(temporary.messages);
      expect(chat.sessions[0].memoryPrompt).toBe(ordinary.memoryPrompt);
      expect(global.modelConfigMeta?.model?.locked).not.toBe(true);
      expect(
        chat.temporarySession!.mask.modelConfigMeta?.model?.locked,
      ).not.toBe(true);
    },
  );

  test("preserves the migrated image selection through persistence and a new config version", () => {
    useAppConfig.setState({ modelConfig: modelConfig("gpt-image-2") });
    applyPublicAppConfig(publicConfig());
    const saved = JSON.parse(JSON.stringify(useAppConfig.getState()));
    useAppConfig.setState({
      modelConfig: saved.modelConfig,
      modelConfigMeta: saved.modelConfigMeta,
      serverConfigSnapshot: saved.serverConfigSnapshot,
    });
    const next = publicConfig();
    next.configVersion = "gpt6-next";
    next.configHash = "gpt6-next-hash";
    applyPublicAppConfig(next);
    expect(useAppConfig.getState().modelConfig).toMatchObject({
      model: "gpt-image-2.5-flare",
      ...imageParameters,
    });
    expect(useAppConfig.getState().modelConfigMeta?.model).toMatchObject({
      source: "user_override",
      locked: false,
    });
  });

  test.each(["locked", "removed"])(
    "respects an administrator %s image selection",
    (policy) => {
      useAppConfig.setState({ modelConfig: modelConfig("gpt-image-2") });
      applyPublicAppConfig(publicConfig());
      const next = publicConfig();
      if (policy === "locked") {
        next.lockedFields.push("model", "providerName");
        next.forced.model = "gpt-6-luna";
        next.forced.providerName = ServiceProvider.OpenAI;
      } else {
        next.allowedModels = ["gpt-6-luna@OpenAI"];
      }
      applyPublicAppConfig(next);
      expect(useAppConfig.getState().modelConfig.model).toBe("gpt-6-luna");
    },
  );

  test.each(["none", "minimal"] as const)(
    "preserves sources and budgets when correcting legacy Sol %s",
    (effort) => {
      const next = publicConfig();
      next.allowedModels.push("gpt-6.1-sol@OpenAI");
      next.reasoningEffortDefaults!.models["gpt-6.1-sol"] = "medium";
      const meta = overrideMeta("user_override");
      meta.reasoningEffort = { source: "user_override", updatedAt: 123 };
      useAppConfig.setState({
        modelConfig: {
          ...modelConfig("gpt-6.1-sol"),
          reasoningEffort: effort,
          max_output_tokens: 10000,
        },
        modelConfigMeta: meta,
      });
      const ordinary = session("legacy-sol", "gpt-6.1-sol");
      ordinary.mask.modelConfig.reasoningEffort = effort;
      ordinary.mask.modelConfig.max_output_tokens = 64000;
      ordinary.mask.modelConfigMeta.reasoningEffort = {
        source: "conversation_override",
        updatedAt: 123,
      };
      useChatStore.setState({
        sessions: [ordinary],
        currentSessionIndex: 0,
      } as any);
      for (let load = 0; load < 3; load++) {
        applyPublicAppConfig(next);
        expect(useAppConfig.getState().modelConfig).toMatchObject({
          reasoningEffort: "low",
          max_output_tokens: 10000,
        });
        expect(
          useAppConfig.getState().modelConfigMeta?.reasoningEffort?.source,
        ).toBe("user_override");
        const current = useChatStore.getState().sessions[0].mask;
        expect(current.modelConfig).toMatchObject({
          reasoningEffort: "low",
          max_output_tokens: 64000,
        });
        expect(current.modelConfigMeta?.reasoningEffort?.source).toBe(
          "conversation_override",
        );
      }
    },
  );

  test("keeps ordinary chat fallback following later server defaults", () => {
    applyPublicAppConfig(publicConfig());
    const next = publicConfig();
    next.defaults.model = "gpt-6-sol";
    next.allowedModels.push("gpt-6-sol@OpenAI");
    applyPublicAppConfig(next);
    expect(useAppConfig.getState().modelConfig.model).toBe("gpt-6-sol");
  });

  test.each([true, false])(
    "adapts deployed reasoning context for each selected model (locked=%s)",
    (locked) => {
      const next = publicConfig();
      next.defaults.model = "gpt-6.2-astra";
      next.defaults.reasoningContext = "auto";
      next.configuredReasoningContext = "all_turns";
      next.allowedModels.push(
        "gpt-6.2-astra@OpenAI",
        "gpt-6.2-sol@OpenAI",
        "gpt-6.1-sol@OpenAI",
        "gpt-6.1-terra@OpenAI",
      );
      if (locked) next.forced.reasoningContext = "auto";
      else
        next.lockedFields = next.lockedFields.filter(
          (field) => field !== "reasoningContext",
        );

      useAppConfig.setState({ modelConfig: modelConfig("gpt-6.1-sol") });
      const current = session("inherited", "gpt-6.2-sol");
      current.mask.modelConfig.reasoningContext = "all_turns";
      current.mask.modelConfigMeta.reasoningContext = {
        source: "server_default",
        updatedAt: 1,
      };
      const imported = session("explicit", "gpt-6.2-astra");
      imported.mask.modelConfig.reasoningContext = "current_turn";
      imported.mask.modelConfigMeta.reasoningContext = {
        source: "conversation_override",
        updatedAt: 1,
      };
      const previous = session("previous", "gpt-6.1-terra");
      useChatStore.setState({
        sessions: [current, imported, previous],
        currentSessionIndex: 0,
      } as any);
      applyPublicAppConfig(next);
      applyPublicAppConfig(next);
      expect(useAppConfig.getState().modelConfig.reasoningContext).toBe(
        "all_turns",
      );
      expect(
        useChatStore
          .getState()
          .sessions.map((s) => s.mask.modelConfig.reasoningContext),
      ).toEqual(["auto", "auto", "auto"]);
    },
  );

  test.each(["gpt-6.2-sol", "gpt-6.2-astra"])(
    "replaces imported %s context overrides with the administrator lock",
    (model) => {
      const next = publicConfig();
      next.allowedModels.push(`${model}@OpenAI`);
      next.configuredReasoningContext = "auto";
      next.forced.reasoningContext = "auto";
      useAppConfig.setState({
        modelConfig: { ...modelConfig(model), reasoningContext: "all_turns" },
        modelConfigMeta: {
          ...overrideMeta("user_override"),
          reasoningContext: { source: "user_override", updatedAt: 1 },
        },
      });
      const ordinary = session("imported", model);
      ordinary.mask.modelConfig.reasoningContext = "current_turn";
      ordinary.mask.modelConfigMeta.reasoningContext = {
        source: "conversation_override",
        updatedAt: 1,
      };
      useChatStore.setState({
        sessions: [ordinary],
        temporarySession: { ...ordinary, id: "temporary" },
        currentSessionIndex: 0,
      } as any);

      for (let load = 0; load < 2; load++) {
        applyPublicAppConfig(next);
        const states = [
          useAppConfig.getState(),
          useChatStore.getState().sessions[0].mask,
          useChatStore.getState().temporarySession!.mask,
        ];
        for (const state of states) {
          expect(state.modelConfig.reasoningContext).toBe("auto");
          expect(state.modelConfigMeta?.reasoningContext).toMatchObject({
            source: "admin_forced",
            locked: true,
          });
        }
      }
    },
  );

  test.each([
    ["gpt-6.2-sol", "medium"],
    ["gpt-6.2-astra", "high"],
    ["GPT-6.2-SOL-2026-12-01", "medium"],
  ])("locks %s to its own configured effort %s", (model, expected) => {
    const next = publicConfig();
    next.allowedModels.push(`${model}@OpenAI`);
    next.lockedFields.push("reasoningEffort");
    next.forced.reasoningEffort = "xhigh";
    next.reasoningEffortDefaults!.models["gpt-6.2-astra"] = "high";
    useAppConfig.setState({ modelConfig: modelConfig(model) });
    const ordinary = session("selected", model);
    useChatStore.setState({
      sessions: [ordinary],
      temporarySession: { ...ordinary, id: "temporary" },
      currentSessionIndex: 0,
    } as any);

    applyPublicAppConfig(next);
    const states = [
      useAppConfig.getState(),
      useChatStore.getState().sessions[0].mask,
      useChatStore.getState().temporarySession!.mask,
    ];
    for (const state of states) {
      expect(state.modelConfig.reasoningEffort).toBe(expected);
      expect(state.modelConfig.max_output_tokens).toBe(75000);
      expect(state.modelConfigMeta?.reasoningEffort).toMatchObject({
        source: "admin_forced",
        locked: true,
      });
    }
  });

  test("upgrading to a locked token budget preserves old count choices and releases removed locks", () => {
    const next = publicConfig();
    next.defaults.contextBudgetTokens = 16384;
    next.lockedFields.push("contextBudgetTokens");
    const saved = session("count-zero", "gpt-6-luna");
    saved.mask.modelConfig.historyMessageCount = 0;
    const inherited = session("new", "gpt-6-luna");
    useChatStore.setState({ sessions: [saved, inherited] } as any);
    for (let i = 0; i < 2; i++) {
      applyPublicAppConfig(next);
      const budgets = useChatStore
        .getState()
        .sessions.map(({ mask }) =>
          resolveOpenAIContextBudget(
            mask.modelConfig,
            mask.modelConfigMeta,
            16384,
          ),
        );
      expect(budgets).toEqual([0, 16384]);
    }
    next.lockedFields = ["historyMessageCount"];
    applyPublicAppConfig(next);
    next.lockedFields = [];
    applyPublicAppConfig(next);
    expect(
      useAppConfig.getState().modelConfigMeta?.historyMessageCount?.locked,
    ).toBeFalsy();
    expect(
      useChatStore.getState().sessions[0].mask.modelConfigMeta
        ?.historyMessageCount?.locked,
    ).toBeFalsy();
  });

  test("reset restores the live server's default and locks instead of the built-in model", () => {
    const next = publicConfig();
    next.defaults.model = "gpt-6.3-astra";
    next.allowedModels = ["gpt-6.3-astra@OpenAI"];
    next.lockedFields.push("max_output_tokens");
    next.forced.max_output_tokens = 45678;
    applyPublicAppConfig(next);
    useAppConfig.getState().reset();
    const restored = useAppConfig.getState();
    expect(restored.modelConfig).toMatchObject({
      model: "gpt-6.3-astra",
      reasoningEffort: "medium",
      max_output_tokens: 45678,
    });
    expect(restored.modelConfigMeta?.max_output_tokens).toMatchObject({
      source: "admin_forced",
      locked: true,
    });
    expect(restored.serverConfigSnapshot).toEqual(next);
  });

  test("inherits changing deployment budgets and preserves explicitly selected history counts", () => {
    const next = publicConfig();
    next.defaults.historyMessageCount = 4;
    next.defaults.contextBudgetTokens = 18000;
    const ordinary = session("unchanged", "gpt-6-luna");
    const custom = session("selected", "gpt-6-luna");
    custom.mask.modelConfig.historyMessageCount = 0;
    useChatStore.setState({
      sessions: [ordinary, custom],
      currentSessionIndex: 0,
    } as any);
    applyPublicAppConfig(next);
    expect(useAppConfig.getState().modelConfig.contextBudgetTokens).toBe(18000);
    const [inherited, selected] = useChatStore
      .getState()
      .sessions.map((s) => s.mask);
    expect(inherited.modelConfigMeta?.historyMessageCount?.source).toBe(
      "server_default",
    );
    expect(inherited.modelConfig.contextBudgetTokens).toBe(18000);
    expect(selected.modelConfig.historyMessageCount).toBe(0);
    expect(selected.modelConfigMeta?.historyMessageCount?.source).toBe(
      "conversation_override",
    );

    const overridden = useAppConfig.getState();
    useAppConfig.setState({
      modelConfig: { ...overridden.modelConfig, contextBudgetTokens: 23000 },
      modelConfigMeta: {
        ...overridden.modelConfigMeta,
        contextBudgetTokens: { source: "user_override", updatedAt: 1 },
      },
    });
    next.defaults.contextBudgetTokens = 0;
    applyPublicAppConfig(next);
    expect(useAppConfig.getState().modelConfig.contextBudgetTokens).toBe(23000);
    expect(
      useAppConfig.getState().serverConfigSnapshot?.defaults
        .contextBudgetTokens,
    ).toBe(0);
    next.defaults.contextBudgetTokens = 32000;
    next.lockedFields.push("contextBudgetTokens");
    applyPublicAppConfig(next);
    expect(useAppConfig.getState().modelConfig.contextBudgetTokens).toBe(32000);
    expect(
      useChatStore.getState().sessions[0].mask.modelConfigMeta
        ?.contextBudgetTokens?.source,
    ).toBe("admin_forced");
  });

  test.each(
    ["gpt-6.1-sol", "gpt-6.1-terra"].flatMap((model) =>
      [1, 2, 3].map((loads) => [model, loads] as const),
    ),
  )(
    "preserves %s overrides after %s configuration loads and JSON restoration",
    (model, loads) => {
      const next = publicConfig();
      next.allowedModels.push("gpt-6.1-sol@OpenAI", "gpt-6.1-terra@OpenAI");
      next.reasoningEffortDefaults!.models[model] = "medium";
      next.legacy.customModels += ",gpt-6.1-sol@openai,gpt-6.1-terra@openai";
      useAppConfig.setState({
        modelConfig: { ...modelConfig(model), reasoningEffort: "max" },
        modelConfigMeta: {
          ...overrideMeta("user_override"),
          reasoningEffort: {
            source: "user_override",
            updatedAt: Date.parse("2026-09-23T00:00:00Z"),
          },
        },
        customInstructionsOverride: "Preserved global instructions",
        enableCustomInstructions: false,
      });
      const ordinary = session("gpt61-ordinary", model);
      ordinary.mask.modelConfig.reasoningEffort = "xhigh";
      ordinary.mask.modelConfig.max_output_tokens = 64000;
      ordinary.mask.modelConfigMeta.reasoningEffort = {
        source: "conversation_override",
        updatedAt: Date.parse("2026-09-23T00:00:00Z"),
      };
      const previousLuna = session("previous-luna", "gpt-6-luna");
      useChatStore.setState({
        sessions: [ordinary, previousLuna],
        currentSessionIndex: 0,
      } as any);

      const verifyPreserved = () => {
        const app = useAppConfig.getState();
        const chat = useChatStore.getState();
        expect(app.modelConfig).toMatchObject({
          model,
          providerName: ServiceProvider.OpenAI,
          reasoningEffort: "max",
          max_output_tokens: 75000,
        });
        for (const field of [
          "model",
          "providerName",
          "reasoningEffort",
          "max_output_tokens",
        ] as const) {
          expect(app.modelConfigMeta?.[field]).toMatchObject({
            source: "user_override",
          });
          expect(chat.sessions[0].mask.modelConfigMeta?.[field]).toMatchObject({
            source: "conversation_override",
          });
        }
        expect(chat.sessions[0].mask.modelConfig).toMatchObject({
          model,
          reasoningEffort: "xhigh",
          max_output_tokens: 64000,
        });
        expect(chat.sessions[0].messages).toEqual(ordinary.messages);
        expect(chat.sessions[0].customInstructions).toBe(
          "preserved conversation instructions",
        );
        expect(chat.sessions[1].mask.modelConfig.model).toBe("gpt-6-luna");
        expect(app.customInstructionsOverride).toBe(
          "Preserved global instructions",
        );
        expect(app.enableCustomInstructions).toBe(false);
        expect(useAccessStore.getState().defaultModel).toBe("gpt-6-luna");
        expect(DEFAULT_CONFIG.modelConfig.model).toBe("gpt-6-luna");
      };

      for (let load = 0; load < loads; load += 1) {
        applyPublicAppConfig(next);
        verifyPreserved();
      }

      const savedApp = JSON.parse(JSON.stringify(useAppConfig.getState()));
      const savedChat = JSON.parse(JSON.stringify(useChatStore.getState()));
      useAppConfig.setState({
        modelConfig: savedApp.modelConfig,
        modelConfigMeta: savedApp.modelConfigMeta,
        serverConfigSnapshot: savedApp.serverConfigSnapshot,
        customInstructionsOverride: savedApp.customInstructionsOverride,
        enableCustomInstructions: savedApp.enableCustomInstructions,
      });
      useChatStore.setState({ sessions: savedChat.sessions });
      applyPublicAppConfig({
        ...next,
        configVersion: "gpt61-restored",
        configHash: "gpt61-restored-hash",
      });
      verifyPreserved();
    },
  );
});
