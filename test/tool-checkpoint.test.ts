jest.mock("nanoid", () => {
  let n = 0;
  return { nanoid: () => "checkpoint-" + ++n };
});
jest.mock("../app/mcp/actions", () => ({
  isMcpEnabled: jest.fn(async () => false),
}));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));
jest.mock("../app/components/ui-lib-actions", () => ({ showToast: jest.fn() }));
import { getClientApi } from "../app/client/api";
import {
  runOpenAIResponsesToolLoop,
  type ResponsesFunctionCall,
} from "../app/client/platforms/openai-responses-tools";
import {
  ChatControllerPool,
  recoverInterruptedStreams,
} from "../app/client/controller";
import type { ChatOptions } from "../app/client/types";
import { rawIndexedDBStorage } from "../app/utils/indexedDB-storage";
import {
  createMessage,
  useChatStore,
  type ChatSession,
} from "../app/store/chat";
import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import {
  isToolRetryBlocked,
  hasClosedResponsesFunctionTrace,
} from "../app/utils/rolling-history";
import { ServiceProvider, StoreKey } from "../app/constant";
import { showToast } from "../app/components/ui-lib-actions";
import Locale from "../app/locales";

const call = (id: string): ResponsesFunctionCall => ({
  type: "function_call",
  id: "fc_" + id,
  call_id: id,
  name: "write",
  arguments: JSON.stringify({ id }),
});
const client = jest.fn<Promise<void>, [ChatOptions]>();
const store = () => useChatStore.getState();
const getSaved = async (): Promise<ChatSession> => {
  const saved = await rawIndexedDBStorage.getItem(StoreKey.Chat);
  return JSON.parse(saved!).state.sessions[0];
};

beforeEach(() => {
  jest.clearAllMocks();
  ChatControllerPool.controllers = {};
  useAppConfig.setState({
    ...DEFAULT_CONFIG,
    enableAutoGenerateTitle: false,
    modelConfig: {
      ...DEFAULT_CONFIG.modelConfig,
      model: "gpt-6-luna",
      providerName: ServiceProvider.OpenAI,
      sendMemory: false,
    },
  });
  useChatStore.setState({
    sessions: [],
    currentSessionIndex: -1,
    temporarySession: undefined,
    _hasHydrated: true,
  });
  (getClientApi as jest.Mock).mockReturnValue({ llm: { chat: client } });
  client.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  ChatControllerPool.stopAll();
});

async function runTurn() {
  await store().onUserInput("save this note");
  const callbacks = client.mock.calls[0][0];
  const controller = new AbortController();
  callbacks.onController?.(controller);
  return {
    callbacks,
    controller,
    initialPayload: { model: callbacks.config.model, input: "save this note" },
  };
}

test("the actual persisted chat can recover the tool result during a slow continuation without replaying the write", async () => {
  const turn = await runTurn();
  const invocation = call("first");
  const reasoning = {
    type: "reasoning",
    id: "rs_1",
    encrypted_content: "opaque",
  };
  let duringWrite: ChatSession | undefined;
  let duringContinuation: ChatSession | undefined;
  const execute = jest.fn(async () => {
    duringWrite = await getSaved();
    return "saved once";
  });
  await runOpenAIResponsesToolLoop({
    ...turn,
    executors: { write: execute },
    sendRound: async (request) => {
      if (typeof request.input === "string")
        return {
          id: "resp_1",
          text: "",
          calls: [invocation],
          output: [reasoning, invocation],
        };
      duringContinuation = await getSaved();
      return { id: "resp_2", text: "complete", calls: [], output: [] };
    },
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(duringWrite?.messages[0].toolRetryBlocked).toBe(true);
  expect(duringWrite?.messages[1]).toMatchObject({
    streaming: true,
    openaiResponsesRecoveryPending: true,
    openaiResponsesOutput: [
      reasoning,
      invocation,
      {
        type: "function_call_output",
        call_id: "first",
        output: expect.stringContaining("tool_outcome_unknown"),
      },
    ],
  });
  expect(duringContinuation?.messages[1]).toMatchObject({
    streaming: true,
    openaiResponsesRecoveryPending: true,
    openaiResponsesOutput: [
      reasoning,
      invocation,
      { type: "function_call_output", call_id: "first", output: "saved once" },
    ],
  });
  expect(
    store().currentSession().messages[1].openaiResponsesRecoveryPending,
  ).toBe(false);
  const restored = duringContinuation!;
  expect(recoverInterruptedStreams(restored)).toBe(true);
  expect(hasClosedResponsesFunctionTrace(restored.messages[1])).toBe(true);
  useChatStore.setState({ sessions: [restored], currentSessionIndex: 0 });
  await store().onUserInput("save this note", [], false, {
    retryOf: restored.messages[0].id,
  });
  expect(client).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith(
    Locale.Chat.Actions.RetryToolTraceBlocked,
  );
  await store().onUserInput("continue");
  expect(client.mock.calls[1][0].allowTools).toBe(false);
  expect(client.mock.calls[1][0].openaiResponsesRecoveryPending).toBe(true);
  expect(JSON.stringify(client.mock.calls[1][0].messages)).toContain(
    "saved once",
  );
  expect(execute).toHaveBeenCalledTimes(1);
});

test("a fast sibling is persisted while the other result is still unknown", async () => {
  const turn = await runTurn();
  const calls = [call("fast"), call("slow")];
  const snapshots: unknown[][] = [];
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const loop = runOpenAIResponsesToolLoop({
    ...turn,
    callbacks: {
      ...turn.callbacks,
      onToolCheckpoint: async (metadata) => {
        await turn.callbacks.onToolCheckpoint!(metadata);
        snapshots.push((await getSaved()).messages[1].openaiResponsesOutput!);
        if (snapshots.length === 2) release();
      },
    },
    executors: {
      write: async (args) => {
        if (args.id === "slow") await wait;
        return args.id + " result";
      },
    },
    sendRound: async (payload) =>
      typeof payload.input === "string"
        ? { id: "one", text: "", output: calls, calls }
        : { id: "two", text: "done", output: [], calls: [] },
  });
  await loop;
  expect(snapshots[1]).toEqual([
    ...calls,
    expect.objectContaining({ call_id: "fast", output: "fast result" }),
    expect.objectContaining({
      call_id: "slow",
      output: expect.stringContaining("tool_outcome_unknown"),
    }),
  ]);
  expect(snapshots[2]).toEqual([
    ...calls,
    expect.objectContaining({ call_id: "fast", output: "fast result" }),
    expect.objectContaining({ call_id: "slow", output: "slow result" }),
  ]);
});

test("persistence failure before dispatch prevents any external execution", async () => {
  const turn = await runTurn();
  const execute = jest.fn();
  const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
  jest
    .spyOn(rawIndexedDBStorage, "setItem")
    .mockRejectedValueOnce(new Error("disk full"));
  await runOpenAIResponsesToolLoop({
    ...turn,
    executors: { write: execute },
    sendRound: async () => ({
      id: "first",
      text: "",
      calls: [call("one")],
      output: [call("one")],
    }),
  });
  expect(execute).not.toHaveBeenCalled();
  expect(store().currentSession().messages.at(-1)?.isError).toBe(true);
  errorLog.mockRestore();
});

test("legacy interrupted UI-only calls block retry even without native output", () => {
  const user = createMessage({ role: "user", content: "write" });
  const reply = createMessage({
    role: "assistant",
    streaming: true,
    tools: [{ id: "old", type: "function" }],
  });
  const legacy = { id: "legacy", messages: [user, reply] };
  recoverInterruptedStreams(legacy);
  expect(isToolRetryBlocked(legacy.messages, 0)).toBe(true);
  expect(
    isToolRetryBlocked([user, createMessage({ role: "assistant" })], 0),
  ).toBe(false);
});
