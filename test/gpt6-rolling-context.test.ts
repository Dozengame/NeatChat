jest.mock("nanoid", () => ({ nanoid: () => "rolling-id" }));
jest.mock("../app/mcp/actions", () => ({
  isMcpEnabled: jest.fn(async () => false),
}));
jest.mock("../app/client/api", () => ({
  getClientApi: jest.fn(),
}));

import { getClientApi } from "../app/client/api";
import type { ChatOptions } from "../app/client/types";
import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import {
  useChatStore,
  type ChatMessage,
  type ChatSession,
} from "../app/store/chat";
import { estimateHistoryMessage } from "../app/utils/rolling-history";
import { measureOpenAIReasoningTokens } from "../app/utils/context-budget";
import Locale from "../app/locales";

const models = [
  "gpt-6-luna",
  "gpt-6-sol",
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
];
const provider = getClientApi as jest.Mock;

function fixture(model = "gpt-6.2-sol", turns = 6, length = 500) {
  const session = useChatStore.getState().currentSession();
  session.mask.modelConfig = {
    ...useAppConfig.getState().modelConfig,
    model: model as any,
    contextBudgetTokens: 16384,
  };
  session.mask.context = [];
  session.mask.modelConfigMeta = {};
  session.customInstructions = undefined;
  session.messages = Array.from({ length: turns * 2 }, (_, i) => ({
    id: "msg-" + i,
    role: i % 2 === 0 ? "user" : "assistant",
    content: String(i) + "A".repeat(length),
    date: "",
  })) as ChatMessage[];
  return session;
}

function estimate(session: ChatSession) {
  return session.messages.reduce(
    (n, message) => n + estimateHistoryMessage(message),
    0,
  );
}

function requestCapture() {
  let publish!: (options: ChatOptions) => void;
  const started = new Promise<ChatOptions>((resolve) => {
    publish = resolve;
  });
  const chat = jest.fn(async (options: ChatOptions) => publish(options));
  provider.mockReturnValue({ llm: { chat } });
  return { started, chat };
}

beforeEach(() => {
  jest.clearAllMocks();
  useAppConfig.setState({
    ...DEFAULT_CONFIG,
    enableAutoGenerateTitle: false,
    modelConfig: {
      ...DEFAULT_CONFIG.modelConfig,
      reasoningContext: "auto",
      enableInjectSystemPrompts: false,
      historyMessageCount: 4,
    },
  });
  useChatStore.setState({
    sessions: [],
    temporarySession: undefined,
    currentSessionIndex: -1,
  });
});

test.each(models)(
  "%s preserves all ten short turns within the ordinary budget",
  async (model) => {
    const session = fixture(model, 10, 7);
    const messages = await useChatStore
      .getState()
      .getMessagesWithMemory({ session });
    expect(messages).toEqual(session.messages);
    expect(provider).not.toHaveBeenCalled();
  },
);

test.each(["gpt-6-luna", "gpt-6.2-sol"])(
  "%s uses measured reasoning costs for ten short answers and still compacts long text",
  async (model) => {
    const session = fixture(model, 0);
    const store = useChatStore.getState();
    for (let i = 0; i < 10; i++) {
      const size = i % 2 === 0 ? 2788 : 2892;
      const measured = i % 2 === 0 ? 17 : 9;
      const cipher = String(i).padEnd(size, "X");
      const output = [
        { type: "reasoning", encrypted_content: cipher, summary: [] },
        {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "OK" }],
        },
      ];
      session.messages.push(
        { id: "u" + i, role: "user", content: "Reply OK.", date: "" },
        {
          id: "a" + i,
          role: "assistant",
          model,
          content: "OK",
          date: "",
          openaiResponsesOutput: output,
          openaiContinuation: {
            prefix: "fixture-" + i,
            baseEffort: "xhigh",
            effort: "xhigh",
            contextTokens: 856,
            reasoningTokenCounts: measureOpenAIReasoningTokens(output, {
              output_tokens: measured + 3,
              output_tokens_details: { reasoning_tokens: measured },
            }),
          },
        } as ChatMessage,
      );
      await store.summarizeSession(false, session);
      expect(await store.getMessagesWithMemory({ session })).toEqual(
        session.messages,
      );
      expect(provider).not.toHaveBeenCalled();
    }
    expect(session.lastSummarizeIndex).toBe(0);
    session.messages[0].content = "A".repeat(50000);
    expect(estimate(session)).toBeGreaterThan(12288);
    expect(estimate(session)).toBeLessThan(16384);
    const { chat, started } = requestCapture();
    await store.summarizeSession(false, session);
    const summary = await started;
    expect(chat).toHaveBeenCalledTimes(1);
    summary.onFinish("The earlier exchange was about A.", {
      status: 200,
    } as Response);
    expect(session.lastSummarizeIndex).toBeGreaterThan(0);
  },
);

test("schedules one rolling summary, commits an exact prefix and preserves the transcript", async () => {
  const session = fixture();
  const original = session.messages.slice();
  const budget = Math.ceil(estimate(session) / 0.85);
  session.mask.modelConfig.contextBudgetTokens = budget;
  const { started, chat } = requestCapture();
  const prepare = () =>
    useChatStore.getState().getMessagesWithMemory({ session });
  const [first, second] = await Promise.all([prepare(), prepare()]);
  const req = await started;
  expect(first).toEqual(original);
  expect(second).toEqual(original);
  expect(chat).toHaveBeenCalledTimes(1);
  const source = req.messages.slice(0, -1);
  expect(source).toEqual(original.slice(0, source.length));
  expect(source.length).toBeGreaterThan(0);
  expect(source.length).toBeLessThan(original.length);
  expect(source.length % 2).toBe(0);
  req.onUpdate?.("incomplete", "");
  expect(session.memoryPrompt).toBe("");
  req.onFinish("Keep quantity = 42.", { status: 200 } as Response);
  expect(session.lastSummarizeIndex).toBe(source.length);
  expect(session.messages).toEqual(original);
  const next = await prepare();
  expect(next[0]).toMatchObject({
    role: "assistant",
    content: expect.stringContaining("quantity = 42"),
  });
  expect(next.slice(1)).toEqual(original.slice(source.length));

  // Changes can arrive via import/sync without passing an editor callback.
  session.mask.modelConfig.contextBudgetTokens = 16384;
  session.messages[0].content = "Edited earlier numeric constraint";
  expect(await prepare()).toEqual(session.messages);
});

test.each(["edit", "clear", "abort", "failure"] as const)(
  "discards an in-flight summary on %s",
  async (reason) => {
    const session = fixture();
    session.mask.modelConfig.contextBudgetTokens = Math.ceil(
      estimate(session) * 0.8,
    );
    const { started } = requestCapture();
    const controller = new AbortController();
    const request = useChatStore
      .getState()
      .getMessagesWithMemory({ session, signal: controller.signal });
    const result = expect(request).rejects.toThrow();
    const req = await started;
    if (reason === "edit") session.messages[0].content = "edited";
    if (reason === "clear") session.clearContextIndex = session.messages.length;
    if (reason === "abort") controller.abort();
    if (reason === "failure") req.onError?.(new Error("unavailable"));
    req.onFinish("late successful callback", { status: 200 } as Response);
    await result;
    expect(session.lastSummarizeIndex).toBe(0);
    expect(session.memoryPrompt).toBe("");
  },
);

test("waits for compression over budget, then sends only summary and remaining full turns", async () => {
  const session = fixture();
  session.mask.modelConfig.contextBudgetTokens = Math.ceil(
    estimate(session) * 0.8,
  );
  const { started } = requestCapture();
  const prepared = useChatStore.getState().getMessagesWithMemory({ session });
  const req = await started;
  req.onFinish("quantity = 42", { status: 200 } as Response);
  const next = await prepared;
  expect(next[0]?.content).toContain("quantity = 42");
  expect(next.slice(1)).toEqual(
    session.messages.slice(session.lastSummarizeIndex),
  );
  expect(next[1]?.role).toBe("user");
});

test.each(["gpt-6-luna", "gpt-6.2-sol"])(
  "%s summarizes a completed exchange larger than the chat budget before continuing",
  async (model) => {
    const session = fixture(model, 1, 0);
    session.messages[1].content = "长".repeat(12000);
    session.memoryPrompt = "Uncovered legacy memory must not be restored.";
    const original = session.messages.slice();
    expect(estimate(session)).toBeGreaterThan(16384);
    const { started } = requestCapture();
    const prepared = useChatStore.getState().getMessagesWithMemory({
      session,
      pendingUserMessage: {
        id: "next",
        role: "user",
        content: "Continue using quantity = 42.",
        date: "",
      },
    });
    const req = await started;
    expect(req.messages.slice(0, -1)).toEqual(original);
    req.onFinish("Keep quantity = 42.", { status: 200 } as Response);
    const next = await prepared;
    expect(next).toHaveLength(1);
    expect(next[0].content).toContain("quantity = 42");
    expect(session.lastSummarizeIndex).toBe(2);
    expect(session.messages).toEqual(original);
  },
);

test.each(["failure", "edit", "oversized-summary"] as const)(
  "preserves the original oversized exchange after %s",
  async (reason) => {
    const session = fixture("gpt-6-luna", 1, 0);
    session.messages[1].content = "长".repeat(12000);
    const original = session.messages.slice();
    const { started } = requestCapture();
    const prepared = useChatStore.getState().getMessagesWithMemory({ session });
    const rejected = expect(prepared).rejects.toThrow();
    const req = await started;
    if (reason === "failure") req.onError?.(new Error("unavailable"));
    if (reason === "edit") session.messages[0].content = "Edited constraint";
    req.onFinish(
      reason === "oversized-summary"
        ? "长".repeat(6000)
        : "Keep quantity = 42.",
      { status: 200 } as Response,
    );
    await rejected;
    expect(session.lastSummarizeIndex).toBe(0);
    expect(session.memoryPrompt).toBe("");
    expect(session.messages).toEqual(original);
  },
);

test("batches an imported history into contiguous complete exchanges within the summary model capacity", async () => {
  const session = fixture("gpt-6-luna", 2, 0);
  session.messages[1].content = "甲".repeat(300000);
  session.messages[3].content = "乙".repeat(300000);
  const original = session.messages.slice();
  const chat = jest.fn(async (options: ChatOptions) => {
    options.onFinish(`Summary ${chat.mock.calls.length}: quantity = 42.`, {
      status: 200,
    } as Response);
  });
  provider.mockReturnValue({ llm: { chat } });
  const next = await useChatStore.getState().getMessagesWithMemory({ session });
  expect(chat).toHaveBeenCalledTimes(2);
  expect(chat.mock.calls[0][0].messages.slice(0, -1)).toEqual(
    original.slice(0, 2),
  );
  expect(chat.mock.calls[1][0].messages[0].content).toContain("Summary 1");
  expect(chat.mock.calls[1][0].messages.slice(1, -1)).toEqual(
    original.slice(2),
  );
  expect(next).toHaveLength(1);
  expect(next[0].content).toContain("Summary 2");
  expect(session.lastSummarizeIndex).toBe(4);
  expect(session.messages).toEqual(original);
});

test("keeps an exchange that exceeds the summary model capacity and reports the input limit without sending it", async () => {
  const session = fixture("gpt-6-luna", 1, 0);
  session.messages[1].content = "长".repeat(600000);
  const original = session.messages.slice();
  const { chat } = requestCapture();
  expect(Locale.Error.ContextSummaryInputExceeded).toBeTruthy();
  await expect(
    useChatStore.getState().getMessagesWithMemory({ session }),
  ).rejects.toThrow(Locale.Error.ContextSummaryInputExceeded);
  expect(chat).not.toHaveBeenCalled();
  expect(session.lastSummarizeIndex).toBe(0);
  expect(session.memoryPrompt).toBe("");
  expect(session.messages).toEqual(original);
});

test("with memory off sends whole recent turns and rejects oversized fixed input", async () => {
  const session = fixture();
  session.mask.modelConfig.sendMemory = false;
  session.mask.modelConfig.contextBudgetTokens = Math.ceil(
    estimate(session) / 2,
  );
  const prepare = (pendingUserMessage?: ChatMessage) =>
    useChatStore
      .getState()
      .getMessagesWithMemory({ session, pendingUserMessage });
  const recent = await prepare();
  expect(recent[0].role).toBe("user");
  expect(recent).toEqual(session.messages.slice(-recent.length));
  expect(recent.length).toBeLessThan(session.messages.length);
  await expect(
    prepare({
      id: "input",
      role: "user",
      date: "",
      content: "大".repeat(5000),
    }),
  ).rejects.toThrow();
  expect(provider).not.toHaveBeenCalled();
});

test("a model switch budgets the closed tool result without charging old encrypted reasoning", async () => {
  const session = fixture("gpt-6.2-sol", 1, 6);
  const bot = session.messages[1];
  bot.model = "gpt-6-luna";
  bot.openaiResponsesOutput = [
    { type: "reasoning", encrypted_content: "X".repeat(50000) },
    { type: "function_call", name: "record", call_id: "a", arguments: "{}" },
    { type: "function_call_output", call_id: "a", output: "already saved 42" },
  ];
  expect(
    await useChatStore.getState().getMessagesWithMemory({ session }),
  ).toEqual(session.messages);
  expect(provider).not.toHaveBeenCalled();
});

test("an unsigned legacy cursor cannot remove raw facts or restore a cleared summary", async () => {
  const session = fixture("gpt-6-luna", 10, 8);
  session.lastSummarizeIndex = session.messages.length - 2;
  session.memoryPrompt = "Only the old tail was covered.";
  const prepare = () =>
    useChatStore.getState().getMessagesWithMemory({ session });
  expect(await prepare()).toEqual(session.messages);
  session.clearContextIndex = 6;
  expect(await prepare()).toEqual(session.messages.slice(6));
  expect(session.memoryPrompt).toBe("Only the old tail was covered.");
});

test("the 6.2 store marks reusable instructions and separates the current date and turn guidance", async () => {
  const session = fixture("gpt-6.2-astra", 0);
  session.mask.modelConfig.enableInjectSystemPrompts = true;
  session.customInstructions = "Always include the required units.";
  const messages = await useChatStore.getState().getMessagesWithMemory({
    session,
    systemPrompt: "Answer this turn briefly.",
  });
  const stable = messages
    .filter((m) => m.openaiInstructionScope === "stable")
    .map((m) => m.content)
    .join(" ");
  const turn = messages
    .filter((m) => m.openaiInstructionScope === "turn")
    .map((m) => m.content)
    .join(" ");
  expect(stable).toContain(session.customInstructions);
  expect(stable).toContain("gpt-6.2-astra");
  expect(stable).not.toContain("Current time");
  expect(turn).toMatch(/Current time: \d{4}-\d\d-\d\d/);
  expect(turn).toContain("Answer this turn briefly.");
});

test("summary preserves a completed tool result as history without replaying the protocol", async () => {
  const session = fixture();
  const historical = session.messages[1];
  historical.model = "gpt-6.2-sol";
  historical.openaiResponsesOutput = [
    { type: "reasoning", encrypted_content: "NEVER_SEND_ENCRYPTED" },
    {
      type: "function_call",
      name: "record",
      call_id: "a",
      arguments: "ONLY_UPSTREAM_ARGUMENTS",
    },
    { type: "function_call_output", call_id: "a", output: "already saved 42" },
  ];
  session.messages[0].isError = historical.isError = true;
  session.mask.modelConfig.contextBudgetTokens = Math.ceil(
    estimate(session) / 0.85,
  );
  const { started } = requestCapture();
  await useChatStore.getState().getMessagesWithMemory({ session });
  const req = await started;
  const text = JSON.stringify(req.messages);
  expect(text).toContain("already saved 42");
  expect(text).not.toContain("ONLY_UPSTREAM_ARGUMENTS");
  expect(text).not.toContain("NEVER_SEND_ENCRYPTED");
  req.onFinish("The tool already saved 42.", { status: 200 } as Response);
  expect(session.memoryPrompt).toContain("already saved 42");
});
