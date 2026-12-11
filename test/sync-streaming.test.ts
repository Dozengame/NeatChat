jest.mock("nanoid", () => {
  let nextId = 0;
  return { nanoid: () => `sync-stream-${nextId++}` };
});
jest.mock("../app/mcp/actions", () => ({
  isMcpEnabled: jest.fn(async () => false),
}));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));
jest.mock("../app/store/prompt", () => ({
  usePromptStore: {
    getState: () => ({ prompts: {} }),
    setState: jest.fn(),
  },
}));
jest.mock("../app/utils/cloud", () => ({
  ProviderType: { WebDAV: "webdav", UpStash: "upstash" },
  createSyncClient: jest.fn(),
}));

import { getClientApi } from "../app/client/api";
import { ChatControllerPool } from "../app/client/controller";
import type { ChatOptions } from "../app/client/types";
import { StoreKey } from "../app/constant";
import { useAccessStore } from "../app/store/access";
import { useChatStore } from "../app/store/chat";
import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import { useSyncStore } from "../app/store/sync";
import { createSyncClient } from "../app/utils/cloud";
import { getLocalAppState, setLocalAppState } from "../app/utils/sync";

const chat = jest.fn<Promise<void>, [ChatOptions]>();

beforeEach(() => {
  jest.clearAllMocks();
  chat.mockResolvedValue(undefined);
  (getClientApi as jest.Mock).mockReturnValue({ llm: { chat } });
  useAppConfig.setState({
    ...DEFAULT_CONFIG,
    serverConfigSnapshot: undefined,
    enableAutoGenerateTitle: false,
    modelConfig: {
      ...DEFAULT_CONFIG.modelConfig,
      sendMemory: false,
      enableInjectSystemPrompts: false,
    },
  });
  useAccessStore.setState({
    serverConfigSnapshot: undefined,
    allowedModels: [],
    customModels: "",
  });
  useChatStore.setState({
    sessions: [],
    temporarySession: undefined,
    currentSessionIndex: -1,
    sessionListRevision: 0,
    messageProjectionRevision: 0,
  });
  ChatControllerPool.controllers = {};
});

afterEach(() => {
  ChatControllerPool.stopAll();
});

test.each([false, true])(
  "keeps stream, tool results and continuation metadata after cloud sync (temporary=%s)",
  async (temporary) => {
    const session = temporary
      ? useChatStore.getState().currentSession()
      : useChatStore.getState().ensureCurrentSessionSaved();
    await useChatStore.getState().onUserInput("hello", [], false, {
      targetSession: session,
    });
    const request = chat.mock.calls[0][0];
    request.onController?.(new AbortController());
    request.onUpdate?.("first", "first");

    const remote = getLocalAppState();
    remote[StoreKey.Chat].sessions.push({
      ...JSON.parse(JSON.stringify(session)),
      id: "remote-session",
      lastUpdate: Date.now() + 1000,
      messages: [
        { id: "remote-message", role: "user", content: "remote", date: "" },
      ],
    });
    const client = {
      get: jest.fn(async () => JSON.stringify(remote)),
      set: jest.fn(async () => undefined),
    };
    (createSyncClient as jest.Mock).mockReturnValue(client);
    await useSyncStore.getState().sync();

    const snapshot = getLocalAppState();
    setLocalAppState(snapshot);
    request.onUpdate?.("first and second", " and second");
    const tool = {
      id: "call-1",
      type: "function" as const,
      function: { name: "lookup", arguments: "{}" },
    };
    request.onBeforeTool?.(tool);
    request.onAfterTool?.({ ...tool, content: "found", isError: false });
    request.onFinish("complete answer", { status: 200 } as Response, {
      openaiResponseId: "response-1",
      openaiResponseStored: false,
      openaiResponsesOutput: [{ type: "message", id: "answer-1" }],
      openaiContinuation: {
        prefix: "verified-prefix",
        baseEffort: "medium",
        effort: "medium",
      },
    });

    const current = useChatStore.getState().currentSession();
    expect(current.id).toBe(session.id);
    expect(current.messages.at(-1)).toMatchObject({
      content: "complete answer",
      streaming: false,
      openaiResponseId: "response-1",
      openaiResponsesOutput: [{ type: "message", id: "answer-1" }],
      openaiContinuation: { prefix: "verified-prefix" },
      tools: [{ id: "call-1", content: "found" }],
    });
    const detached = temporary
      ? snapshot[StoreKey.Chat].temporarySession!
      : snapshot[StoreKey.Chat].sessions.find((s) => s.id === session.id)!;
    expect(detached.messages.at(-1)?.content).toBe("first");
    expect(detached.messages.at(-1)?.openaiResponseId).toBeUndefined();
    expect(current.messages).toHaveLength(2);
    expect(
      useChatStore.getState().sessions.some((s) => s.id === "remote-session"),
    ).toBe(true);
    expect(client.set).toHaveBeenCalledTimes(1);
    expect(ChatControllerPool.hasPending()).toBe(false);
  },
);

test.each(["error", "abort"])(
  "settles %s in the synchronized message and retains recovery metadata",
  async (terminal) => {
    await useChatStore.getState().onUserInput("hello");
    const request = chat.mock.calls[0][0];
    const controller = new AbortController();
    request.onController?.(controller);
    request.onUpdate?.("partial", "partial");
    setLocalAppState(getLocalAppState());
    const metadata = {
      openaiResponsesRecoveryPending: true,
      openaiResponsesOutput: [
        { type: "function_call_output", call_id: "call-1", output: "done" },
      ],
    };
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      if (terminal === "abort") {
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, 0));
        // A provider can report completed tool results after cancellation.
        request.onFinish("partial", { status: 200 } as Response, metadata);
      } else {
        request.onError?.(new Error("request failed"), metadata);
      }
      const messages = useChatStore.getState().currentSession().messages;
      expect(messages.at(-1)).toMatchObject({
        streaming: false,
        isError: terminal === "error",
        ...metadata,
      });
      expect(messages[0].isError).toBe(terminal === "error");
      expect(ChatControllerPool.hasPending()).toBe(false);
    } finally {
      errorLog.mockRestore();
    }
  },
);
