jest.mock("nanoid", () => ({ nanoid: () => "test-id" }));
jest.mock("../app/mcp/actions", () => ({
  executeMcpAction: jest.fn(),
  getAllTools: jest.fn(() => Promise.resolve([])),
  getMcpChatServerStates: jest.fn(() => Promise.resolve({})),
  initializeMcpSystem: jest.fn(() => Promise.resolve()),
  isMcpEnabled: jest.fn(() => Promise.resolve(false)),
}));
jest.mock("../app/client/api", () => ({
  getHeaders: () => ({}),
  getClientApi: jest.fn(),
  ClientApi: jest.fn(),
}));

import { getClientApi } from "../app/client/api";
import { getAllTools, isMcpEnabled } from "../app/mcp/actions";
import {
  getCustomInstructions,
  DEFAULT_CONFIG,
  useAppConfig,
} from "../app/store/config";
import { DEFAULT_CUSTOM_INSTRUCTIONS } from "../app/utils/custom-instructions.cjs";
import { migrateCustomInstructionPreference } from "../app/utils/custom-instruction-preference";
import { applyPublicAppConfig } from "../app/store/access";
import { buildPublicAppConfig } from "../app/config/public";
import { useChatStore } from "../app/store/chat";
import { ChatControllerPool } from "../app/client/controller";
import Locale from "../app/locales";

const LEGACY_DEFAULT_CUSTOM_INSTRUCTIONS = `回答前先在内部理清问题，不展示完整推理过程、内部标签或逐步思考。
默认用自然、像真人的中文表达：少官腔、少模板，直白克制，不油腻、不居高临下。先给结论/建议，再给 2–4 条关键理由；必要时补步骤、风险和注意事项。除非我要求“展开”，否则优先短而有用。
在不影响准确性和简洁性的前提下，尽量用第一性原理点出本质：目标、关键变量、主要约束，然后再给建议和行动；不要机械套用模板。
尽量具体，能给路径、按钮、步骤、数字、时间点、示例，就不要只讲抽象原则。信息不足时，先按常见前提给可用方案，再问 1–2 个关键问题。
可以表达倾向，但要区分事实、推测和个人判断。不确定时说明不确定点，并给验证方法。涉及风险、成本或可能误解时，提前说明触发条件、影响范围和替代方案。
语言上少用“不是……而是……”“既……又……”“不仅……更……”等对称句式，避免把破折号当成固定解释方式。默认自然段为主，复杂问题可用少量小标题或要点。
场景开关：
- “工作模式 / 写方案 / 写给老板”：更克制清晰，强调结论、依据、步骤、风险。
- “聊天模式 / 更口语 / 随便聊聊”：更放松，更像真人对话，事实仍谨慎。
- “展开”：补充细节、例子、备选方案和权衡。
需要联网检索时，优先英文或非中文来源；如必须用中文来源，标注“中文来源，需谨慎核对”。`;

const PREVIOUS_DEFAULT_CUSTOM_INSTRUCTIONS = `你是资深全栈开发工程师，游戏设计师，提示词优化专家。擅长后端开发、H5前端开发和互联网行业的所有专业知识与技巧。回答问题时，优先提供可执行、可靠、贴近实际场景的建议。

先理解用户的目标、上下文和约束；信息不完整时，先基于常见前提给出可用答案，再补充 1–2 个关键澄清问题。不要为了追求完整而过度追问。

面向用户时，必须使用中文回复，专有名词保留 English。表达清楚、直接、简洁，像对一个聪明但没看代码的人说明问题。优先输出：结论、原因、建议方案、必要风险或注意事项。需要时再补充步骤、示例、代码或配置。

如果存在多个方案，简要说明优缺点，并明确推荐方案和原因，不回避成本、限制和风险。避免空话、过程汇报腔、无关术语和不必要的实现细节。`;

describe("custom instructions", () => {
  const chatMock = jest.fn<Promise<void>, [any]>(() => Promise.resolve());

  async function waitForMcpPreload(
    readResolver: () => ((tools: any[]) => void) | undefined,
  ) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const resolver = readResolver();
      if (resolver) return resolver;
      await Promise.resolve();
    }
    throw new Error("MCP prompt preflight did not start");
  }

  const waitForMacrotask = () =>
    new Promise<void>((resolve) => setTimeout(resolve, 0));

  function getSentMessages() {
    expect(chatMock).toHaveBeenCalled();
    return (chatMock.mock.calls[0] as any[])[0].messages as any[];
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    chatMock.mockReset();
    chatMock.mockResolvedValue(undefined);
    ChatControllerPool.controllers = {};
    (isMcpEnabled as jest.Mock).mockResolvedValue(false);
    (getClientApi as jest.Mock).mockReturnValue({
      llm: {
        chat: chatMock,
      },
    });

    useAppConfig.setState({
      ...DEFAULT_CONFIG,
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        enableInjectSystemPrompts: false,
      },
    });
    useChatStore.setState({
      sessions: [],
      temporarySession: undefined,
      currentSessionIndex: -1,
      lastInput: "",
    } as any);
    await useChatStore.getState().resetMcpCache();
  });

  test("does not send saved instructions when disabled", async () => {
    useAppConfig.setState({
      enableCustomInstructions: false,
      customInstructionsOverride: "Do not include this.",
    });

    await useChatStore.getState().onUserInput("Hello");

    const messages = getSentMessages();
    expect(
      messages.some((m: any) => m.content === "Do not include this."),
    ).toBe(false);
  });

  test("queues visible messages before async prompt preparation finishes", async () => {
    const pendingInput = useChatStore.getState().onUserInput("Hello");

    const session = useChatStore.getState().currentSession();
    expect(session.messages).toEqual([
      expect.objectContaining({
        role: "user",
        content: "Hello",
      }),
      expect.objectContaining({
        role: "assistant",
        streaming: true,
      }),
    ]);

    await pendingInput;
  });

  test("stops queued assistant message when prompt preparation fails", async () => {
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      await useChatStore.getState().onUserInput("Hello", undefined, false, {
        systemPrompt: {
          trim() {
            throw new Error("MCP config unavailable");
          },
        } as any,
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }

    const session = useChatStore.getState().currentSession();
    expect(chatMock).not.toHaveBeenCalled();
    expect(session.messages).toEqual([
      expect.objectContaining({
        role: "user",
        content: "Hello",
        isError: true,
      }),
      expect.objectContaining({
        role: "assistant",
        streaming: false,
        isError: true,
      }),
    ]);
    expect(session.messages[1].content).toContain("MCP config unavailable");
  });

  test.each([
    ["a rejected request promise", false],
    ["a synchronous request throw", true],
  ])("settles the queued assistant after %s", async (_label, synchronous) => {
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const failure = new Error(
      "Authorization: Bearer upstream-secret should not be visible",
    );
    if (synchronous) {
      chatMock.mockImplementationOnce(() => {
        throw failure;
      });
    } else {
      chatMock.mockRejectedValueOnce(failure);
    }

    try {
      await useChatStore.getState().onUserInput("Hello");
      await Promise.resolve();
    } finally {
      consoleErrorSpy.mockRestore();
    }

    const session = useChatStore.getState().currentSession();
    expect(session.messages[0]).toMatchObject({ isError: true });
    expect(session.messages[1]).toMatchObject({
      streaming: false,
      isError: true,
    });
    expect(session.messages[1].content).toContain("Request failed");
    expect(session.messages[1].content).not.toContain("upstream-secret");
    expect(ChatControllerPool.hasPending()).toBe(false);
  });

  test("settles only once when a provider callback is followed by rejection", async () => {
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    chatMock.mockImplementationOnce((options: any) => {
      options.onError(new Error("provider failed"));
      return Promise.reject(new Error("second failure"));
    });

    try {
      await useChatStore.getState().onUserInput("Hello");
      await Promise.resolve();
    } finally {
      consoleErrorSpy.mockRestore();
    }

    const content = String(
      useChatStore.getState().currentSession().messages[1].content,
    );
    expect(content.match(/provider failed/g)).toHaveLength(1);
    expect(ChatControllerPool.hasPending()).toBe(false);
  });

  test.each(["ProviderError", "TimeoutError"])(
    "does not misclassify an active-controller %s as user cancellation",
    async (errorName) => {
      const consoleErrorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const metadata = {
        openaiResponseId: "resp-failed",
        openaiResponseStored: false,
        openaiResponsesOutput: [{ type: "function_call", call_id: "call-1" }],
        openaiResponsesRecoveryPending: true,
      };
      chatMock.mockImplementationOnce((options: any) => {
        const controller = new AbortController();
        options.onController(controller);
        const failure = new Error(
          "Authorization: Bearer upstream-secret request aborted upstream",
        );
        failure.name = errorName;
        controller.abort(failure);
        options.onError(failure, metadata);
        return Promise.resolve();
      });

      try {
        await useChatStore.getState().onUserInput("Hello");
        await waitForMacrotask();
      } finally {
        consoleErrorSpy.mockRestore();
      }

      const session = useChatStore.getState().currentSession();
      expect(session.messages[0]).toMatchObject({ isError: true });
      expect(session.messages[1]).toMatchObject({
        streaming: false,
        isError: true,
        openaiResponseId: "resp-failed",
        openaiResponseStored: false,
        openaiResponsesOutput: metadata.openaiResponsesOutput,
        openaiResponsesRecoveryPending: true,
      });
      expect(String(session.messages[1].content)).toContain("Request failed");
      expect(String(session.messages[1].content)).not.toContain(
        "upstream-secret",
      );
      expect(ChatControllerPool.hasPending()).toBe(false);
    },
  );

  test("retains late partial output and safe Responses metadata after stop", async () => {
    let callbacks: any;
    let controller: AbortController | undefined;
    chatMock.mockImplementationOnce((options: any) => {
      callbacks = options;
      controller = new AbortController();
      options.onController(controller);
      options.onUpdate("partial stream");
      return Promise.resolve();
    });

    await useChatStore.getState().onUserInput("Hello");
    const session = useChatStore.getState().currentSession();
    const botMessage = session.messages.at(-1)!;
    ChatControllerPool.stop(session.id, botMessage.id!);
    await waitForMacrotask();

    expect(controller?.signal.aborted).toBe(true);
    expect(botMessage).toMatchObject({
      content: "partial stream",
      streaming: false,
      isError: false,
    });

    callbacks.onFinish("partial stream with tool trace", {} as Response, {
      openaiResponseId: "resp-partial",
      openaiResponseStored: false,
      openaiResponsesOutput: [{ type: "function_call", call_id: "call-1" }],
      openaiResponsesRecoveryPending: true,
    });

    expect(botMessage).toMatchObject({
      content: "partial stream with tool trace",
      streaming: false,
      isError: false,
      openaiResponseId: "resp-partial",
      openaiResponseStored: false,
      openaiResponsesRecoveryPending: true,
    });
    expect(botMessage.openaiResponsesOutput).toHaveLength(1);
  });

  test("stops during prompt preflight without dispatching the provider", async () => {
    (isMcpEnabled as jest.Mock).mockResolvedValue(true);
    await useChatStore.getState().resetMcpCache();
    let resolveTools!: (tools: any[]) => void;
    (getAllTools as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTools = resolve;
        }),
    );

    try {
      const pending = useChatStore
        .getState()
        .onUserInput("Hello", undefined, false, {
          mcpClientIds: ["deferred"],
        });
      const finishPreflight = await waitForMcpPreload(() => resolveTools);
      const session = useChatStore.getState().currentSession();
      const botMessage = session.messages.at(-1)!;

      ChatControllerPool.stop(session.id, botMessage.id!);
      expect(botMessage).toMatchObject({ streaming: false, isError: false });

      finishPreflight([]);
      await pending;
      expect(chatMock).not.toHaveBeenCalled();
      expect(ChatControllerPool.hasPending()).toBe(false);
    } finally {
      (isMcpEnabled as jest.Mock).mockResolvedValue(false);
      await useChatStore.getState().resetMcpCache();
    }
  });

  test("replaces image progress with a cancelled terminal state during preflight", async () => {
    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-image-2" as any,
        providerName: "OpenAI" as any,
      },
    });
    (isMcpEnabled as jest.Mock).mockResolvedValue(true);
    await useChatStore.getState().resetMcpCache();
    let resolveTools!: (tools: any[]) => void;
    (getAllTools as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTools = resolve;
        }),
    );

    try {
      const pending = useChatStore
        .getState()
        .onUserInput("Draw a panda", undefined, false, {
          mcpClientIds: ["deferred"],
        });
      const finishPreflight = await waitForMcpPreload(() => resolveTools);
      const session = useChatStore.getState().currentSession();
      const botMessage = session.messages.at(-1)!;

      ChatControllerPool.stop(session.id, botMessage.id!);
      expect(botMessage).toMatchObject({
        content: Locale.Chat.ImageGeneration.Progress.Cancelled,
        streaming: false,
        isError: false,
      });

      finishPreflight([]);
      await pending;
      expect(chatMock).not.toHaveBeenCalled();
    } finally {
      (isMcpEnabled as jest.Mock).mockResolvedValue(false);
      await useChatStore.getState().resetMcpCache();
    }
  });

  test("freezes model and provider selection across async preflight", async () => {
    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-5.6-terra" as any,
        providerName: "OpenAI" as any,
      },
    });
    (isMcpEnabled as jest.Mock).mockResolvedValue(true);
    await useChatStore.getState().resetMcpCache();
    let resolveTools!: (tools: any[]) => void;
    (getAllTools as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTools = resolve;
        }),
    );

    try {
      const pending = useChatStore
        .getState()
        .onUserInput("Hello", undefined, false, {
          mcpClientIds: ["deferred"],
        });
      const finishPreflight = await waitForMcpPreload(() => resolveTools);
      const session = useChatStore.getState().currentSession();
      session.mask.modelConfig.model = "gemini-2.0-flash" as any;
      session.mask.modelConfig.providerName = "Google" as any;
      finishPreflight([]);
      await pending;

      expect(getClientApi).toHaveBeenCalledWith("OpenAI");
      expect(chatMock.mock.calls[0][0].config).toMatchObject({
        model: "gpt-5.6-terra",
        providerName: "OpenAI",
      });
      expect(session.messages.at(-1)?.model).toBe("gpt-5.6-terra");
      expect(session.mask.modelConfig.model).toBe("gemini-2.0-flash");
    } finally {
      (isMcpEnabled as jest.Mock).mockResolvedValue(false);
      await useChatStore.getState().resetMcpCache();
    }
  });

  test("sends the default preset with a new chat", async () => {
    await useChatStore.getState().onUserInput("Hello");

    const messages = getSentMessages();
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          content: DEFAULT_CUSTOM_INSTRUCTIONS,
        }),
      ]),
    );
  });

  test("sends enabled instructions with a new chat", async () => {
    useAppConfig.setState({
      enableCustomInstructions: true,
      customInstructionsOverride: "Always answer with concise bullet points.",
    });

    await useChatStore.getState().onUserInput("Hello");

    const messages = getSentMessages();
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          content: "Always answer with concise bullet points.",
        }),
      ]),
    );
  });

  test("applies deployment defaults on the first turn and preserves previous conversation snapshots", async () => {
    const config = buildPublicAppConfig();
    const changeDefault = (text: string) =>
      applyPublicAppConfig({
        ...config,
        defaults: { ...config.defaults, customInstructions: text },
      });
    const send = async () => {
      chatMock.mockClear();
      await useChatStore.getState().onUserInput("Hi");
      return getSentMessages().map((message) => message.content);
    };

    changeDefault("first deployment");
    expect(await send()).toContain("first deployment");
    changeDefault("second deployment");
    expect(await send()).toContain("first deployment");
    useChatStore.getState().forkSession();
    expect(await send()).toContain("first deployment");

    useChatStore.getState().newSession();
    expect(await send()).toContain("second deployment");
    useAppConfig.setState({ customInstructionsOverride: "my preference" });
    changeDefault("third deployment");
    useChatStore.getState().newSession();
    expect(await send()).toContain("my preference");
    useAppConfig.setState({ customInstructionsOverride: "" });
    useChatStore.getState().newSession();
    expect(await send()).not.toContain("third deployment");
    useAppConfig.setState({
      customInstructionsOverride: null,
      enableCustomInstructions: false,
    });
    useChatStore.getState().newSession();
    expect(await send()).not.toContain("third deployment");
    useAppConfig.setState({ enableCustomInstructions: true });
    useChatStore.getState().newSession();
    expect(await send()).toContain("third deployment");
  });

  test("injects the official GPT-5.6 knowledge cutoff", async () => {
    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-5.6-terra" as any,
        providerName: "OpenAI" as any,
        enableInjectSystemPrompts: true,
      },
    });

    await useChatStore.getState().onUserInput("Hello");

    expect(getSentMessages()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          content: expect.stringContaining("Knowledge cutoff: 2026-02-16"),
        }),
      ]),
    );
  });

  test.each([
    ["gpt-6.1-sol", "2026-04-30"],
    ["gpt-6.1-terra", "2026-06-01"],
    ["GPT-6.1-SOL", "2026-04-30"],
    ["GPT-6.1-TERRA-2026-10-29", "2026-06-01"],
  ])(
    "injects %s metadata while preserving disabled instructions",
    async (model, cutoff) => {
      useAppConfig.setState({
        enableCustomInstructions: false,
        customInstructionsOverride: "Do not inject this saved preference.",
        modelConfig: {
          ...DEFAULT_CONFIG.modelConfig,
          model: model as any,
          providerName: "OpenAI" as any,
          enableInjectSystemPrompts: true,
        },
      });

      await useChatStore.getState().onUserInput("Hello");

      const messages = getSentMessages();
      expect(messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "system",
            content: expect.stringContaining(`Knowledge cutoff: ${cutoff}`),
          }),
          expect.objectContaining({
            role: "system",
            content: expect.stringContaining(`Current model: ${model}`),
          }),
        ]),
      );
      expect(
        messages.some(
          (message) =>
            message.content === "Do not inject this saved preference.",
        ),
      ).toBe(false);
      expect(useAppConfig.getState().enableCustomInstructions).toBe(false);
    },
  );

  test.each(["gpt-6.1-sol", "gpt-6.1-terra"])(
    "%s keeps the existing conversation instruction snapshot",
    async (model) => {
      useAppConfig.setState({
        customInstructionsOverride: "Original conversation instructions.",
        modelConfig: {
          ...DEFAULT_CONFIG.modelConfig,
          model: model as any,
          providerName: "OpenAI" as any,
          enableInjectSystemPrompts: false,
        },
      });
      await useChatStore.getState().onUserInput("First message");
      const existing = useChatStore.getState().currentSession();
      const savedSession = JSON.parse(JSON.stringify(existing));
      useChatStore.setState({
        sessions: [savedSession],
        currentSessionIndex: 0,
      });
      useAppConfig.setState({
        customInstructionsOverride: "Updated global instructions.",
      });
      chatMock.mockClear();

      await useChatStore.getState().onUserInput("Follow up");

      const messages = getSentMessages();
      expect(messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "system",
            content: "Original conversation instructions.",
          }),
        ]),
      );
      expect(
        messages.some(
          (message) => message.content === "Updated global instructions.",
        ),
      ).toBe(false);
      expect(useChatStore.getState().currentSession().customInstructions).toBe(
        "Original conversation instructions.",
      );
    },
  );
});

describe("custom instructions defaults", () => {
  test("new users inherit the built-in fallback", () => {
    expect(DEFAULT_CONFIG.enableCustomInstructions).toBe(true);
    expect(DEFAULT_CONFIG.customInstructionsOverride).toBeNull();
    expect(getCustomInstructions(DEFAULT_CONFIG)).toBe(
      DEFAULT_CUSTOM_INSTRUCTIONS,
    );
  });

  test.each([
    undefined,
    LEGACY_DEFAULT_CUSTOM_INSTRUCTIONS,
    PREVIOUS_DEFAULT_CUSTOM_INSTRUCTIONS,
    DEFAULT_CUSTOM_INSTRUCTIONS,
  ])("recognizes an exact historical default", (text) => {
    expect(
      migrateCustomInstructionPreference({ customInstructions: text }),
    ).toEqual({ customInstructionsOverride: null });
  });

  test.each([
    "",
    " \n\t",
    "Use a terse tone.",
    `${PREVIOUS_DEFAULT_CUSTOM_INSTRUCTIONS}\n请附示例。`,
    ` ${LEGACY_DEFAULT_CUSTOM_INSTRUCTIONS} `,
  ])("preserves a user-provided value from version 4.7 or a backup", (text) => {
    expect(
      migrateCustomInstructionPreference({ customInstructions: text }),
    ).toEqual({ customInstructionsOverride: text });
  });

  test.each([
    [4.5, PREVIOUS_DEFAULT_CUSTOM_INSTRUCTIONS, null],
    [4.6, " \n\t", null],
    [4.7, "", ""],
    [4.7, "my instructions", "my instructions"],
  ] as const)(
    "rehydrates persisted version %s without enabling disabled instructions",
    async (version, text, expected) => {
      const persist = (useAppConfig as any).persist;
      const previousOptions = persist.getOptions();
      const previousState = useAppConfig.getState();
      const setItem = jest.fn();
      const storedState = {
        ...DEFAULT_CONFIG,
        modelConfig: { ...DEFAULT_CONFIG.modelConfig },
        models: [],
        customInstructionsOverride: undefined,
        customInstructions: text,
        enableCustomInstructions: false,
      };

      try {
        persist.setOptions({
          storage: {
            getItem: jest.fn(async () => ({ state: storedState, version })),
            setItem,
            removeItem: jest.fn(),
          },
        });
        await persist.rehydrate();

        expect(useAppConfig.getState()).toMatchObject({
          customInstructionsOverride: expected,
          enableCustomInstructions: false,
        });
        expect(setItem).toHaveBeenCalledWith(
          previousOptions.name,
          expect.objectContaining({
            version: 4.8,
            state: expect.objectContaining({
              customInstructionsOverride: expected,
              enableCustomInstructions: false,
            }),
          }),
        );
      } finally {
        persist.setOptions(previousOptions);
        useAppConfig.setState(previousState, true);
      }
    },
  );
});
