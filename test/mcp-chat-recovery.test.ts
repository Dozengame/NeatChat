jest.mock("nanoid", () => {
  let next = 0;
  return { nanoid: () => `mcp-recovery-${next++}` };
});

const chat = jest.fn<Promise<void>, [any]>(() => Promise.resolve());
const initializeMcpSystem = jest.fn<Promise<void>, []>();
const isMcpEnabled = jest.fn<Promise<boolean>, []>(() => Promise.resolve(true));
const getAllTools = jest.fn<Promise<any[]>, []>(() => Promise.resolve([]));
const getMcpChatServerStates = jest.fn<Promise<Record<string, any>>, []>(() =>
  Promise.resolve({}),
);
const executeMcpAction = jest.fn<Promise<unknown>, [string, unknown]>();
const showToast = jest.fn();
const showConfirm = jest.fn<Promise<boolean>, [string]>();
const showModal = jest.fn();
const getAsTools = jest.fn((): [unknown[], Record<string, unknown>] => [
  [],
  {},
]);

jest.mock("../app/client/api", () => ({
  getHeaders: () => ({}),
  getClientApi: jest.fn(() => ({ llm: { chat } })),
  ClientApi: jest.fn(),
}));

// This suite exercises MCP recovery with a synthetic plugin ID. The context
// estimator reads local function schemas before sending the mocked request.
jest.mock("../app/store/plugin", () => ({
  usePluginStore: { getState: () => ({ getAsTools }) },
}));

jest.mock("../app/mcp/actions", () => ({
  executeMcpAction: (...args: [string, unknown]) => executeMcpAction(...args),
  getAllTools: () => getAllTools(),
  getMcpChatServerStates: () => getMcpChatServerStates(),
  initializeMcpSystem: () => initializeMcpSystem(),
  isMcpEnabled: () => isMcpEnabled(),
}));

jest.mock("../app/components/ui-lib-actions", () => ({
  showToast: (...args: unknown[]) => showToast(...args),
  showConfirm: (message: string) => showConfirm(message),
  showModal: (options: unknown) => showModal(options),
}));

import { buildPublicAppConfig } from "../app/config/public";
import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import { createMessage, useChatStore } from "../app/store/chat";
import type { ChatOptions } from "../app/client/types";
import Locale from "../app/locales";
import { ServiceProvider, StoreKey } from "../app/constant";
import {
  applyHistoryEdit,
  removeChatMessage,
} from "../app/utils/context-boundary";
import { rawIndexedDBStorage } from "../app/utils/indexedDB-storage";
import { isToolRetryBlocked } from "../app/utils/rolling-history";

function lookup(query: string) {
  return [
    "```json:mcp:other",
    JSON.stringify({
      method: "tools/call",
      params: { name: "lookup", arguments: { query } },
    }),
    "```",
  ].join("\n");
}

function afterTool() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function nextToast() {
  return new Promise<string>((resolve) =>
    showToast.mockImplementationOnce(resolve),
  );
}

function holdTool() {
  let resolveTool!: (result: unknown) => void;
  const result = new Promise<unknown>((resolve) => {
    resolveTool = resolve;
  });
  const started = new Promise<void>((resolve) => {
    executeMcpAction.mockImplementationOnce(() => {
      resolve();
      return result;
    });
  });
  return { started, resolveTool };
}

function provideDemoTools() {
  getAllTools.mockResolvedValue(
    ["demo", "other"].map((clientId) => ({
      clientId,
      tools: {
        tools: [
          { name: "lookup", inputSchema: { type: "object", properties: {} } },
        ],
      },
    })),
  );
  getMcpChatServerStates.mockResolvedValue({
    demo: { status: "active", chatDefaultEnabled: false },
    other: { status: "active", chatDefaultEnabled: true },
  });
}

describe("MCP chat recovery", () => {
  beforeEach(async () => {
    chat.mockReset();
    chat.mockResolvedValue(undefined);
    initializeMcpSystem.mockReset();
    getAllTools.mockReset();
    getAllTools.mockResolvedValue([]);
    getMcpChatServerStates.mockReset();
    getMcpChatServerStates.mockResolvedValue({});
    isMcpEnabled.mockReset();
    isMcpEnabled.mockResolvedValue(true);
    executeMcpAction.mockReset();
    getAsTools.mockClear();
    showToast.mockReset();
    showConfirm.mockReset().mockResolvedValue(false);
    showModal.mockReset();
    useAppConfig.setState({
      ...DEFAULT_CONFIG,
      enableAutoGenerateTitle: false,
      modelConfig: { ...DEFAULT_CONFIG.modelConfig, sendMemory: false },
    });
    useChatStore.setState({
      sessions: [],
      temporarySession: undefined,
      currentSessionIndex: -1,
      lastInput: "",
      _hasHydrated: true,
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("skips all tool requests when the server disables MCP, even after a change", async () => {
    provideDemoTools();
    const store = useChatStore.getState();
    await store.resetMcpCache();
    const snapshot = buildPublicAppConfig();
    snapshot.serverFlags.enableMcp = false;
    useAppConfig.setState({ serverConfigSnapshot: snapshot });
    jest.clearAllMocks();

    await store.onUserInput("first");
    await store.getMessagesWithMemory({ backgroundSummary: true });
    await store.onUserInput("second");
    expect(chat).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(chat.mock.calls)).not.toContain("lookup");
    expect(isMcpEnabled).not.toHaveBeenCalled();
    expect(initializeMcpSystem).not.toHaveBeenCalled();
    expect(getAllTools).not.toHaveBeenCalled();
    expect(getMcpChatServerStates).not.toHaveBeenCalled();

    useAppConfig.setState({ serverConfigSnapshot: undefined });
    await expect(store.initMcp()).resolves.toBe(true);
    expect(initializeMcpSystem).toHaveBeenCalledTimes(1);
  });

  test("rechecks a denied session on the next send, not during summary planning", async () => {
    isMcpEnabled.mockResolvedValueOnce(false);
    const store = useChatStore.getState();
    await expect(store.resetMcpCache()).resolves.toBe(false);
    await store.getMessagesWithMemory({ backgroundSummary: true });
    expect(isMcpEnabled).toHaveBeenCalledTimes(1);
    expect(initializeMcpSystem).not.toHaveBeenCalled();
    await store.onUserInput("after login");
    expect(isMcpEnabled).toHaveBeenCalledTimes(2);
    expect(initializeMcpSystem).toHaveBeenCalledTimes(1);
  });

  test("keeps chat usable and retries initialization after the cooldown", async () => {
    let now = 1_000;
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => now);
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    initializeMcpSystem
      .mockRejectedValueOnce(new Error("MCP unavailable"))
      .mockResolvedValue(undefined);
    await useChatStore.getState().resetMcpCache();
    try {
      await useChatStore.getState().onUserInput("first");
      now = 30_999;
      await useChatStore.getState().onUserInput("second");
      now = 31_000;
      await useChatStore.getState().onUserInput("third");
      expect(chat).toHaveBeenCalledTimes(3);
      expect(initializeMcpSystem).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  test("keeps healthy servers available when another server fails", async () => {
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    initializeMcpSystem.mockRejectedValue(new Error("broken unavailable"));
    getAllTools.mockResolvedValue([
      {
        clientId: "healthy",
        tools: {
          tools: [
            {
              name: "healthy_search",
              description: "Search",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
      },
    ]);
    getMcpChatServerStates.mockResolvedValue({
      healthy: { status: "active", chatDefaultEnabled: true },
      broken: { status: "error", chatDefaultEnabled: true },
    });
    await useChatStore.getState().resetMcpCache();
    try {
      await useChatStore.getState().onUserInput("first");
      expect(JSON.stringify(chat.mock.calls[0][0].messages)).toContain(
        "healthy_search",
      );
      expect(JSON.stringify(chat.mock.calls[0][0].messages)).not.toContain(
        "broken unavailable",
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  test("captures plugin and Responses recovery state before asynchronous preparation", async () => {
    const sourceSession = useChatStore.getState().currentSession();
    sourceSession.mask.plugin = ["source-plugin"];
    const recoveryMessage = createMessage({
      role: "assistant",
      content: "pending recovery",
    });
    recoveryMessage.openaiResponsesRecoveryPending = true;
    sourceSession.messages = [recoveryMessage];

    let resolveMessages!: (messages: any[]) => void;
    const preparedMessages = new Promise<any[]>((resolve) => {
      resolveMessages = resolve;
    });
    const originalGetMessagesWithMemory =
      useChatStore.getState().getMessagesWithMemory;
    useChatStore.setState({
      getMessagesWithMemory: jest.fn(() => preparedMessages),
    } as any);

    try {
      const request = useChatStore.getState().onUserInput("snapshot");
      await Promise.resolve();
      sourceSession.mask.plugin = ["changed-plugin"];
      recoveryMessage.openaiResponsesRecoveryPending = false;
      resolveMessages([]);
      await request;

      expect(chat).toHaveBeenCalledWith(
        expect.objectContaining({
          pluginIds: ["source-plugin"],
          openaiResponsesRecoveryPending: true,
        }),
      );
    } finally {
      useChatStore.setState({
        getMessagesWithMemory: originalGetMessagesWithMemory,
      } as any);
    }
  });

  test("charges only the schema authorized by the original user input", async () => {
    const session = useChatStore.getState().currentSession();
    session.mask.plugin = ["demo"];
    session.mask.modelConfig.contextBudgetTokens = 2048;
    session.mask.modelConfig.enableInjectSystemPrompts = false;
    session.customInstructions = undefined;
    isMcpEnabled.mockResolvedValue(false);
    await useChatStore.getState().resetMcpCache();
    getAsTools.mockReturnValueOnce([
      [
        {
          type: "function",
          function: {
            name: "lookup",
            description: "x".repeat(16000),
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      { lookup: jest.fn() },
    ]);
    const pendingUserMessage = createMessage({
      role: "user",
      content: "Search the web for today's news",
    });
    const prepare = (openaiSearchInput: string) =>
      useChatStore.getState().getMessagesWithMemory({
        session,
        pendingUserMessage,
        openaiSearchInput,
      });
    await expect(prepare("do not browse")).rejects.toThrow(
      Locale.Error.ContextBudgetExceeded,
    );
    await expect(prepare("Search the web")).resolves.toEqual([]);
    expect(getAsTools).toHaveBeenCalledTimes(1);
    expect(chat).not.toHaveBeenCalled();
  });

  test("persists the original question before dispatch and blocks retry even after removing the replies", async () => {
    provideDemoTools();
    const store = useChatStore.getState();
    await store.resetMcpCache();
    const session = store.ensureCurrentSessionSaved();
    let savedAtDispatch: string | null = null;
    executeMcpAction.mockImplementationOnce(async () => {
      savedAtDispatch = await rawIndexedDBStorage.getItem(StoreKey.Chat);
      return { value: "stored once" };
    });
    chat
      .mockImplementationOnce(async (options) =>
        options.onFinish(lookup("first")),
      )
      .mockImplementationOnce(async (options) => options.onFinish("done"));

    await store.onUserInput("first question");
    await afterTool();
    const [question] = session.messages;
    expect(
      JSON.parse(savedAtDispatch!).state.sessions[0].messages[0],
    ).toMatchObject({
      id: question.id,
      role: "user",
      toolRetryBlocked: true,
    });
    expect(session.messages.at(-1)?.content).toBe("done");

    const retry = async () => {
      showToast.mockClear();
      await store.onUserInput("first question", [], false, {
        retryOf: question.id,
      });
      expect(showToast).toHaveBeenCalledWith(
        Locale.Chat.Actions.RetryToolTraceBlocked,
      );
      expect(chat).toHaveBeenCalledTimes(2);
      expect(executeMcpAction).toHaveBeenCalledTimes(1);
    };
    await retry();
    store.updateTargetSession(session, (live) => {
      for (const reply of live.messages.slice(1))
        removeChatMessage(live, reply.id);
    });
    expect(session.messages).toEqual([question]);
    await retry();
  });

  test("blocks legacy MCP calls without treating other fenced messages as calls", async () => {
    const store = useChatStore.getState();
    const session = store.ensureCurrentSessionSaved();
    const question = createMessage({ role: "user", content: "first question" });
    const command = createMessage({
      role: "assistant",
      content: lookup("first"),
    });
    session.messages = [question, command];
    await store.onUserInput("first question", [], false, {
      retryOf: question.id,
    });
    expect(showToast).toHaveBeenCalledWith(
      Locale.Chat.Actions.RetryToolTraceBlocked,
    );
    expect(chat).not.toHaveBeenCalled();
    expect(executeMcpAction).not.toHaveBeenCalled();

    for (const content of [
      lookup("first").replace("tools/call", "tools/list"),
      lookup("first").replace("json:mcp:other", "json"),
      lookup("first").replace("json:mcp:other", "json:mcp-response:other"),
      "```json:mcp:other\n{invalid}\n```",
    ]) {
      expect(isToolRetryBlocked([question, { ...command, content }], 0)).toBe(
        false,
      );
    }
  });

  test.each(["single", "batch"])(
    "preserves a legacy tool guard after %s deletion",
    (mode) => {
      const session = useChatStore.getState().ensureCurrentSessionSaved();
      const question = createMessage({ role: "user", content: "save" });
      const reply = createMessage({
        role: "assistant",
        content: lookup("save"),
      });
      session.messages = [question, reply];
      if (mode === "single") removeChatMessage(session, reply.id);
      else applyHistoryEdit(session, [{ ...question }]);
      expect(isToolRetryBlocked(session.messages, 0)).toBe(true);
    },
  );

  test("does not dispatch a generic tool if saving the retry block fails", async () => {
    provideDemoTools();
    const store = useChatStore.getState();
    await store.resetMcpCache();
    await store.onUserInput("first question");
    jest.spyOn(console, "error").mockImplementation(() => {});
    const save = jest
      .spyOn(rawIndexedDBStorage, "setItem")
      .mockRejectedValueOnce(new Error("disk full"));
    const failure = nextToast();
    chat.mock.calls[0][0].onFinish(lookup("first"));
    await expect(failure).resolves.toBe(Locale.Mcp.Chat.ToolFailure);

    expect(save).toHaveBeenCalledWith(
      StoreKey.Chat,
      expect.stringContaining('"toolRetryBlocked":true'),
    );
    expect(executeMcpAction).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledTimes(1);
    expect(store.currentSession().messages[1]).toMatchObject({
      streaming: false,
      isError: true,
    });
    const question = store.currentSession().messages[0];
    expect(question.toolRetryBlocked).toBeUndefined();
    await store.onUserInput("first question", [], false, {
      retryOf: question.id,
    });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  test.each(["edit-question", "revoke-default"])(
    "does not dispatch after %s during the retry-block write",
    async (change) => {
      provideDemoTools();
      const store = useChatStore.getState();
      await store.resetMcpCache();
      await store.onUserInput("first question");
      const session = store.currentSession();
      const save = rawIndexedDBStorage.setItem.bind(rawIndexedDBStorage);
      const write = jest
        .spyOn(rawIndexedDBStorage, "setItem")
        .mockImplementationOnce(async (name, value) => {
          await save(name, value);
          if (change === "edit-question")
            session.messages[0].content = "changed";
          else
            getMcpChatServerStates.mockResolvedValue({
              other: { status: "active", chatDefaultEnabled: false },
            });
        });
      const failure = nextToast();
      chat.mock.calls[0][0].onFinish(lookup("first"));
      await expect(failure).resolves.toBe(Locale.Mcp.Chat.ToolFailure);

      expect(write).toHaveBeenCalledWith(
        StoreKey.Chat,
        expect.stringContaining('"toolRetryBlocked":true'),
      );
      expect(executeMcpAction).not.toHaveBeenCalled();
      expect(chat).toHaveBeenCalledTimes(1);
      expect(isToolRetryBlocked(session.messages, 0)).toBe(false);
      await afterTool();
      const saved = await rawIndexedDBStorage.getItem(StoreKey.Chat);
      expect(
        JSON.parse(saved!).state.sessions[0].messages[0].toolRetryBlocked,
      ).toBeUndefined();
    },
  );

  test("a failed checkpoint for a later tool never unlocks the first action", async () => {
    provideDemoTools();
    const store = useChatStore.getState();
    await store.resetMcpCache();
    jest.spyOn(console, "error").mockImplementation(() => {});
    const failure = nextToast();
    executeMcpAction.mockResolvedValueOnce({ value: "saved" });
    chat
      .mockImplementationOnce(async (options) =>
        options.onFinish(lookup("first")),
      )
      .mockImplementationOnce(async (options) => {
        jest
          .spyOn(rawIndexedDBStorage, "setItem")
          .mockRejectedValueOnce(new Error("disk full"));
        options.onFinish(lookup("second"));
      });
    await store.onUserInput("first question");
    await expect(failure).resolves.toBe(Locale.Mcp.Chat.ToolFailure);
    expect(executeMcpAction).toHaveBeenCalledTimes(1);
    expect(store.currentSession().messages[0].toolRetryBlocked).toBe(true);
  });

  test("settles a failed generic tool call in its original session", async () => {
    provideDemoTools();
    executeMcpAction.mockRejectedValueOnce(
      new Error("private upstream detail"),
    );
    await useChatStore.getState().resetMcpCache();
    const session = useChatStore.getState().currentSession();
    const command = [
      "```json:mcp:demo",
      JSON.stringify({
        method: "tools/call",
        params: { name: "lookup", arguments: { query: "panda" } },
      }),
      "```",
    ].join("\n");
    chat.mockImplementationOnce(async (options) => options.onFinish(command));
    const failure = nextToast();
    await useChatStore
      .getState()
      .onUserInput("look up", [], false, { mcpClientIds: ["demo"] });
    await expect(failure).resolves.toBe(Locale.Mcp.Chat.ToolFailure);

    expect(executeMcpAction).toHaveBeenCalledTimes(1);
    const message = session.messages[1];
    expect(message).toMatchObject({
      streaming: false,
      isError: true,
      content: expect.stringContaining(Locale.Mcp.Chat.ToolFailure),
    });
    expect(message.content).not.toContain("private upstream detail");
    expect(showToast).toHaveBeenCalledWith(Locale.Mcp.Chat.ToolFailure);
    await useChatStore.getState().onUserInput("look up", [], false, {
      retryOf: session.messages[0].id,
    });
    expect(showToast).toHaveBeenLastCalledWith(
      Locale.Chat.Actions.RetryToolTraceBlocked,
    );
    expect(chat).toHaveBeenCalledTimes(1);
    expect(executeMcpAction).toHaveBeenCalledTimes(1);
  });

  test("continues a successful generic tool result in its original session", async () => {
    provideDemoTools();
    const { started, resolveTool } = holdTool();
    await useChatStore.getState().resetMcpCache();

    const originalSession = useChatStore.getState().ensureCurrentSessionSaved();
    originalSession.id = "original-mcp-session";
    const command = [
      "```json:mcp:demo",
      JSON.stringify({
        method: "tools/call",
        params: { name: "lookup", arguments: { query: "panda" } },
      }),
      "```",
    ].join("\n");
    chat.mockImplementationOnce(async (options) => options.onFinish(command));
    await useChatStore
      .getState()
      .onUserInput("question\nlatest news from file", [], false, {
        mcpClientIds: ["demo"],
        systemPrompt: "only use this turn",
        openaiSearchInput: "do not browse",
      });
    await started;
    useChatStore.getState().newSession();
    const unrelatedSession = useChatStore.getState().currentSession();

    resolveTool({
      content: [{ type: "text", text: "tool result latest news" }],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const resultMessage = originalSession.messages.find(
      (message) => message.isMcpResponse,
    );
    expect(resultMessage?.content).toContain("```json:mcp-response:demo");
    expect(resultMessage?.content).toContain("tool result");
    expect(unrelatedSession.messages).toHaveLength(0);
    expect(chat).toHaveBeenCalledTimes(2);
    const next: ChatOptions = chat.mock.calls[1][0];
    expect(next.openaiSearchInput).toBe("do not browse");
    expect(next.openaiPurpose).toBe("continuation");
    const prompts = next.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join(" ");
    expect(prompts).toContain("only use this turn");
    expect(prompts).toContain("demo");
    expect(prompts).not.toContain("json:mcp:other");
  });

  test.each([
    "switch-model",
    "switch-provider",
    "clear",
    "delete",
    "edit-command",
    "edit-question",
    "pause",
    "revoke-default",
    "reset-grants",
    "access-revoked",
    "status-error",
  ])("keeps completed tool output on this device after %s", async (change) => {
    provideDemoTools();
    await useChatStore.getState().resetMcpCache();
    const { started, resolveTool } = holdTool();
    chat.mockImplementationOnce(async (options) =>
      options.onFinish(lookup("first")),
    );
    await useChatStore.getState().onUserInput("first question");
    await started;
    const session = useChatStore.getState().currentSession();
    expect(executeMcpAction).toHaveBeenCalledTimes(1);
    if (change === "switch-model")
      session.mask.modelConfig.model = "gpt-6.3-astra";
    if (change === "switch-provider")
      session.mask.modelConfig.providerName = ServiceProvider.Azure;
    if (change === "clear") session.clearContextIndex = session.messages.length;
    if (change === "delete") useChatStore.getState().resetSession(session);
    if (change === "edit-command") session.messages[1].content = "edited";
    if (change === "edit-question") session.messages[0].content = "changed";
    if (change === "pause")
      getMcpChatServerStates.mockResolvedValue({ other: { status: "paused" } });
    if (change === "revoke-default")
      getMcpChatServerStates.mockResolvedValue({
        other: { status: "active", chatDefaultEnabled: false },
      });
    if (change === "reset-grants")
      await useChatStore.getState().resetMcpCache();
    if (change === "access-revoked") {
      isMcpEnabled.mockResolvedValue(false);
      getMcpChatServerStates.mockClear();
    }
    if (change === "status-error")
      getMcpChatServerStates.mockRejectedValueOnce(
        new Error("upstream unavailable"),
      );
    const original = JSON.stringify(session.messages);
    let choose!: (view: boolean) => void;
    showConfirm.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          choose = resolve;
        }),
    );
    resolveTool({ text: "<b>private output</b>" });
    await afterTool();
    expect(chat).toHaveBeenCalledTimes(1);
    if (change === "access-revoked")
      expect(getMcpChatServerStates).not.toHaveBeenCalled();
    expect(JSON.stringify(session.messages)).toBe(original);
    expect(showConfirm).toHaveBeenCalledWith(
      Locale.Mcp.Chat.ResultNotForwarded,
    );
    expect(showModal).not.toHaveBeenCalled();
    choose(true);
    await afterTool();
    expect(showModal).toHaveBeenCalledWith({
      title: Locale.Mcp.Chat.LocalResult,
      children: expect.stringContaining("<b>private output</b>"),
    });
  });

  test("checks the destination again after preparing the follow-up", async () => {
    provideDemoTools();
    await useChatStore.getState().resetMcpCache();
    const session = useChatStore.getState().ensureCurrentSessionSaved();
    session.mask.plugin = ["demo"];
    const { started, resolveTool } = holdTool();
    chat.mockImplementationOnce(async (options) =>
      options.onFinish(lookup("first")),
    );
    await useChatStore.getState().onUserInput("first question");
    await started;
    // Plugin schema preparation runs between tool completion and dispatch.
    getAsTools.mockImplementationOnce(() => {
      session.mask.modelConfig.model = "gpt-6.3-astra";
      return [[], {}];
    });
    resolveTool({ text: "private output" });
    await afterTool();
    expect(getAsTools).toHaveBeenCalledTimes(2);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(session.messages).toHaveLength(2);
    expect(showConfirm).toHaveBeenCalledWith(
      Locale.Mcp.Chat.ResultNotForwarded,
    );
    expect(showModal).not.toHaveBeenCalled();
  });

  test("offers the local result without rerunning a failed follow-up", async () => {
    provideDemoTools();
    await useChatStore.getState().resetMcpCache();
    executeMcpAction.mockResolvedValueOnce({ value: "stored once" });
    chat
      .mockImplementationOnce(async (options) =>
        options.onFinish(lookup("first")),
      )
      .mockImplementationOnce(async (options) =>
        options.onError(new Error("request failed")),
      );
    await useChatStore.getState().onUserInput("first question");
    await afterTool();
    expect(chat).toHaveBeenCalledTimes(2);
    expect(executeMcpAction).toHaveBeenCalledTimes(1);
    expect(showConfirm).toHaveBeenCalledWith(
      Locale.Mcp.Chat.ResultContinuationFailed,
    );
    expect(showModal).not.toHaveBeenCalled();
  });

  test("keeps just the current MCP chain at history count zero", async () => {
    provideDemoTools();
    await useChatStore.getState().resetMcpCache();
    const session = useChatStore.getState().ensureCurrentSessionSaved();
    session.mask.modelConfig.historyMode = "count";
    session.mask.modelConfig.historyMessageCount = 0;
    session.mask.modelConfig.sendMemory = true;
    session.messages = [
      createMessage({ role: "user", content: "earlier question" }),
      createMessage({ role: "assistant", content: "earlier answer" }),
    ];
    session.memoryPrompt = "earlier summary";
    session.lastSummarizeIndex = 2;
    chat
      .mockImplementationOnce(async (options) =>
        options.onFinish(lookup("first"), undefined, {
          openaiResponseId: "opaque_1",
          openaiResponseStored: true,
        }),
      )
      .mockImplementationOnce(async (options) =>
        options.onFinish(lookup("second")),
      )
      .mockImplementationOnce(async (options) => options.onFinish("done"));
    executeMcpAction
      .mockResolvedValueOnce({ value: 1 })
      .mockResolvedValueOnce({ value: 2 });
    await useChatStore.getState().onUserInput("new question");
    await afterTool();
    expect(chat).toHaveBeenCalledTimes(3);
    expect(executeMcpAction).toHaveBeenCalledTimes(2);
    const history = (i: number) =>
      (chat.mock.calls[i][0] as ChatOptions).messages.filter(
        (m) => m.role !== "system",
      );
    expect(history(1).map((m) => m.content)).toEqual([
      "new question",
      lookup("first"),
      expect.stringContaining('"value":1'),
    ]);
    expect(history(2).map((m) => m.content)).toEqual([
      "new question",
      lookup("first"),
      expect.stringContaining('"value":1'),
      lookup("second"),
      expect.stringContaining('"value":2'),
    ]);
    expect(JSON.stringify(history(2))).not.toContain("opaque_1");
    await useChatStore.getState().onUserInput("next question");
    expect(history(3).map((m) => m.content)).toEqual(["next question"]);
    expect(showConfirm).not.toHaveBeenCalled();
  });

  test("a short message-count limit cannot split an in-flight MCP exchange", async () => {
    provideDemoTools();
    await useChatStore.getState().resetMcpCache();
    const session = useChatStore.getState().ensureCurrentSessionSaved();
    session.mask.modelConfig.historyMode = "count";
    session.mask.modelConfig.historyMessageCount = 1;
    session.messages = [createMessage({ role: "user", content: "unrelated" })];
    chat
      .mockImplementationOnce(async (options) =>
        options.onFinish(lookup("first")),
      )
      .mockImplementationOnce(async (options) => options.onFinish("answer"));
    executeMcpAction.mockResolvedValueOnce({ value: "done" });
    await useChatStore.getState().onUserInput("new question");
    await afterTool();
    const continuation: ChatOptions = chat.mock.calls[1][0];
    expect(
      continuation.messages
        .filter((m) => m.role !== "system")
        .map((m) => m.content),
    ).toEqual([
      "new question",
      lookup("first"),
      expect.stringContaining('"value":"done"'),
    ]);
  });

  test.each([
    [false, 1],
    [true, 1],
    [false, 2],
    [true, 2],
  ] as const)(
    "keeps an oversized MCP result local without retrying (summary=%s, result=%i)",
    async (sendMemory, round) => {
      provideDemoTools();
      await useChatStore.getState().resetMcpCache();
      const session = useChatStore.getState().ensureCurrentSessionSaved();
      session.mask.modelConfig.contextBudgetTokens = 4096;
      session.mask.modelConfig.sendMemory = sendMemory;
      session.mask.modelConfig.enableInjectSystemPrompts = false;
      session.customInstructions = undefined;
      // The question and the last result each fit by themselves. Together
      // they exceed the budget; omitting the question would hide the error.
      const question = "Q".repeat(9000);
      const result = "R".repeat(9000);
      if (round === 2) {
        executeMcpAction.mockResolvedValueOnce({ value: "first result" });
        chat.mockImplementationOnce(async (options) =>
          options.onFinish(lookup("first")),
        );
      }
      executeMcpAction.mockResolvedValueOnce({ value: result });
      chat.mockImplementationOnce(async (options) =>
        options.onFinish(lookup("last")),
      );
      showConfirm.mockResolvedValueOnce(true);
      await useChatStore.getState().onUserInput(question);
      await afterTool();
      expect(executeMcpAction).toHaveBeenCalledTimes(round);
      expect(chat).toHaveBeenCalledTimes(round);
      expect(session.lastSummarizeIndex).toBe(0);
      expect(session.messages).toHaveLength(round * 2);
      expect(session.messages[0].content).toBe(question);
      expect(JSON.stringify(session.messages)).not.toContain(result);
      expect(showConfirm).toHaveBeenCalledWith(
        expect.stringContaining(Locale.Error.ContextBudgetExceeded),
      );
      expect(showConfirm).toHaveBeenCalledWith(
        expect.stringContaining(Locale.Mcp.Chat.ResultNotForwarded),
      );
      expect(showModal).toHaveBeenCalledWith({
        title: Locale.Mcp.Chat.LocalResult,
        children: expect.stringContaining(result),
      });
    },
  );

  test.each([
    ["other", "lookup"],
    ["demo", "unknown"],
  ])("rejects ungranted MCP target %s/%s", async (clientId, name) => {
    provideDemoTools();
    await useChatStore.getState().resetMcpCache();
    chat.mockImplementationOnce(async (options) =>
      options.onFinish(
        [
          "```json:mcp:" + clientId,
          JSON.stringify({
            method: "tools/call",
            params: { name, arguments: {} },
          }),
          "```",
        ].join("\n"),
      ),
    );
    await useChatStore
      .getState()
      .onUserInput("only demo", [], false, { mcpClientIds: ["demo"] });
    expect(executeMcpAction).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(Locale.Mcp.Chat.ToolFailure);
  });
});
