jest.mock("nanoid", () => ({ nanoid: () => "test-id" }));
jest.mock("../app/client/api", () => ({
  getHeaders: () => ({}),
  getClientApi: jest.fn(),
  ClientApi: jest.fn(),
}));

import {
  applyPublicAppConfig,
  sanitizeAccessPersistedState,
  useAccessStore,
} from "../app/store/access";
import {
  DEFAULT_CONFIG,
  ModalConfigValidator,
  useAppConfig,
} from "../app/store/config";
import { useChatStore } from "../app/store/chat";
import { ServiceProvider, StoreKey } from "../app/constant";
import type { PublicAppConfig } from "../app/utils/public-app-config";
import { getLocalAppState, mergeAppState } from "../app/utils/sync";

function publicConfig(
  overrides: Partial<PublicAppConfig> = {},
): PublicAppConfig {
  const base: PublicAppConfig = {
    schemaVersion: 1,
    configVersion: "v1",
    configHash: "hash-1",
    updatedAt: "2026-04-28T00:00:00.000Z",
    defaults: {
      model: "gpt-5.5",
      providerName: "OpenAI",
      temperature: 1,
      max_output_tokens: 10000,
      reasoningEffort: "low",
      textVerbosity: "low",
      compressMessageLengthThreshold: 1200,
      historyMessageCount: 4,
      sendMemory: true,
      enableInjectSystemPrompts: true,
      template: "{{input}}",
    },
    forced: {
      model: "gpt-5.5",
      providerName: "OpenAI",
      baseUrlLocked: true,
      apiKeyLocked: true,
      temperature: 1,
      textVerbosity: "low",
    },
    allowedModels: ["gpt-5.5@OpenAI"],
    lockedFields: [
      "customModels",
      "model",
      "providerName",
      "baseUrl",
      "apiKey",
      "temperature",
      "textVerbosity",
    ],
    serverFlags: {
      needCode: false,
      hideUserApiKey: true,
      hideBalanceQuery: true,
      disableFastLink: false,
      disableGPT4: false,
    },
    legacy: {
      customModels: "-all,gpt-5.5@openai",
      defaultModel: "gpt-5.5",
      defaultTemperature: 1,
      openaiReasoningEffort: "low",
      openaiTextVerbosity: "low",
      compressMessageLengthThreshold: 1200,
    },
  };

  return {
    ...base,
    ...overrides,
    defaults: { ...base.defaults, ...(overrides.defaults ?? {}) },
    forced: { ...base.forced, ...(overrides.forced ?? {}) },
    serverFlags: { ...base.serverFlags, ...(overrides.serverFlags ?? {}) },
    legacy: { ...base.legacy, ...(overrides.legacy ?? {}) },
  };
}

function session(maxOutputTokens: number, syncGlobalConfig: boolean) {
  return {
    id: "s1",
    topic: "t",
    memoryPrompt: "",
    messages: [],
    stat: { tokenCount: 0, wordCount: 0, charCount: 0 },
    lastUpdate: Date.now(),
    lastSummarizeIndex: 0,
    mask: {
      id: "m1",
      avatar: "gpt-bot",
      name: "m",
      context: [],
      syncGlobalConfig,
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-4o" as any,
        providerName: ServiceProvider.OpenAI,
        max_output_tokens: maxOutputTokens,
        compressMessageLengthThreshold: 1500,
      },
      modelConfigMeta: {},
      lang: "cn",
      builtin: false,
      createdAt: Date.now(),
      plugin: [],
    },
  };
}

describe("applyPublicAppConfig", () => {
  beforeEach(() => {
    useAppConfig.setState({
      modelConfig: { ...DEFAULT_CONFIG.modelConfig },
      modelConfigMeta: {},
      serverConfigSnapshot: undefined,
      customModels: "",
    });
    useChatStore.setState({
      sessions: [],
      temporarySession: session(12345, false) as any,
      currentSessionIndex: -1,
    } as any);
  });

  test("forces locked model and keeps unlocked conversation max_output_tokens", () => {
    applyPublicAppConfig(publicConfig());

    const current = useChatStore.getState().temporarySession!;
    expect(current.mask.modelConfig.model).toBe("gpt-5.5");
    expect(current.mask.modelConfig.providerName).toBe("OpenAI");
    expect(current.mask.modelConfig.temperature).toBe(1);
    expect(current.mask.modelConfig.reasoningEffort).toBe("low");
    expect(current.mask.modelConfig.textVerbosity).toBe("low");
    expect(current.mask.modelConfig.max_output_tokens).toBe(12345);
  });

  test("keeps conversation reasoning effort independent from server default", () => {
    useChatStore.setState({
      temporarySession: {
        ...(session(12345, false) as any),
        mask: {
          ...(session(12345, false) as any).mask,
          modelConfig: {
            ...(session(12345, false) as any).mask.modelConfig,
            reasoningEffort: "high",
            max_output_tokens: 30000,
          },
        },
      },
    } as any);

    applyPublicAppConfig(publicConfig());

    const current = useChatStore.getState().temporarySession!;
    expect(current.mask.modelConfig.reasoningEffort).toBe("high");
    expect(current.mask.modelConfig.max_output_tokens).toBe(30000);
  });

  test("applies per-model reasoning defaults to server-derived session config", () => {
    const currentSession = session(20000, false) as any;
    currentSession.mask.modelConfig.model = "gpt-5.6-luna";
    currentSession.mask.modelConfig.providerName = "OpenAI";
    currentSession.mask.modelConfig.reasoningEffort = "medium";
    currentSession.mask.modelConfigMeta = {
      model: { source: "conversation_override" },
      providerName: { source: "conversation_override" },
      reasoningEffort: { source: "server_default" },
      max_output_tokens: { source: "server_default" },
    };
    useChatStore.setState({ temporarySession: currentSession } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningEffort: "high",
          max_output_tokens: 30000,
        },
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        allowedModels: ["gpt-5.6-terra@OpenAI", "gpt-5.6-luna@OpenAI"],
        lockedFields: [
          "customModels",
          "baseUrl",
          "apiKey",
          "temperature",
          "textVerbosity",
        ],
        reasoningEffortDefaults: {
          default: "medium",
          models: {
            "gpt-5.6-terra": "high",
            "gpt-5.6-luna": "xhigh",
          },
        },
      }),
    );

    const current = useChatStore.getState().temporarySession!;
    expect(current.mask.modelConfig.model).toBe("gpt-5.6-luna");
    expect(current.mask.modelConfig.reasoningEffort).toBe("xhigh");
    expect(current.mask.modelConfig.max_output_tokens).toBe(30000);
    expect(current.mask.modelConfigMeta?.reasoningEffort?.source).toBe(
      "server_default",
    );
  });

  test("keeps a user-selected global model on its mapped server default", () => {
    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-5.6-luna",
        providerName: ServiceProvider.OpenAI,
        reasoningEffort: "medium",
        max_output_tokens: 20000,
      },
      modelConfigMeta: {
        model: { source: "user_override" },
        providerName: { source: "user_override" },
        reasoningEffort: { source: "server_default" },
        max_output_tokens: { source: "server_default" },
      },
    } as any);
    useChatStore.setState({ temporarySession: session(20000, true) } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningEffort: "high",
          max_output_tokens: 30000,
        },
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        allowedModels: ["gpt-5.6-terra@OpenAI", "gpt-5.6-luna@OpenAI"],
        lockedFields: [
          "customModels",
          "baseUrl",
          "apiKey",
          "temperature",
          "textVerbosity",
        ],
        reasoningEffortDefaults: {
          default: "medium",
          models: {
            "gpt-5.6-terra": "high",
            "gpt-5.6-luna": "xhigh",
          },
        },
      }),
    );

    expect(useAppConfig.getState().modelConfig).toMatchObject({
      model: "gpt-5.6-luna",
      reasoningEffort: "xhigh",
      max_output_tokens: 30000,
    });
    expect(
      useChatStore.getState().temporarySession?.mask.modelConfig,
    ).toMatchObject({
      model: "gpt-5.6-luna",
      reasoningEffort: "xhigh",
      max_output_tokens: 30000,
    });
  });

  test("migrates only inherited legacy reasoning values without meta", () => {
    useAccessStore.setState({
      openaiReasoningEffort: "low",
      openaiMaxOutputTokens: undefined,
    });
    const inheritedSession = session(10000, false) as any;
    inheritedSession.mask.modelConfig.model = "gpt-5.6-luna";
    inheritedSession.mask.modelConfig.providerName = "OpenAI";
    inheritedSession.mask.modelConfig.reasoningEffort = "low";
    inheritedSession.mask.modelConfigMeta = {};

    const explicitSession = session(25000, false) as any;
    explicitSession.id = "s2";
    explicitSession.mask.modelConfig.model = "gpt-5.6-luna";
    explicitSession.mask.modelConfig.providerName = "OpenAI";
    explicitSession.mask.modelConfig.reasoningEffort = "medium";
    explicitSession.mask.modelConfigMeta = {};
    useChatStore.setState({
      temporarySession: inheritedSession,
      sessions: [explicitSession],
    } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningEffort: "high",
          max_output_tokens: 30000,
        },
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        allowedModels: ["gpt-5.6-terra@OpenAI", "gpt-5.6-luna@OpenAI"],
        lockedFields: [
          "customModels",
          "baseUrl",
          "apiKey",
          "temperature",
          "textVerbosity",
        ],
        reasoningEffortDefaults: {
          default: "medium",
          models: {
            "gpt-5.6-terra": "high",
            "gpt-5.6-luna": "xhigh",
          },
        },
      }),
    );

    const inherited = useChatStore.getState().temporarySession!;
    expect(inherited.mask.modelConfig).toMatchObject({
      model: "gpt-5.6-luna",
      reasoningEffort: "xhigh",
      max_output_tokens: 30000,
    });
    expect(inherited.mask.modelConfigMeta?.reasoningEffort?.source).toBe(
      "server_default",
    );
    expect(inherited.mask.modelConfigMeta?.max_output_tokens?.source).toBe(
      "server_default",
    );

    const explicit = useChatStore.getState().sessions[0];
    expect(explicit.mask.modelConfig).toMatchObject({
      model: "gpt-5.6-luna",
      reasoningEffort: "medium",
      max_output_tokens: 25000,
    });
    expect(explicit.mask.modelConfigMeta?.reasoningEffort?.source).toBe(
      "conversation_override",
    );
    expect(explicit.mask.modelConfigMeta?.max_output_tokens?.source).toBe(
      "conversation_override",
    );
  });

  test("propagates GPT-5.6 response capability defaults to global and synced sessions", () => {
    useChatStore.setState({
      temporarySession: session(12345, true) as any,
    } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningMode: "pro",
          reasoningContext: "all_turns",
          inputImageDetail: "original",
          promptCacheMode: "explicit",
          promptCacheKey: "project-neatchat",
        } as any,
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        allowedModels: ["gpt-5.6-terra@OpenAI"],
        legacy: {
          customModels: "-all,gpt-5.6-terra@openai",
          defaultModel: "gpt-5.6-terra",
        },
      }),
    );

    expect(useAppConfig.getState().modelConfig).toMatchObject({
      reasoningMode: "pro",
      reasoningContext: "all_turns",
      inputImageDetail: "original",
      promptCacheMode: "explicit",
      promptCacheKey: "project-neatchat",
    });
    expect(
      useChatStore.getState().temporarySession!.mask.modelConfig,
    ).toMatchObject({
      reasoningMode: "pro",
      reasoningContext: "all_turns",
      inputImageDetail: "original",
      promptCacheMode: "explicit",
      promptCacheKey: "project-neatchat",
    });
  });

  test("preserves unsynced GPT-5.6 capability overrides", () => {
    const overriddenSession = session(12345, false) as any;
    overriddenSession.mask.modelConfig.model = "gpt-5.6-terra";
    Object.assign(overriddenSession.mask.modelConfig, {
      reasoningMode: "standard",
      reasoningContext: "current_turn",
      inputImageDetail: "low",
      promptCacheMode: "implicit",
      promptCacheKey: "conversation-key",
    });
    useChatStore.setState({
      temporarySession: overriddenSession,
    } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningMode: "pro",
          reasoningContext: "all_turns",
          inputImageDetail: "original",
          promptCacheMode: "explicit",
          promptCacheKey: "server-key",
        } as any,
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        allowedModels: ["gpt-5.6-terra@OpenAI"],
      }),
    );

    expect(
      useChatStore.getState().temporarySession!.mask.modelConfig,
    ).toMatchObject({
      reasoningMode: "standard",
      reasoningContext: "current_turn",
      inputImageDetail: "low",
      promptCacheMode: "implicit",
      promptCacheKey: "conversation-key",
    });
  });

  test("replaces stale GPT-5.6 capability overrides when the admin locks them", () => {
    const overriddenSession = session(12345, false) as any;
    overriddenSession.mask.modelConfig.model = "gpt-5.6-terra";
    Object.assign(overriddenSession.mask.modelConfig, {
      reasoningMode: "standard",
      reasoningContext: "all_turns",
      inputImageDetail: "low",
      promptCacheMode: "implicit",
      promptCacheKey: "stale-conversation-key",
    });
    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-5.6-terra" as any,
        reasoningMode: "standard",
        reasoningContext: "all_turns",
        inputImageDetail: "low",
        promptCacheMode: "implicit",
        promptCacheKey: "stale-global-key",
      },
      modelConfigMeta: {},
    });
    useChatStore.setState({
      sessions: [overriddenSession],
      temporarySession: { ...overriddenSession, id: "temporary" },
      currentSessionIndex: 0,
    } as any);

    const capabilityFields = [
      "reasoningMode",
      "reasoningContext",
      "inputImageDetail",
      "promptCacheMode",
      "promptCacheKey",
    ];
    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningMode: "pro",
          reasoningContext: "current_turn",
          inputImageDetail: "original",
          promptCacheMode: "explicit",
          promptCacheKey: "admin-key",
        } as any,
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningMode: "pro",
          reasoningContext: "current_turn",
          inputImageDetail: "original",
          promptCacheMode: "explicit",
          promptCacheKey: "admin-key",
        },
        allowedModels: ["gpt-5.6-terra@OpenAI"],
        lockedFields: [
          "customModels",
          "baseUrl",
          "apiKey",
          ...capabilityFields,
        ],
      }),
    );

    for (const modelConfig of [
      useAppConfig.getState().modelConfig,
      useChatStore.getState().sessions[0].mask.modelConfig,
      useChatStore.getState().temporarySession!.mask.modelConfig,
    ]) {
      expect(modelConfig).toMatchObject({
        reasoningMode: "pro",
        reasoningContext: "current_turn",
        inputImageDetail: "original",
        promptCacheMode: "explicit",
        promptCacheKey: "admin-key",
      });
    }
    for (const field of capabilityFields) {
      expect(useAppConfig.getState().modelConfigMeta?.[field]).toMatchObject({
        source: "admin_forced",
        locked: true,
      });
      expect(
        useChatStore.getState().temporarySession!.mask.modelConfigMeta?.[field],
      ).toMatchObject({ source: "admin_forced", locked: true });
    }
  });

  test("hydrates missing GPT-5.6 capability fields in old unsynced sessions", () => {
    const persistedSession = session(12345, false) as any;
    persistedSession.mask.modelConfig.model = "gpt-5.6-terra";
    for (const field of [
      "reasoningMode",
      "reasoningContext",
      "inputImageDetail",
      "promptCacheMode",
      "promptCacheKey",
    ]) {
      delete persistedSession.mask.modelConfig[field];
    }
    useChatStore.setState({
      temporarySession: persistedSession,
    } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
          reasoningMode: "pro",
          reasoningContext: "all_turns",
          inputImageDetail: "original",
          promptCacheMode: "explicit",
          promptCacheKey: "server-key",
        } as any,
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        allowedModels: ["gpt-5.6-terra@OpenAI"],
      }),
    );

    const current = useChatStore.getState().temporarySession!;
    expect(current.mask.modelConfig).toMatchObject({
      reasoningMode: "pro",
      reasoningContext: "all_turns",
      inputImageDetail: "original",
      promptCacheMode: "explicit",
      promptCacheKey: "server-key",
    });
    expect(current.mask.modelConfigMeta).toMatchObject({
      reasoningMode: { source: "server_default" },
      reasoningContext: { source: "server_default" },
      inputImageDetail: { source: "server_default" },
      promptCacheMode: { source: "server_default" },
      promptCacheKey: { source: "server_default" },
    });
  });

  test("keeps an allowed conversation model selectable when only customModels is locked", () => {
    useChatStore.setState({
      temporarySession: {
        ...(session(12345, false) as any),
        mask: {
          ...(session(12345, false) as any).mask,
          modelConfig: {
            ...(session(12345, false) as any).mask.modelConfig,
            model: "gpt-image-2",
            providerName: ServiceProvider.OpenAI,
          },
        },
      },
    } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.4",
          providerName: "OpenAI",
        },
        forced: {
          model: "gpt-5.4",
          providerName: "OpenAI",
        },
        allowedModels: ["gpt-5.4@OpenAI", "gpt-image-2@OpenAI"],
        lockedFields: [
          "customModels",
          "baseUrl",
          "apiKey",
          "temperature",
          "textVerbosity",
        ],
        legacy: {
          customModels: "-all,gpt-5.4@openai,gpt-image-2@openai",
          defaultModel: "gpt-5.4",
        },
      }),
    );

    const current = useChatStore.getState().temporarySession!;
    expect(current.mask.modelConfig.model).toBe("gpt-image-2");
    expect(current.mask.modelConfig.providerName).toBe("OpenAI");
  });

  test("moves a disallowed GPT-5.4 session to Terra while preserving allowed Luna", () => {
    const oldSession = session(512000, false) as any;
    oldSession.mask.modelConfig.model = "gpt-5.4";
    const lunaSession = session(30000, false) as any;
    lunaSession.id = "s2";
    lunaSession.mask.modelConfig.model = "gpt-5.6-luna";

    useChatStore.setState({
      sessions: [oldSession, lunaSession],
      temporarySession: undefined,
      currentSessionIndex: 0,
    } as any);

    applyPublicAppConfig(
      publicConfig({
        defaults: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        forced: {
          model: "gpt-5.6-terra",
          providerName: "OpenAI",
        },
        allowedModels: [
          "gpt-5.6@OpenAI",
          "gpt-5.6-sol@OpenAI",
          "gpt-5.6-terra@OpenAI",
          "gpt-5.6-luna@OpenAI",
        ],
        lockedFields: ["customModels", "baseUrl", "apiKey"],
        legacy: {
          customModels:
            "-all,gpt-5.6@openai,gpt-5.6-sol@openai,gpt-5.6-terra@openai,gpt-5.6-luna@openai",
          defaultModel: "gpt-5.6-terra",
        },
      }),
    );

    expect(useChatStore.getState().sessions[0].mask.modelConfig.model).toBe(
      "gpt-5.6-terra",
    );
    expect(
      useChatStore.getState().sessions[0].mask.modelConfig.max_output_tokens,
    ).toBe(128000);
    expect(useChatStore.getState().sessions[1].mask.modelConfig.model).toBe(
      "gpt-5.6-luna",
    );
    expect(
      useChatStore.getState().sessions[1].mask.modelConfig.max_output_tokens,
    ).toBe(30000);
  });

  test.each(["gpt-5.6", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"])(
    "caps %s max_output_tokens at 128K in the config validator",
    (model) => {
      expect(ModalConfigValidator.max_output_tokens(512000, model)).toBe(
        128000,
      );
    },
  );

  test.each([
    ["gpt-5.5", 128000],
    ["gpt-5-pro", 272000],
    ["gpt-5.2-chat-latest", 16384],
    ["gpt-4.1", 32768],
  ])("caps %s max_output_tokens at its model limit", (model, expected) => {
    expect(ModalConfigValidator.max_output_tokens(512000, model)).toBe(
      expected,
    );
  });

  test("reapplies GPT-5.6 constraints when the public config snapshot is unchanged", () => {
    const unchangedConfig = publicConfig({
      defaults: {
        model: "gpt-5.6-terra",
        providerName: "OpenAI",
        max_output_tokens: 128000,
      },
      forced: {
        model: "gpt-5.6-terra",
        providerName: "OpenAI",
      },
      allowedModels: ["gpt-5.6-terra@OpenAI"],
      legacy: {
        customModels: "-all,gpt-5.6-terra@openai",
        defaultModel: "gpt-5.6-terra",
      },
    });
    const staleSession = session(512000, false) as any;
    staleSession.mask.modelConfig.model = "gpt-5.4";

    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-5.4" as any,
        max_output_tokens: 512000,
      },
      modelConfigMeta: {},
      serverConfigSnapshot: unchangedConfig,
    });
    useChatStore.setState({
      sessions: [staleSession],
      temporarySession: undefined,
      currentSessionIndex: 0,
    } as any);

    applyPublicAppConfig(unchangedConfig);

    expect(useAppConfig.getState().modelConfig).toMatchObject({
      model: "gpt-5.6-terra",
      max_output_tokens: 128000,
    });
    expect(useChatStore.getState().sessions[0].mask.modelConfig).toMatchObject({
      model: "gpt-5.6-terra",
      max_output_tokens: 128000,
    });
  });

  test("forces max_output_tokens when admin sets a numeric value", () => {
    applyPublicAppConfig(
      publicConfig({
        forced: { max_output_tokens: 30000 },
        lockedFields: [
          "customModels",
          "model",
          "providerName",
          "baseUrl",
          "apiKey",
          "temperature",
          "textVerbosity",
          "max_output_tokens",
        ],
        legacy: {
          customModels: "-all,gpt-5.5@openai",
          openaiMaxOutputTokens: 30000,
        },
      }),
    );

    expect(
      useChatStore.getState().temporarySession!.mask.modelConfig
        .max_output_tokens,
    ).toBe(30000);
  });

  test("updates global default compression threshold but keeps session override", () => {
    applyPublicAppConfig(publicConfig());

    expect(
      useAppConfig.getState().modelConfig.compressMessageLengthThreshold,
    ).toBe(1200);
    expect(
      useChatStore.getState().temporarySession!.mask.modelConfig
        .compressMessageLengthThreshold,
    ).toBe(1500);
  });

  test("syncGlobalConfig sessions follow global effective config", () => {
    useChatStore.setState({
      temporarySession: session(12345, true) as any,
    } as any);

    applyPublicAppConfig(publicConfig());

    expect(
      useChatStore.getState().temporarySession!.mask.modelConfig
        .max_output_tokens,
    ).toBe(10000);
  });
});

test("a reset takes precedence over a cloud snapshot newer than the previous local edit", () => {
  const original = useAppConfig.getState();
  const snapshot = publicConfig();
  useAppConfig.setState({
    serverConfigSnapshot: snapshot,
    fontSize: 17,
    lastUpdateTime: 100,
  });
  const remote = {
    ...getLocalAppState()[StoreKey.Config],
    fontSize: 19,
    lastUpdateTime: 200,
  };
  const clock = jest.spyOn(Date, "now").mockReturnValue(300);
  const onChange = jest.fn();
  const unsubscribe = useAppConfig.subscribe(onChange);
  try {
    useAppConfig.getState().reset();
    expect(onChange).toHaveBeenCalledTimes(1);
    const merged = mergeAppState(getLocalAppState(), {
      [StoreKey.Config]: remote,
    });
    expect(merged[StoreKey.Config]).toMatchObject({
      lastUpdateTime: 300,
      fontSize: DEFAULT_CONFIG.fontSize,
      serverConfigSnapshot: snapshot,
      customModels: snapshot.legacy.customModels,
      modelConfig: { model: snapshot.forced.model },
      modelConfigMeta: { model: { source: "admin_forced", locked: true } },
    });
  } finally {
    unsubscribe();
    clock.mockRestore();
    useAppConfig.setState(original);
  }
});

describe("sanitizeAccessPersistedState", () => {
  test("does not restore a stale access-code validating state", () => {
    expect(
      sanitizeAccessPersistedState({
        accessCode: "code",
        isValidatingAccessCode: true,
      }),
    ).toMatchObject({
      accessCode: "code",
      isValidatingAccessCode: false,
    });
  });
});
