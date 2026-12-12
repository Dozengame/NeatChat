import type { RequestMessage } from "../app/client/types";
import {
  assertOpenAIContextBudget,
  measureOpenAIReasoningTokens,
  OpenAIContextBudgetError,
} from "../app/utils/context-budget";
jest.mock("nanoid", () => ({ nanoid: () => "gpt6-tool-test-id" }));
jest.mock("lodash-es/mapKeys", () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock("lodash-es/mapValues", () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock("lodash-es/isArray", () => ({
  __esModule: true,
  default: Array.isArray,
}));
jest.mock("lodash-es/isObject", () => ({
  __esModule: true,
  default: (value: unknown) => typeof value === "object" && value !== null,
}));
jest.mock("@/app/store", () => ({
  ...jest.requireActual("../app/store/access"),
  ...jest.requireActual("../app/store/config"),
  ...jest.requireActual("../app/store/chat"),
  usePluginStore: { getState: () => ({ getAsTools: mockGetAsTools }) },
}));
jest.mock("../app/client/header-loader", () => ({
  getHeadersAsync: jest.fn(async () => ({})),
}));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));
jest.mock("../app/mcp/actions", () => ({
  isMcpEnabled: jest.fn(async () => false),
}));
jest.mock("../app/client/platforms/openai-responses-tools", () => ({
  ...jest.requireActual("../app/client/platforms/openai-responses-tools"),
  sendOpenAIResponsesSseRound: jest.fn(),
}));
jest.mock("../app/utils/stream", () => ({
  ...jest.requireActual("../app/utils/stream"),
  fetch: jest.fn(),
}));

import { ChatGPTApi } from "../app/client/platforms/openai";
import { getClientApi } from "../app/client/api";
import { useChatStore, createMessage } from "../app/store/chat";
import {
  createResponsesRoundCollector,
  sendOpenAIResponsesSseRound,
} from "../app/client/platforms/openai-responses-tools";
import { ServiceProvider } from "../app/constant";
import { useAccessStore } from "../app/store/access";
import {
  DEFAULT_CONFIG,
  type ModelConfig,
  useAppConfig,
} from "../app/store/config";
import { fetch as transportFetch } from "../app/utils/stream";
import Locale from "../app/locales";

const mockGetAsTools = jest.fn();
const sendRound = sendOpenAIResponsesSseRound as jest.Mock;
const functionCall = {
  id: "fc_write",
  type: "function_call",
  call_id: "call_write",
  name: "save_note",
  arguments: '{"text":"hello"}',
};
const reasoning = {
  id: "rs_tool",
  type: "reasoning",
  encrypted_content: "opaque-reasoning",
  summary: [],
};
const completedOutput = {
  id: "msg_done",
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text: "Saved" }],
};

test.each(["completed", "incomplete", "blank", "abort", "changed-result"])(
  "only a completed output_text-only response releases the original recovery (%s)",
  async (scenario) => {
    sendRound.mockReset();
    mockGetAsTools.mockReset().mockReturnValue([[], {}]);
    useAppConfig.setState({
      ...DEFAULT_CONFIG,
      enableAutoGenerateTitle: false,
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-6.3-astra",
        sendMemory: false,
      },
    });
    useAccessStore.setState({
      useCustomConfig: false,
      hideUserApiKey: true,
      lockedFields: [],
      serverConfigSnapshot: undefined,
    });
    useChatStore.setState({
      sessions: [],
      currentSessionIndex: -1,
      temporarySession: undefined,
    });
    const session = useChatStore.getState().ensureCurrentSessionSaved();
    const result = {
      type: "function_call_output",
      call_id: functionCall.call_id,
      output: "saved-once",
    };
    const pending = createMessage({
      id: "pending",
      role: "assistant",
      isError: true,
      openaiResponsesRecoveryPending: true,
      openaiResponsesOutput: [functionCall, result],
    });
    session.messages = [
      createMessage({ id: "question", content: "save", isError: true }),
      pending,
    ];
    const client = new ChatGPTApi();
    const chat = jest.spyOn(client, "chat");
    (getClientApi as jest.Mock).mockReturnValue({ llm: client });
    sendRound.mockImplementationOnce(async ({ controller }) => {
      const collector = createResponsesRoundCollector();
      collector.consume({
        type:
          scenario === "incomplete"
            ? "response.incomplete"
            : "response.completed",
        response: {
          id: "resp_text",
          status: scenario === "incomplete" ? "incomplete" : "completed",
          output_text: scenario === "blank" ? "  " : "Saved",
        },
      });
      if (scenario === "abort") controller.abort();
      if (scenario === "changed-result") result.output = "changed during sync";
      return collector.complete();
    });
    await useChatStore.getState().onUserInput("Continue");
    await chat.mock.results[0].value;
    expect(JSON.stringify(sendRound.mock.calls[0][0].payload.input)).toContain(
      "saved-once",
    );
    expect(sendRound.mock.calls[0][0].payload.tools).toBeUndefined();
    expect(pending.openaiResponsesRecoveryPending).toBe(
      scenario !== "completed",
    );
    if (scenario !== "completed") return;
    expect(session.messages.at(-1)).toMatchObject({
      content: "Saved",
      openaiResponseId: "resp_text",
      openaiResponsesOutput: [],
      streaming: false,
    });
    sendRound.mockResolvedValueOnce({
      id: "next",
      output: [completedOutput],
      calls: [],
      text: "Saved",
    });
    await useChatStore
      .getState()
      .onUserInput("Search the web for today's news");
    await chat.mock.results[1].value;
    expect(sendRound.mock.calls[1][0].payload.tools).toEqual([
      { type: "web_search" },
    ]);
  },
);

describe.each([
  "gpt-5.6-terra",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
  "gpt-6.3-astra",
])(
  "%s client function tools, recovery, and non-streaming request boundaries",
  (model) => {
    const executor = jest.fn();
    const modelConfig = () => ({
      ...DEFAULT_CONFIG.modelConfig,
      model: model as any,
      providerName: ServiceProvider.OpenAI,
      stream: true,
      reasoningEffort: "medium" as const,
      reasoningContext:
        model === "gpt-6.1-sol" || model === "gpt-5.6-terra"
          ? ("all_turns" as const)
          : ("auto" as const),
      promptCacheMode: "disabled" as const,
    });

    beforeEach(() => {
      jest.clearAllMocks();
      sendRound.mockReset();
      (transportFetch as jest.Mock).mockReset();
      executor
        .mockReset()
        .mockResolvedValue({ status: 200, data: "saved-once" });
      mockGetAsTools.mockReturnValue([
        [
          {
            type: "function",
            function: {
              name: "save_note",
              description: "Save a note",
              parameters: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
            },
          },
        ],
        { save_note: executor },
      ]);
      useAppConfig.setState({ ...DEFAULT_CONFIG, modelConfig: modelConfig() });
      useAccessStore.setState({
        useCustomConfig: false,
        hideUserApiKey: true,
        lockedFields: [],
        serverConfigSnapshot: undefined,
      });
    });

    test.each([false, true])(
      "attaches selected tools and continues with store=%s without rerunning the executor",
      async (store) => {
        sendRound
          .mockResolvedValueOnce({
            id: "resp_tool",
            output: [reasoning, functionCall],
            calls: [functionCall],
            text: "",
          })
          .mockResolvedValueOnce({
            id: "resp_done",
            output: [completedOutput],
            calls: [],
            text: "Saved",
          });
        const onFinish = jest.fn();
        const onError = jest.fn();

        await new ChatGPTApi().chat({
          config: { ...modelConfig(), store },
          messages: [{ role: "user", content: "Save the note hello" }],
          allowTools: true,
          pluginIds: ["notes-plugin"],
          onFinish,
          onError,
        });

        expect(mockGetAsTools).toHaveBeenCalledWith(["notes-plugin"]);
        expect(sendRound).toHaveBeenCalledTimes(2);
        const initial = sendRound.mock.calls[0][0];
        expect(initial.url).toBe("/api/openai/v1/responses");
        expect(initial.payload).toMatchObject({
          model,
          store,
          stream: true,
          tools: [
            expect.objectContaining({
              type: "function",
              name: "save_note",
              strict: false,
            }),
          ],
        });
        const output = {
          type: "function_call_output",
          call_id: "call_write",
          output: "saved-once",
        };
        const continuation = sendRound.mock.calls[1][0].payload;
        if (store) {
          expect(continuation.previous_response_id).toBe("resp_tool");
          expect(continuation.input).toEqual([output]);
        } else {
          expect(continuation.previous_response_id).toBeUndefined();
          expect(continuation.input).toEqual([
            ...initial.payload.input,
            reasoning,
            functionCall,
            output,
          ]);
        }
        expect(executor).toHaveBeenCalledTimes(1);
        expect(executor).toHaveBeenCalledWith(
          { text: "hello" },
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );

        expect(onError).not.toHaveBeenCalled();
        expect(onFinish).toHaveBeenCalledWith(
          "Saved",
          undefined,
          expect.objectContaining({
            openaiResponseId: "resp_done",
            openaiResponseStored: store,
            openaiResponsesOutput: [
              reasoning,
              functionCall,
              output,
              completedOutput,
            ],
          }),
        );
        expect(transportFetch).not.toHaveBeenCalled();
      },
    );

    test("rejects non-streaming selected tools before the model or executor runs", async () => {
      const onError = jest.fn();
      const onFinish = jest.fn();

      await new ChatGPTApi().chat({
        config: { ...modelConfig(), stream: false },
        messages: [{ role: "user", content: "Save the note hello" }],
        allowTools: true,
        pluginIds: ["notes-plugin"],
        onError,
        onFinish,
      });

      expect(mockGetAsTools).toHaveBeenCalledWith(["notes-plugin"]);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0].message).toBe(
        Locale.Error.NonStreamingTools,
      );
      expect(onFinish).not.toHaveBeenCalled();
      expect(sendRound).not.toHaveBeenCalled();
      expect(transportFetch).not.toHaveBeenCalled();
      expect(executor).not.toHaveBeenCalled();
    });

    test("rejects non-streaming native recovery without re-enabling side effects", async () => {
      const onError = jest.fn();
      const onFinish = jest.fn();

      await new ChatGPTApi().chat({
        config: { ...modelConfig(), stream: false },
        messages: [{ role: "user", content: "Continue from the saved result" }],
        openaiResponsesRecoveryPending: true,
        onError,
        onFinish,
      });

      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0][0].message).toBe(
        Locale.Error.NonStreamingTools,
      );
      expect(onFinish).not.toHaveBeenCalled();
      expect(mockGetAsTools).not.toHaveBeenCalled();
      expect(sendRound).not.toHaveBeenCalled();
      expect(transportFetch).not.toHaveBeenCalled();
      expect(executor).not.toHaveBeenCalled();
    });

    test.each([
      { allowTools: undefined, pluginIds: ["notes-plugin"] },
      { allowTools: false, pluginIds: ["notes-plugin"] },
      { allowTools: true, pluginIds: [] },
      { allowTools: true, pluginIds: ["retired-plugin"] },
    ])("allows plain non-streaming requests with %j", async (toolOptions) => {
      mockGetAsTools.mockReturnValue([[], {}]);
      const response = {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () =>
          JSON.stringify({
            id: "resp_text",
            status: "completed",
            output: [completedOutput],
          }),
      } as Response;
      (transportFetch as jest.Mock).mockResolvedValueOnce(response);
      const onError = jest.fn();
      const onFinish = jest.fn();

      await new ChatGPTApi().chat({
        config: { ...modelConfig(), stream: false },
        messages: [{ role: "user", content: "Hello" }],
        ...toolOptions,
        onError,
        onFinish,
      });

      expect(onError).not.toHaveBeenCalled();
      expect(onFinish).toHaveBeenCalledWith(
        "Saved",
        response,
        expect.objectContaining({ openaiResponseId: "resp_text" }),
      );
      expect(transportFetch).toHaveBeenCalledTimes(1);
      expect(sendRound).not.toHaveBeenCalled();
      expect(executor).not.toHaveBeenCalled();
      expect(mockGetAsTools).toHaveBeenCalledTimes(
        toolOptions.allowTools === true ? 1 : 0,
      );
    });

    test.each([false, true])(
      "replays a failed continuation with store=%s and does not re-enable side effects",
      async (store) => {
        sendRound
          .mockResolvedValueOnce({
            id: "resp_tool",
            output: [reasoning, functionCall],
            calls: [functionCall],
            text: "",
          })
          .mockRejectedValueOnce(new Error("continuation interrupted"))
          .mockResolvedValueOnce({
            id: "resp_recovered",
            output: [completedOutput],
            calls: [],
            text: "Saved",
          });
        const onError = jest.fn();
        const interruptedFinish = jest.fn();
        const client = new ChatGPTApi();
        await client.chat({
          config: { ...modelConfig(), store },
          messages: [{ role: "user", content: "Save the note hello" }],
          allowTools: true,
          pluginIds: ["notes-plugin"],
          onError,
          onFinish: interruptedFinish,
        });

        expect(interruptedFinish).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(1);
        const metadata = onError.mock.calls[0][1];
        expect(metadata).toMatchObject({
          openaiResponseStored: false,
          openaiResponsesRecoveryPending: true,
          openaiResponsesOutput: [
            reasoning,
            functionCall,
            {
              type: "function_call_output",
              call_id: "call_write",
              output: "saved-once",
            },
          ],
        });
        const onFinish = jest.fn();
        await client.chat({
          config: { ...modelConfig(), store },
          messages: [
            { role: "user", content: "Save the note hello" },
            {
              role: "assistant",
              model,
              content: "",
              ...metadata,
            },
            { role: "user", content: "Continue from the saved result" },
          ],
          allowTools: true,
          pluginIds: ["notes-plugin"],
          openaiResponsesRecoveryPending: true,
          onFinish,
          onError,
        });

        const recovery = sendRound.mock.calls[2][0].payload;
        expect(recovery.previous_response_id).toBeUndefined();
        if (model.startsWith("gpt-6.2-") || model === "gpt-6.3-astra") {
          // Recovery disables function declarations after an interrupted call.
          // An edited tool prefix uses the closed outcome as ordinary history.
          expect(JSON.stringify(recovery.input)).toContain("saved-once");
          expect(JSON.stringify(recovery.input)).not.toContain(
            "opaque-reasoning",
          );
          expect(JSON.stringify(recovery.input)).not.toContain("function_call");
        } else {
          expect(recovery.input).toEqual([
            {
              role: "user",
              content: [{ type: "input_text", text: "Save the note hello" }],
            },
            ...metadata.openaiResponsesOutput,
            {
              role: "user",
              content: [
                { type: "input_text", text: "Continue from the saved result" },
              ],
            },
          ]);
        }
        expect(recovery.tools).toBeUndefined();
        expect(mockGetAsTools).toHaveBeenCalledTimes(1);
        expect(executor).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onFinish).toHaveBeenCalledTimes(1);
        expect(transportFetch).not.toHaveBeenCalled();
      },
    );
  },
);

test("reports unverified Terra context through onError before sending a request", async () => {
  jest.clearAllMocks();
  const onError = jest.fn();
  const onFinish = jest.fn();
  const modelConfig: ModelConfig = {
    ...DEFAULT_CONFIG.modelConfig,
    model: "gpt-6.1-terra",
    providerName: ServiceProvider.OpenAI,
    reasoningContext: "all_turns",
  };

  await new ChatGPTApi().chat({
    config: { ...modelConfig, stream: true },
    messages: [{ role: "user", content: "Hello" }],
    allowTools: true,
    pluginIds: ["notes-plugin"],
    onError,
    onFinish,
  });

  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError.mock.calls[0][0].message).toBe(
    Locale.Settings.GPT56Capabilities.ReasoningContext.Unverified,
  );
  expect(onFinish).not.toHaveBeenCalled();
  expect(mockGetAsTools).not.toHaveBeenCalled();
  expect(sendRound).not.toHaveBeenCalled();
  expect(transportFetch).not.toHaveBeenCalled();
});

test.each([true, false])(
  "10 short answers with real-size encrypted envelopes fit the selected budget (stream=%s)",
  async (stream) => {
    jest.clearAllMocks();
    sendRound.mockReset();
    const http = transportFetch as jest.Mock;
    http.mockReset();
    const model = "gpt-6.2-astra";
    const config: ModelConfig = {
      ...DEFAULT_CONFIG.modelConfig,
      model,
      providerName: ServiceProvider.OpenAI,
      reasoningEffort: "low",
      reasoningContext: "auto",
      store: false,
    };
    useAppConfig.setState({ ...DEFAULT_CONFIG, modelConfig: config });
    useAccessStore.setState({
      useCustomConfig: false,
      hideUserApiKey: true,
      lockedFields: [],
      serverConfigSnapshot: undefined,
    });
    const client = new ChatGPTApi();
    const messages: RequestMessage[] = [];
    const onError = jest.fn();
    const configForRequest = { ...config, stream };
    const budget = 16_384;
    for (let index = 0; index < 10; index++) {
      const length = [2788, 2892, 3108][index % 3];
      const reasoningTokens = index === 0 ? 17 : 9;
      const output = [
        {
          type: "reasoning",
          id: "reason_" + index,
          encrypted_content: ("rs" + index).padEnd(length, "A"),
        },
        {
          type: "message",
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text: "42" }],
        },
      ];
      const fixture = {
        id: "r" + index,
        status: "completed",
        output,
        usage: {
          input_tokens: 120 + index * 40,
          output_tokens: reasoningTokens + 2,
          output_tokens_details: { reasoning_tokens: reasoningTokens },
        },
      };
      if (stream) {
        const collector = createResponsesRoundCollector();
        collector.consume({ type: "response.completed", response: fixture });
        sendRound.mockResolvedValueOnce(collector.complete());
      } else {
        http.mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          text: async () => JSON.stringify(fixture),
        });
      }
      messages.push({ role: "user", content: "What is the result?" });
      const onFinish = jest.fn();
      await client.chat({
        config: configForRequest,
        messages,
        openaiHistoryScope: "short",
        openaiContextBudget: budget,
        onError,
        onFinish,
      });
      expect(onError.mock.calls).toEqual([]);
      const [content, , metadata] = onFinish.mock.calls[0];
      expect(content).toBe("42");
      expect(metadata.openaiContinuation.reasoningTokenCounts).toEqual(
        measureOpenAIReasoningTokens(output, fixture.usage),
      );
      messages.push({ role: "assistant", model, content, ...metadata });
    }
    const send = stream ? sendRound : http;
    expect(send).toHaveBeenCalledTimes(10);
    const lastPayload = stream
      ? send.mock.calls[9][0].payload
      : JSON.parse(send.mock.calls[9][1].body);
    // The existing conservative fallback still rejects the same wire data if
    // the gateway did not supply measurements for the historical responses.
    expect(() => assertOpenAIContextBudget(lastPayload, budget)).toThrow(
      OpenAIContextBudgetError,
    );
    await client.chat({
      config: configForRequest,
      messages: [...messages, { role: "user", content: "字".repeat(20_000) }],
      openaiHistoryScope: "short",
      openaiContextBudget: budget,
      onError,
      onFinish: jest.fn(),
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].message).toContain(
      Locale.Error.ContextBudgetExceeded,
    );
    expect(send).toHaveBeenCalledTimes(10);
  },
);
