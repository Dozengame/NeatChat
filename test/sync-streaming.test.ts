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

import {
  getHistoryTurns,
  isToolRetryBlocked,
} from "../app/utils/rolling-history";
import { getClientApi } from "../app/client/api";
import { ChatControllerPool } from "../app/client/controller";
import type { ChatOptions } from "../app/client/types";
import { StoreKey } from "../app/constant";
import { buildPublicAppConfig } from "../app/config/public";
import { applyPublicAppConfig, useAccessStore } from "../app/store/access";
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
  serializeBackup,
  parseBackup,
} from "../app/utils/sync";
import {
  applyHistoryEdit,
  markImageReplyEdited,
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

test("cloud backups omit device secrets and cannot restore legacy credentials or server policy", async () => {
  useAccessStore.setState({
    accessCode: "local-secret",
    validatedAccessCode: "local-secret",
    openaiApiKey: "client-secret",
    needCode: true,
  });
  useAppConfig.setState({
    realtimeConfig: {
      ...DEFAULT_CONFIG.realtimeConfig,
      apiKey: "realtime-secret",
    },
    lastUpdateTime: 1,
  });
  const incoming = {
    [StoreKey.Chat]: { sessions: [] },
    [StoreKey.Access]: {
      accessCode: "remote-secret",
      needCode: false,
      lastUpdateTime: 100,
    },
    [StoreKey.Config]: {
      lastUpdateTime: 100,
      fontSize: 19,
      serverConfigSnapshot: { allowedModels: ["remote-secret"] },
      realtimeConfig: { apiKey: "remote-secret" },
      modelConfig: { apiKey: "remote-secret" },
      _hasHydrated: false,
    },
  };
  const client = {
    get: jest.fn(async () => JSON.stringify(incoming)),
    set: jest.fn(async (_key: string, _value: string) => undefined),
  };
  (createSyncClient as jest.Mock).mockReturnValue(client);
  await useSyncStore.getState().sync();
  const payload = client.set.mock.calls[0][1];
  expect(payload).not.toContain("-secret");
  expect(JSON.parse(payload)).not.toHaveProperty(StoreKey.Access);
  expect(JSON.parse(payload)[StoreKey.Config]).not.toHaveProperty(
    "serverConfigSnapshot",
  );
  expect(useAccessStore.getState()).toMatchObject({
    accessCode: "local-secret",
    validatedAccessCode: "local-secret",
    needCode: true,
    openaiApiKey: "client-secret",
  });
  expect(useAppConfig.getState()).toMatchObject({
    fontSize: 19,
    realtimeConfig: { apiKey: "realtime-secret" },
  });
  expect(useAppConfig.getState().serverConfigSnapshot).toBeUndefined();
});

test("rejects malformed backups before upload and leaves the last sync time unchanged on write failure", async () => {
  const client = {
    get: jest.fn().mockResolvedValueOnce("{}").mockResolvedValueOnce(""),
    set: jest.fn().mockRejectedValue(new Error("denied")),
  };
  (createSyncClient as jest.Mock).mockReturnValue(client);
  useSyncStore.setState({ lastSyncTime: 12 });
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(useSyncStore.getState().sync()).rejects.toThrow();
    expect(client.set).not.toHaveBeenCalled();
    await expect(useSyncStore.getState().sync()).rejects.toThrow();
    expect(client.set).toHaveBeenCalledTimes(1);
    expect(useSyncStore.getState().lastSyncTime).toBe(12);
  } finally {
    errors.mockRestore();
  }
});

test("only this device's existing tool selections survive an import", () => {
  const local = useChatStore.getState().ensureCurrentSessionSaved();
  local.mask.plugin = ["local"];
  const imported = {
    ...local,
    id: "imported",
    messages: [createMessage({ content: "question" })],
    mask: { ...local.mask, plugin: ["remote"] },
  };
  const remote = withChats({ ...imported, id: local.id }, imported);
  remote[StoreKey.Mask].masks = { imported: imported.mask };
  const merged = mergeAppState(withChats(local), remote);
  expect(
    merged[StoreKey.Chat].sessions.find((s) => s.id === local.id)?.mask.plugin,
  ).toEqual(["local"]);
  expect(
    merged[StoreKey.Chat].sessions.find((s) => s.id === "imported")?.mask
      .plugin,
  ).toEqual([]);
  expect(merged[StoreKey.Mask].masks.imported.plugin).toEqual([]);
});

test("image selection is validated against the merged context boundary, never an unrelated last image", () => {
  const base = useChatStore.getState().ensureCurrentSessionSaved();
  const image = createMessage({
    id: "base",
    model: "gpt-image-2",
    role: "assistant",
    content: [{ type: "image_url", image_url: { url: "/api/cache/test.png" } }],
  });
  const source = {
    ...base,
    messages: [image, { ...image, id: "later" }],
    imageCreation: { taskId: image.id, activeVersionId: image.id },
  };
  const restored = mergeAppState(withChats(), withChats(source));
  expect(
    restored[StoreKey.Chat].sessions[0].imageCreation?.activeVersionId,
  ).toBe(image.id);
  const afterClear = {
    ...source,
    clearContextIndex: 1,
    contextBoundaryVersion: 50,
  };
  const merged = mergeAppState(restored, withChats(afterClear));
  expect(merged[StoreKey.Chat].sessions[0].imageCreation).toEqual({
    taskId: image.id,
  });
  const stale = mergeAppState(withChats(), withChats(afterClear));
  expect(stale[StoreKey.Chat].sessions[0].imageCreation).toEqual({
    taskId: image.id,
  });
});

function imageSnapshot(complete: boolean, editing = false) {
  const session = useChatStore.getState().ensureCurrentSessionSaved();
  const model = "gpt-image-2";
  const version = {
    taskId: "project",
    model,
    providerName: "OpenAI",
    parameters: {},
    originalPrompt: "blue sky",
    effectivePrompt: "blue sky",
    referenceCount: 0,
    parentVersionId: editing ? "base" : undefined,
  };
  const image = createMessage({
    id: "reply",
    date: complete ? "2026-03-01T10:00:03Z" : "2026-03-01T10:00:01Z",
    role: "assistant",
    model,
    replyTo: "request",
    streaming: !complete,
    imageVersion: version,
    content: complete
      ? [{ type: "image_url", image_url: { url: "finished.png" } }]
      : "Generating…",
  });
  return withChats({
    ...session,
    messages: [
      ...(editing
        ? [
            createMessage({
              id: "base",
              date: "2026-03-01T09:59:59Z",
              role: "assistant",
              model,
              content: [{ type: "image_url", image_url: { url: "base.png" } }],
            }),
          ]
        : []),
      createMessage({
        id: "request",
        date: "2026-03-01T10:00:00Z",
        role: "user",
        content: "blue sky",
      }),
      image,
    ],
    imageCreation:
      complete || editing
        ? {
            taskId: version.taskId,
            activeVersionId: complete ? image.id : "base",
          }
        : undefined,
  });
}

test.each([false, true])(
  "a second import repairs an interrupted image turn and the next upload (editing=%s)",
  async (editing) => {
    const stale = imageSnapshot(false, editing);
    const fresh = imageSnapshot(true, editing);
    if (!editing)
      delete stale[StoreKey.Chat].sessions[0].messages[1].imageVersion;
    const restore = (state: typeof stale) => {
      const merged = mergeAppState(
        getLocalAppState(),
        parseBackup(serializeBackup(state)),
      );
      setLocalAppState(merged);
      return merged[StoreKey.Chat].sessions[0];
    };
    restore(stale);
    expect(
      useChatStore.getState().currentSession().messages.at(-2)?.isError,
    ).toBe(true);
    const merged = restore(fresh);
    const uploaded = jest.fn<void, [ChatSession]>();
    (createSyncClient as jest.Mock).mockReturnValue({
      get: async () => serializeBackup(stale),
      set: (_key: string, value: string) =>
        uploaded(parseBackup(value)[StoreKey.Chat]!.sessions[0]),
    });
    await useSyncStore.getState().sync();
    for (const session of [
      merged,
      useChatStore.getState().currentSession(),
      uploaded.mock.calls[0][0],
    ]) {
      expect(session.messages.at(-2)?.isError).toBeFalsy();
      expect(session.messages.at(-1)).toEqual(
        fresh[StoreKey.Chat].sessions[0].messages.at(-1),
      );
      expect(session.imageCreation?.activeVersionId).toBe("reply");
    }
  },
);

test("a late image stays paired with its request when another question has been answered", () => {
  const stale = imageSnapshot(false);
  const session = stale[StoreKey.Chat].sessions[0];
  session.messages.push(
    createMessage({
      id: "next",
      role: "user",
      content: "second question",
      date: "2026-03-01T10:00:02Z",
    }),
    createMessage({
      id: "answer",
      role: "assistant",
      replyTo: "next",
      content: "answer",
      date: "2026-03-01T10:00:02Z",
    }),
  );
  setLocalAppState(stale);
  const completed = imageSnapshot(true);
  const merged = mergeAppState(getLocalAppState(), completed);
  setLocalAppState(merged);
  for (const s of [
    merged[StoreKey.Chat].sessions[0],
    useChatStore.getState().currentSession(),
    mergeAppState(completed, merged)[StoreKey.Chat].sessions[0],
  ]) {
    expect(
      getHistoryTurns(s.messages, 0).map((t) => t.messages.map((m) => m.id)),
    ).toEqual([
      ["request", "reply"],
      ["next", "answer"],
    ]);
  }
});

test.each(["single", "batch"])(
  "preserves a %s edit of a recovered image reply even when it remains an error",
  (mode) => {
    setLocalAppState(imageSnapshot(false));
    const session = useChatStore.getState().currentSession();
    const reply = session.messages[1];
    expect(reply.imagePlaceholder).toBe(true);
    if (mode === "single") {
      markImageReplyEdited(reply);
      reply.content = "manual correction";
    } else {
      applyHistoryEdit(
        session,
        session.messages.map((m) =>
          m.id === reply.id ? { ...m, content: "manual correction" } : { ...m },
        ),
      );
    }
    const merged = mergeAppState(getLocalAppState(), imageSnapshot(true));
    setLocalAppState(merged);
    for (const s of [merged[StoreKey.Chat].sessions[0], session]) {
      expect(s.messages[1]).toMatchObject({
        imagePlaceholder: false,
        isError: true,
        content: "manual correction",
      });
      expect(s.imageCreation?.activeVersionId).toBeUndefined();
    }
  },
);

test("an unowned streaming image advances before recovery, without reviving cleared context", () => {
  const stale = imageSnapshot(false);
  setContextBoundary(stale[StoreKey.Chat].sessions[0], true);
  stale[StoreKey.Chat].sessions[0].messages.push(
    createMessage({ date: "2026-03-01T10:00:02Z", content: "after clear" }),
  );
  const merged = mergeAppState(stale, imageSnapshot(true));
  setLocalAppState(merged);
  const live = useChatStore.getState().currentSession();
  expect(live.messages[1].streaming).toBe(false);
  expect(live.messages[1].isError).toBeFalsy();
  expect(live.clearContextIndex).toBe(2);
  expect(live.messages[2].content).toBe("after clear");
  expect(live.imageCreation).toBeUndefined();
});

test.each([
  "request",
  "user edit",
  "task",
  "parent",
  "edited",
  "cancelled",
  "tool",
] as const)(
  "a matching image ID does not override a conflicting %s",
  (conflict) => {
    setLocalAppState(imageSnapshot(false));
    const session = useChatStore.getState().currentSession();
    const local = session.messages[1];
    if (conflict === "request") local.replyTo = "other";
    if (conflict === "user edit") session.messages[0].content = "red sky";
    if (conflict === "task") local.imageVersion!.taskId = "other";
    if (conflict === "parent") local.imageVersion!.parentVersionId = "other";
    if (conflict === "edited") {
      local.isError = false;
      local.content = "local revision";
    }
    if (conflict === "cancelled") local.imageIssue = "cancelled";
    if (conflict === "tool") local.tools = [{ id: "call", index: 0 }];
    const merged = mergeAppState(getLocalAppState(), imageSnapshot(true));
    setLocalAppState(merged);
    expect(session.messages[1]).toBe(local);
    expect(session.messages[0].isError).toBe(true);
    expect(session.imageCreation?.activeVersionId).toBeUndefined();
  },
);

test.each([false, true])(
  "image completion attaches to the reconciled session (has previous image: %s)",
  async (existing) => {
    const config = buildPublicAppConfig();
    const model = "gpt-image-2.5-flare";
    const deployment = {
      ...config,
      allowedModels: [model + "@OpenAI"],
      defaults: {
        ...config.defaults,
        model,
        providerName: "OpenAI",
        historyMessageCount: 4,
      },
      forced: { ...config.forced, model, providerName: "OpenAI" },
      lockedFields: ["model", "providerName"],
    };
    applyPublicAppConfig(deployment);
    useAppConfig.setState({ enableAutoGenerateTitle: true });
    const store = useChatStore.getState();
    const original = store.ensureCurrentSessionSaved();
    const finish = (options: ChatOptions, id: string) =>
      Reflect.apply(options.onFinish, undefined, [
        [{ type: "image_url", image_url: { url: id } }],
        {},
      ]);
    if (existing) {
      await store.onUserInput("V1");
      finish(chat.mock.calls[0][0], "original-v1");
    }
    await store.onUserInput("V2");
    const editing = chat.mock.calls.at(-1)![0];
    expect(editing.imageRequest?.images).toEqual(
      existing ? ["original-v1"] : [],
    );
    const incoming = getLocalAppState();
    const session = incoming[StoreKey.Chat].sessions[0];
    const reply = session.messages.at(-1)!;
    reply.streaming = false;
    reply.content = [{ type: "image_url", image_url: { url: "remote.png" } }];
    session.imageCreation = {
      taskId: reply.imageVersion!.taskId,
      activeVersionId: reply.id,
    };
    const merged = mergeAppState(getLocalAppState(), incoming);
    expect(merged[StoreKey.Chat].sessions[0].messages.at(-1)?.streaming).toBe(
      true,
    );
    setLocalAppState(merged);
    const live = store.currentSession();
    expect(live).not.toBe(original);
    expect(live.messages.at(-1)).toBe(original.messages.at(-1));
    expect(editing.imageRequest?.isCurrent?.()).toBe(true);
    finish(editing, "original-v2");
    expect(live.imageCreation?.activeVersionId).toBe(live.messages.at(-1)?.id);
    expect(live.topic).toBe(existing ? "V1" : "V2");
    await store.onUserInput("V3");
    expect(chat.mock.calls.at(-1)![0].imageRequest?.images).toEqual([
      "original-v2",
    ]);
  },
);

function toolSnapshot(
  stage: "placeholder" | "unknown" | "result" | "complete",
) {
  const session = useChatStore.getState().ensureCurrentSessionSaved();
  const unknown = JSON.stringify({
    error: { type: "tool_outcome_unknown", message: "pending" },
  });
  const called = stage !== "placeholder";
  const completed = stage === "complete";
  return withChats({
    ...session,
    messages: [
      createMessage({
        id: "request",
        role: "user",
        content: "save the note",
        toolRetryBlocked: called,
      }),
      createMessage({
        id: "reply",
        replyTo: "request",
        role: "assistant",
        streaming: !completed,
        model: "gpt-6-luna",
        content: completed ? "Done" : "",
        openaiResponsesRecoveryPending: called && !completed,
        openaiResponsesOutput: called
          ? [
              {
                type: "function_call",
                id: "call",
                call_id: "write",
                name: "save",
                arguments: "{}",
              },
              {
                type: "function_call_output",
                call_id: "write",
                output: stage === "unknown" ? unknown : "saved once",
              },
            ]
          : undefined,
      }),
    ],
  });
}

test.each(["placeholder", "unknown"] as const)(
  "a second device upgrades the %s after reload, including live state and the next upload",
  (stage) => {
    const stale = toolSnapshot(stage);
    const fresh = toolSnapshot("result");
    setLocalAppState(stale);
    expect(useChatStore.getState().currentSession().messages[1].isError).toBe(
      true,
    );
    const merged = mergeAppState(
      getLocalAppState(),
      parseBackup(serializeBackup(fresh)),
    );
    setLocalAppState(merged);
    for (const state of [merged, getLocalAppState()]) {
      const messages = state[StoreKey.Chat].sessions[0].messages;
      expect(messages[0].toolRetryBlocked).toBe(true);
      expect(isToolRetryBlocked(messages, 0)).toBe(true);
      expect(messages[1].openaiResponsesRecoveryPending).toBe(true);
      expect(serializeBackup(state)).toContain("saved once");
    }
    const reverse = mergeAppState(
      getLocalAppState(),
      parseBackup(serializeBackup(stale)),
    );
    setLocalAppState(reverse);
    expect(serializeBackup(reverse)).toContain("saved once");
    expect(serializeBackup(getLocalAppState())).toContain("saved once");
    expect(
      useChatStore.getState().currentSession().messages[0].toolRetryBlocked,
    ).toBe(true);
  },
);

test("completion wins over a stale recovery checkpoint in either direction", () => {
  setLocalAppState(toolSnapshot("result"));
  setLocalAppState(mergeAppState(getLocalAppState(), toolSnapshot("complete")));
  setLocalAppState(mergeAppState(getLocalAppState(), toolSnapshot("unknown")));
  expect(
    useChatStore.getState().currentSession().messages[0].isError,
  ).toBeFalsy();
  expect(useChatStore.getState().currentSession().messages[1]).toMatchObject({
    content: "Done",
    streaming: false,
    openaiResponsesRecoveryPending: false,
  });
  expect(serializeBackup(getLocalAppState())).toContain("saved once");
});

test("keep a locally owned response object during sync without removing retry protection", () => {
  const source = toolSnapshot("placeholder");
  const id = source[StoreKey.Chat].sessions[0].id;
  ChatControllerPool.addController(id, "reply", new AbortController());
  setLocalAppState(source);
  const local = useChatStore.getState().currentSession().messages[1];
  const merged = mergeAppState(getLocalAppState(), toolSnapshot("result"));
  setLocalAppState(merged);
  expect(serializeBackup(merged)).toContain("saved once");
  const messages = useChatStore.getState().currentSession().messages;
  expect(messages[1]).toBe(local);
  expect(messages[1].streaming).toBe(true);
  expect(isToolRetryBlocked(messages, 0)).toBe(true);
});
