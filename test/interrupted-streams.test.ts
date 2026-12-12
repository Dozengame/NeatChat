jest.mock("nanoid", () => {
  let nextId = 0;
  return { nanoid: () => `request-${nextId++}` };
});
jest.mock("../app/mcp/actions", () => ({
  isMcpEnabled: jest.fn(async () => false),
}));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));
jest.mock("../app/store/prompt", () => ({
  usePromptStore: { getState: () => ({ prompts: {} }), setState: jest.fn() },
}));

import { getClientApi } from "../app/client/api";
import {
  ChatControllerPool,
  recoverInterruptedStreams,
} from "../app/client/controller";
import { StoreKey } from "../app/constant";
import { createMessage, useChatStore } from "../app/store/chat";
import { getHistoryTurns } from "../app/utils/rolling-history";
import { getLocalAppState, setLocalAppState } from "../app/utils/sync";

beforeEach(() => {
  ChatControllerPool.controllers = {};
  useChatStore.setState({
    sessions: [],
    currentSessionIndex: -1,
    temporarySession: undefined,
  });
});

afterEach(() => {
  ChatControllerPool.stopAll();
  ChatControllerPool.controllers = {};
});

test("a current-version reload immediately closes an orphan and excludes the unanswered question", async () => {
  const session = useChatStore.getState().ensureCurrentSessionSaved();
  const { persist } = useChatStore;
  const options = persist.getOptions();
  const snapshot = {
    ...session,
    messages: [
      createMessage({ role: "user", content: "unfinished question" }),
      createMessage({ role: "assistant", streaming: true }),
    ],
  };
  try {
    persist.setOptions({
      storage: {
        getItem: async () => ({
          version: options.version,
          state: { ...useChatStore.getState(), sessions: [snapshot] },
        }),
        setItem: jest.fn(),
        removeItem: jest.fn(),
      },
    });
    await persist.rehydrate();
    const restored = useChatStore.getState().currentSession();
    expect(restored.messages).toMatchObject([
      { isError: true, content: "unfinished question" },
      {
        isError: true,
        streaming: false,
        content: "",
      },
    ]);
    expect(getHistoryTurns(restored.messages, 0)[0].messages).toHaveLength(0);
    expect(recoverInterruptedStreams(restored)).toBe(false);
  } finally {
    persist.setOptions(options);
  }
});

test("preflight is registered before the queued response is observed", async () => {
  (getClientApi as jest.Mock).mockReturnValue({ llm: { chat: jest.fn() } });
  const observed: boolean[] = [];
  const unsubscribe = useChatStore.subscribe((state) => {
    const session = state.sessions[0];
    const message = session?.messages.at(-1);
    if (message?.streaming)
      observed.push(ChatControllerPool.isActive(session.id, message.id));
  });
  try {
    await useChatStore.getState().onUserInput("hello");
    expect(observed[0]).toBe(true);
  } finally {
    unsubscribe();
  }
});

test("sync preserves long-running local requests but closes a copied stream in another session without losing tools", () => {
  const local = useChatStore.getState().ensureCurrentSessionSaved();
  const controller = new AbortController();
  const reply = createMessage({
    role: "assistant",
    streaming: true,
    content: "part",
    date: "2000-01-01",
  });
  local.messages = [
    createMessage({ role: "user", content: "question" }),
    reply,
  ];
  ChatControllerPool.addController(local.id, reply.id, controller);
  const snapshot = getLocalAppState();
  const tools = {
    openaiResponsesRecoveryPending: true,
    openaiResponsesOutput: [
      {
        type: "function_call",
        call_id: "saved",
        name: "lookup",
        arguments: "{}",
      },
      { type: "function_call_output", call_id: "saved", output: "done" },
    ],
    tools: [{ id: "saved", content: "done" }],
  };
  const copy = { ...reply, ...tools };
  snapshot[StoreKey.Chat].sessions.push({
    ...local,
    id: "other",
    messages: [copy],
  });
  setLocalAppState(snapshot);
  const [current, other] = useChatStore.getState().sessions;
  expect(current.messages[1]).toBe(reply);
  expect(reply.streaming).toBe(true);
  expect(other.messages[0]).toMatchObject({
    ...tools,
    streaming: false,
    isError: true,
    content: "part",
  });
  expect(copy.streaming).toBe(true);
  expect(ChatControllerPool.isActive(other.id, reply.id)).toBe(false);
  expect(ChatControllerPool.isActive(current.id, reply.id)).toBe(true);
  controller.abort();
  expect(ChatControllerPool.isActive(current.id, reply.id)).toBe(false);
  expect(recoverInterruptedStreams(current)).toBe(false);
  expect(reply.isError).toBeUndefined();
});
