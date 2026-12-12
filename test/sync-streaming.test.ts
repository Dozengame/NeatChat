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
import {
  createMessage,
  useChatStore,
  type ChatSession,
} from "../app/store/chat";
import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import { useSyncStore } from "../app/store/sync";
import { createSyncClient } from "../app/utils/cloud";
import {
  getLocalAppState,
  mergeAppState,
  setLocalAppState,
} from "../app/utils/sync";
import {
  removeChatMessage,
  setContextBoundary,
} from "../app/utils/context-boundary";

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

function withChats(...sessions: ChatSession[]) {
  const state = getLocalAppState();
  state[StoreKey.Chat].sessions = sessions;
  state[StoreKey.Chat].currentSessionIndex = 0;
  return state;
}

test.each([true, false])(
  "a restored context wins over an older clear even after reloading (remote restore=%s)",
  async (incoming) => {
    const session = useChatStore.getState().ensureCurrentSessionSaved();
    session.messages = [
      createMessage({ role: "user", content: "before" }),
      createMessage({ role: "assistant", content: "reply" }),
    ];
    setContextBoundary(session, true);
    session.messages.push(createMessage({ role: "user", content: "after" }));
    const cleared = withChats({
      ...session,
      lastUpdate: Date.now() + 10000,
      memoryPrompt: "stale",
      lastSummarizeIndex: 3,
    });
    setContextBoundary(session, false);
    const version = session.contextBoundaryVersion;
    expect(version).toBeGreaterThan(
      cleared[StoreKey.Chat].sessions[0].contextBoundaryVersion!,
    );
    const restored = withChats({ ...session });
    const result = incoming
      ? mergeAppState(cleared, restored)
      : mergeAppState(restored, cleared);
    const olderClear = {
      ...session,
      contextBoundaryVersion: version! - 1,
      clearContextIndex: 2,
    };
    const again = mergeAppState(
      JSON.parse(JSON.stringify(result)),
      withChats(olderClear),
    );
    setLocalAppState(again);
    const live = useChatStore.getState().currentSession();
    expect(live.contextBoundaryVersion).toBe(version);
    expect(live.clearContextIndex).toBeUndefined();
    expect(live.memoryPrompt).toBe("");
    const messages = await useChatStore.getState().getMessagesWithMemory();
    expect(messages.map((m) => m.content)).toContain("before");
    const concurrent = { ...olderClear, contextBoundaryVersion: version };
    expect(
      mergeAppState(withChats(live), withChats(concurrent))[StoreKey.Chat]
        .sessions[0].clearContextIndex,
    ).toBe(2);
    const latest = { ...live };
    setContextBoundary(latest, true);
    latest.clearContextIndex = 1;
    expect(
      mergeAppState(withChats(olderClear), withChats(latest))[StoreKey.Chat]
        .sessions[0].clearContextIndex,
    ).toBe(1);
    setLocalAppState(mergeAppState(withChats(live), withChats(latest)));
    const after = await useChatStore.getState().getMessagesWithMemory();
    expect(after.map((m) => m.content)).not.toContain("before");
  },
);

test("old backups remove only unchanged retired built-in context before the next request", async () => {
  const session = useChatStore.getState().ensureCurrentSessionSaved();
  const preset = createMessage({
    id: "mentor-1",
    role: "assistant",
    content: "我已经准备好了。",
  });
  const edited = { ...preset, content: "User revision" };
  const custom = { ...preset, id: "custom", content: "Pinned message" };
  const mask = {
    ...session.mask,
    builtin: true,
    syncGlobalConfig: false,
    modelConfig: { ...session.mask.modelConfig, model: "gpt-6.3-astra" },
    context: [preset, edited, custom],
  };
  const imported = {
    ...session,
    mask,
    id: "remote",
    messages: [createMessage({ content: "question" })],
  };
  const other = {
    ...imported,
    id: "custom",
    mask: { ...mask, builtin: false },
  };
  const merged = mergeAppState(withChats(), withChats(imported, other));
  expect(
    merged[StoreKey.Chat].sessions.find((s) => s.id === "custom")?.mask.context,
  ).toEqual(mask.context);
  expect(imported.mask.context).toHaveLength(3);
  setLocalAppState(merged);
  const target = useChatStore
    .getState()
    .sessions.find((s) => s.id === "remote")!;
  expect(target.mask).toMatchObject({ ...mask, context: [edited, custom] });
  const messages = await useChatStore
    .getState()
    .getMessagesWithMemory({ session: target });
  expect(messages.map((m) => m.content)).toEqual(
    expect.arrayContaining([edited.content, custom.content]),
  );
  expect(messages.map((m) => m.content)).not.toContain(preset.content);
});

test.each([false, true])(
  "a deleted cleared message remains outside history after importing old backups (reverse=%s)",
  async (reverse) => {
    const session = useChatStore.getState().ensureCurrentSessionSaved();
    const message = (content: string) =>
      createMessage({
        role: "user",
        content,
        date: "2026-12-12T00:00:00.000Z",
      });
    const a = message("A"),
      b = message("B"),
      c = message("C");
    session.messages = [a, b];
    const old = withChats({ ...session, messages: [a, b] });
    setContextBoundary(session, true);
    session.messages.push(c);
    removeChatMessage(session, b.id);
    // A round trip with no copy of B must not lose its cleared identity.
    const between = mergeAppState(
      withChats(session),
      withChats({ ...session }),
    );
    const updated = JSON.parse(JSON.stringify(between));
    setLocalAppState(
      reverse ? mergeAppState(old, updated) : mergeAppState(updated, old),
    );
    const live = useChatStore.getState().currentSession();
    const contents = async () =>
      (await useChatStore.getState().getMessagesWithMemory())
        .filter((m) => m.role === "user")
        .map((m) => m.content);
    expect(await contents()).toEqual(["C"]);
    const restored = { ...live };
    setContextBoundary(restored, false);
    setLocalAppState(mergeAppState(withChats(live), withChats(restored)));
    expect(await contents()).toEqual(["A", "B", "C"]);
  },
);
