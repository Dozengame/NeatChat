import {
  assertOpenAIContextBudget,
  measureOpenAIReasoningTokens,
  OpenAIContextBudgetError,
} from "../app/utils/context-budget";
import { hash } from "../app/utils/hmac";
jest.mock("@fortaine/fetch-event-source", () => ({
  ...jest.requireActual("@fortaine/fetch-event-source"),
  fetchEventSource: jest.fn(),
}));
import {
  fetchEventSource,
  EventStreamContentType,
} from "@fortaine/fetch-event-source";
import { buildOpenAIModelTestRequest } from "../app/utils/openai-model-test";
import type { RequestMessage } from "../app/client/types";
import {
  finishOpenAIContinuation,
  prepareOpenAIResponsesRequest,
} from "../app/client/platforms/openai-responses-builder";
import {
  createResponsesRoundCollector,
  extractOpenAIResponsesText,
  runOpenAIResponsesToolLoop,
  sendOpenAIResponsesSseRound,
  type ResponsesRoundResult,
} from "../app/client/platforms/openai-responses-tools";
import { enforceLockedOpenAIResponsesPolicy } from "../app/api/openai-responses-policy";
import { ServiceProvider, DEFAULT_MODELS } from "../app/constant";
import { DEFAULT_CONFIG } from "../app/store/config";
import {
  getOpenAIResponsesModelCapabilities,
  getOpenAIResponsesDeploymentContext,
  applyOpenAIResponsesContextOnModelChange,
  type OpenAIResponsesReasoningContext,
  isGpt62Model,
  normalizeOpenAIResponsesReasoningEffort,
} from "../app/utils/openai-responses";

const models = ["gpt-6.2-sol", "gpt-6.2-astra"];
const first: RequestMessage[] = [
  {
    role: "system",
    content: "Stable policy",
    openaiInstructionScope: "stable",
  },
  { role: "system", content: "Today", openaiInstructionScope: "turn" },
  { role: "user", content: "First" },
];
const second: RequestMessage = { role: "user", content: "Second" };
const output = [
  { type: "reasoning", encrypted_content: "sealed" },
  {
    type: "message",
    role: "assistant",
    phase: "commentary",
    content: [{ type: "output_text", text: "Working" }],
  },
  {
    type: "function_call",
    id: "item",
    call_id: "call",
    name: "check",
    arguments: "{}",
  },
  { type: "function_call_output", call_id: "call", output: "already checked" },
  {
    type: "message",
    role: "assistant",
    phase: "final_answer",
    content: [{ type: "output_text", text: "Done" }],
  },
];
type PrepareParams = Parameters<typeof prepareOpenAIResponsesRequest>[0];
const build = (
  messages: RequestMessage[],
  model = models[0],
  effort: "low" | "high" = "low",
  overrides: Partial<PrepareParams> = {},
) =>
  prepareOpenAIResponsesRequest({
    messages,
    modelConfig: {
      ...DEFAULT_CONFIG.modelConfig,
      model,
      providerName: ServiceProvider.OpenAI,
      reasoningEffort: effort,
    },
    historyScope: "session:0",
    contextBudget: 1000,
    store: false,
    ...overrides,
  });
function answer(
  request: ReturnType<typeof build>,
  model: string,
  stored: boolean,
  text = "Done",
  items = output,
): RequestMessage {
  const metadata = {
    openaiResponseId: "resp",
    openaiResponseStored: stored,
    openaiResponsesOutput: items,
  };
  return {
    role: "assistant",
    model,
    content: text,
    ...metadata,
    openaiContinuation: finishOpenAIContinuation(
      request.continuation!,
      text,
      metadata,
      211,
    ),
  };
}

describe.each(models)("%s", (model) => {
  test("is selectable with model-specific limits and legal API settings", () => {
    expect(DEFAULT_MODELS.filter((entry) => entry.name === model)).toHaveLength(
      1,
    );
    const snapshot = model + "-2026-12-10";
    expect(isGpt62Model(snapshot.toUpperCase() + "@OpenAI")).toBe(true);
    expect(isGpt62Model(model + "-custom")).toBe(false);
    expect(getOpenAIResponsesModelCapabilities(model)).toMatchObject({
      contextWindowTokens: 1050000,
      maxInputTokens: 922000,
      maxOutputTokens: 128000,
      knowledgeCutoff: model.endsWith("astra") ? "2026-05-18" : "2026-06-01",
      reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    });
    expect(buildOpenAIModelTestRequest(model, {}).reasoning).toEqual({
      effort: "medium",
    });
    expect(
      buildOpenAIModelTestRequest(model, { openaiReasoningEffort: "high" })
        .reasoning,
    ).toEqual({ effort: "high" });
    expect(normalizeOpenAIResponsesReasoningEffort(undefined, model)).toBe(
      "medium",
    );
    for (const old of ["none", "minimal"])
      expect(normalizeOpenAIResponsesReasoningEffort(old, model)).toBe("low");
    const { payload } = build(first, snapshot);
    expect(payload.model).toBe(snapshot);
    expect(payload.instructions).toBe("Today");
    expect(payload.input).toEqual([
      {
        role: "developer",
        content: [{ type: "input_text", text: "Stable policy" }],
      },
      { role: "user", content: [{ type: "input_text", text: "First" }] },
    ]);
    expect(payload.reasoning).not.toHaveProperty("context");
    expect(payload).not.toHaveProperty("temperature");
    expect(payload).not.toHaveProperty("top_p");
  });

  test.each([true, false])(
    "preserves native order and updates effort with store=%s",
    (store) => {
      const initial = build(first, model, "low", { store });
      const bot = answer(initial, model, store);
      const conversation = [...first, bot, second];
      conversation[1] = { ...conversation[1], content: "Tomorrow" };
      const follow = build(conversation, model, "high", { store });
      const update = {
        type: "configuration_update",
        reasoning: { effort: "high" },
      };
      const user = {
        role: "user",
        content: [{ type: "input_text", text: "Second" }],
      };
      expect(follow.payload.input).toEqual(
        store
          ? [update, user]
          : [...(initial.payload.input as object[]), ...output, update, user],
      );
      expect(follow.payload.instructions).toBe("Tomorrow");
      expect(follow.payload.reasoning?.effort).toBe("low");
      expect(follow.payload.previous_response_id).toBe(
        store ? "resp" : undefined,
      );
      expect(follow.priorInputTokens).toBe(store ? 211 : undefined);
      const next = build(
        [
          ...conversation,
          answer(follow, model, store),
          { role: "user", content: "Third" },
        ],
        model,
        "high",
        { store },
      );
      expect(
        (next.payload.input as object[]).filter(
          (i: any) => i.type === "configuration_update",
        ),
      ).toHaveLength(store ? 0 : 1);
    },
  );

  test("drops native IDs and opaque traces after a prefix edit, reset, migration or model change", () => {
    const bot = answer(build(first, model), model, true);
    for (const [messages, options] of [
      [[...first.slice(0, 2), bot, second], {}],
      [
        [
          { ...first[0], content: "Edited policy" },
          ...first.slice(1),
          bot,
          second,
        ],
        {},
      ],
      [[...first, { ...bot, content: "Edited reply" }, second], {}],
      [[...first, { ...bot, openaiContinuation: undefined }, second], {}],
      [[...first, { ...bot, model: "gpt-6-luna" }, second], {}],
      [[...first, bot, second], { historyScope: "session:summary2" }],
    ] as const) {
      const { payload } = build([...messages], model, "high", {
        store: true,
        ...options,
      });
      expect(payload.previous_response_id).toBeUndefined();
      const wire = JSON.stringify(payload.input);
      expect(wire).not.toContain("sealed");
      expect(wire).not.toContain("function_call");
      expect(wire).toContain("already checked");
    }
  });
});

describe.each(["gpt-6-luna", "gpt-6.1-sol"])(
  "%s scoped history without a token budget",
  (model) => {
    test.each([false, true])(
      "signs the first request without a soft budget and severs edited history with store=%s",
      (store) => {
        const params = {
          modelConfig: {
            ...DEFAULT_CONFIG.modelConfig,
            model,
            providerName: ServiceProvider.OpenAI,
            reasoningContext:
              model === "gpt-6.1-sol"
                ? ("all_turns" as const)
                : ("auto" as const),
            reasoningEffort: "low" as const,
          },
          contextBudget: undefined,
          store,
        };
        const start = build(first, model, "low", params);
        expect(start.continuation).toBeDefined();
        const reply = answer(start, model, store);
        const before = build([...first, reply, second], model, "low", params);
        expect(before.payload.previous_response_id).toBe(
          store ? "resp" : undefined,
        );
        if (!store)
          expect(before.payload.input).toEqual(expect.arrayContaining(output));
        for (const messages of [
          [
            ...first.slice(0, -1),
            { role: "user" as const, content: "Edited origin" },
            reply,
            second,
          ],
          [...first, { ...reply, content: "Edited answer" }, second],
        ]) {
          const changed = build(messages, model, "low", params);
          expect(changed.payload.previous_response_id).toBeUndefined();
          expect(JSON.stringify(changed.payload.input)).not.toContain("sealed");
          expect(JSON.stringify(changed.payload.input)).toContain(
            "already checked",
          );
        }
        const oldPending = {
          ...reply,
          openaiContinuation: undefined,
          openaiResponseStored: false,
        };
        const migrated = build(
          [...first, oldPending, second],
          model,
          "low",
          params,
        );
        expect(migrated.payload.previous_response_id).toBeUndefined();
        expect(JSON.stringify(migrated.payload.input)).toContain(
          "already checked",
        );
        expect(JSON.stringify(migrated.payload.input)).not.toContain(
          "function_call",
        );
        // Auxiliary callers that do not manage conversation scope retain their
        // established replay behavior with metadata from older application versions.
        const auxiliary = build([...first, oldPending, second], model, "low", {
          ...params,
          historyScope: undefined,
        });
        expect(auxiliary.continuation).toBeUndefined();
        expect(auxiliary.payload.input).toEqual(expect.arrayContaining(output));
      },
    );
  },
);

test("adapts inherited context on a model switch and a deployment lock", () => {
  const config = {
    model: models[0],
    providerName: "OpenAI",
    reasoningContext: "all_turns" as OpenAIResponsesReasoningContext,
  };
  applyOpenAIResponsesContextOnModelChange(config, "gpt-6-luna", "OpenAI");
  expect(config.reasoningContext).toBe("auto");
  const previous = config.model;
  config.model = "gpt-6.1-sol";
  applyOpenAIResponsesContextOnModelChange(
    config,
    previous,
    "OpenAI",
    "all_turns",
  );
  expect(config.reasoningContext).toBe("all_turns");
  config.model = previous;
  config.reasoningContext = "all_turns";
  applyOpenAIResponsesContextOnModelChange(config, models[0], "OpenAI");
  expect(config.reasoningContext).toBe("all_turns");
  expect(getOpenAIResponsesDeploymentContext(models[0], "all_turns")).toBe(
    "auto",
  );
  expect(
    getOpenAIResponsesDeploymentContext("gpt-6.1-terra", "all_turns"),
  ).toBe("auto");
  const policy = {
    lockedFields: ["reasoningContext"],
    reasoningMode: "standard",
    reasoningContext: "all_turns",
    inputImageDetail: "high",
    promptCacheMode: "implicit",
    textVerbosity: "medium",
  } as const;
  expect(
    enforceLockedOpenAIResponsesPolicy(
      {
        model: models[1],
        input: "Hi",
        reasoning: { context: "auto" },
      },
      policy,
    ).reasoning,
  ).not.toHaveProperty("context");
  expect(() =>
    enforceLockedOpenAIResponsesPolicy(
      {
        model: models[1],
        input: "Hi",
        reasoning: { context: "all_turns" },
      },
      policy,
    ),
  ).toThrow("context");
  expect(
    enforceLockedOpenAIResponsesPolicy(
      {
        model: "gpt-6.1-terra",
        input: "Hi",
        reasoning: { context: "auto" },
      },
      policy,
    ).reasoning,
  ).not.toHaveProperty("context");
});

test("collects typed SSE output in index order when terminal output is omitted", () => {
  const collector = createResponsesRoundCollector();
  collector.consume({
    type: "response.output_item.added",
    output_index: 1,
    item: output[1],
  });
  expect(
    collector.consume({
      type: "response.output_text.delta",
      output_index: 1,
      delta: "Work",
    })?.kind,
  ).toBe("commentary");
  output.forEach((item, index) =>
    collector.consume({
      type: "response.output_item.done",
      output_index: index,
      item,
    }),
  );
  collector.consume({
    type: "response.completed",
    response: { id: "r", usage: { input_tokens: 12, output_tokens: 5 } },
  });
  expect(collector.complete()).toMatchObject({
    id: "r",
    output,
    text: "Done",
    contextTokens: 17,
  });
  expect(
    extractOpenAIResponsesText({ output: [output[1]], output_text: "Working" }),
  ).toBe("");
});

test.each(["message", "function_call"])(
  "preserves completed native items omitted by a partial %s terminal",
  (terminalType) => {
    const collector = createResponsesRoundCollector();
    const reasoning = {
      type: "reasoning",
      id: "reasoning_item",
      encrypted_content: "sealed",
      summary: [],
    };
    const progress = {
      type: "message",
      id: "progress_item",
      role: "assistant",
      phase: "commentary",
      content: [{ type: "output_text", text: "Checking" }],
    };
    const call = {
      type: "function_call",
      id: "function_item",
      call_id: "check_call",
      name: "check",
      arguments: '{"value":"streamed"}',
    };
    [reasoning, progress, call].forEach((item, output_index) => {
      collector.consume({
        type: "response.output_item.done",
        output_index,
        item,
      });
    });
    collector.consume({
      type: "response.output_item.added",
      output_index: 3,
      item: { ...call, id: "unfinished_item", call_id: "unfinished_call" },
    });
    const terminalCall = { ...call, arguments: '{"value":"terminal"}' };
    collector.consume({
      type: "response.completed",
      response: {
        id: "response",
        output: terminalType === "message" ? [progress] : [terminalCall],
      },
    });

    const expectedCall = terminalType === "message" ? call : terminalCall;
    expect(collector.complete()).toMatchObject({
      id: "response",
      output: [reasoning, progress, expectedCall],
      calls: [expectedCall],
      text: "",
    });
  },
);

test.each([false, true])(
  "replays the answer displayed by SSE when its item.done is missing (partial terminal output=%s)",
  async (partialTerminal) => {
    const call = {
      type: "function_call",
      id: "function_item",
      call_id: "call",
      name: "check",
      arguments: "{}",
    };
    const commentary = {
      type: "message",
      role: "assistant",
      id: "progress",
      phase: "commentary",
      content: [{ type: "output_text", text: "Checking" }],
    };
    const citation = {
      type: "url_citation",
      title: "Reference",
      url: "https://example.com/reference",
    };
    const requests: unknown[] = [];
    jest.mocked(fetchEventSource).mockImplementation(async (_url, options) => {
      requests.push(JSON.parse(String(options.body)));
      await options.onopen?.({
        ok: true,
        headers: new Headers({ "content-type": EventStreamContentType }),
      } as Response);
      const events =
        requests.length === 1
          ? [
              {
                type: "response.completed",
                response: { id: "tool_round", output: [output[0], call] },
              },
            ]
          : [
              {
                type: "response.output_item.done",
                output_index: 0,
                item: commentary,
              },
              {
                type: "response.output_item.added",
                output_index: 1,
                item: {
                  type: "message",
                  role: "assistant",
                  id: "answer",
                  phase: "final_answer",
                  status: "in_progress",
                  content: [],
                },
              },
              {
                type: "response.content_part.added",
                item_id: "answer",
                content_index: 0,
                part: { type: "output_text", text: "", annotations: [] },
              },
              {
                type: "response.output_text.delta",
                item_id: "answer",
                content_index: 0,
                delta: "result ",
              },
              {
                type: "response.output_text.delta",
                output_index: 1,
                content_index: 0,
                delta: "42",
              },
              {
                type: "response.output_text.annotation.added",
                item_id: "answer",
                content_index: 0,
                annotation_index: 0,
                annotation: citation,
              },
              {
                type: "response.completed",
                response: {
                  id: "answer_round",
                  ...(partialTerminal ? { output: [commentary] } : {}),
                },
              },
            ];
      for (const event of events)
        options.onmessage?.({ event: "", id: "", data: JSON.stringify(event) });
      options.onclose?.();
    });
    const model = models[0];
    const params = {
      functionTools: [
        {
          type: "function" as const,
          name: "check",
          parameters: { type: "object", properties: {} },
          strict: false as const,
        },
      ],
    };
    const initial = build(first, model, "low", params);
    const onUpdate = jest.fn();
    const onFinish = jest.fn();
    const execute = jest.fn().mockResolvedValue("completed tool result");
    const onError = jest.fn();
    const controller = new AbortController();
    await runOpenAIResponsesToolLoop({
      initialPayload: initial.payload,
      continuation: initial.continuation,
      controller,
      executors: { check: execute },
      callbacks: { onFinish, onUpdate, onError },
      sendRound: (payload) =>
        sendOpenAIResponsesSseRound({
          url: "/mock-stream",
          headers: {},
          payload,
          controller,
          timeoutMs: 5_000,
          onUpdate,
        }),
    });
    expect(onError.mock.calls).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);
    expect(onUpdate).toHaveBeenCalledWith("result 42", "42");
    const [visible, , metadata] = onFinish.mock.calls[0];
    expect(visible).toContain("result 42");
    expect(visible).not.toContain("Checking");
    const replay = build(
      [
        ...first,
        { role: "assistant", model, content: visible, ...metadata },
        second,
      ],
      model,
      "low",
      params,
    ).payload.input;
    expect(replay).toEqual([
      ...(initial.payload.input as object[]),
      output[0],
      call,
      {
        type: "function_call_output",
        call_id: "call",
        output: "completed tool result",
      },
      commentary,
      {
        type: "message",
        role: "assistant",
        id: "answer",
        phase: "final_answer",
        status: "completed",
        content: [
          { type: "output_text", text: "result 42", annotations: [citation] },
        ],
      },
      { role: "user", content: [{ type: "input_text", text: "Second" }] },
    ]);
  },
);

test("uses a completed refusal part once when the enclosing message is missing", () => {
  const collector = createResponsesRoundCollector();
  collector.consume({
    type: "response.output_item.added",
    output_index: 0,
    item: {
      type: "message",
      id: "refusal",
      role: "assistant",
      phase: "final_answer",
    },
  });
  collector.consume({
    type: "response.refusal.delta",
    item_id: "refusal",
    delta: "I",
  });
  collector.consume({
    type: "response.refusal.done",
    item_id: "refusal",
    refusal: "I cannot.",
  });
  collector.consume({
    type: "response.content_part.done",
    item_id: "refusal",
    part: { type: "refusal", refusal: "I cannot." },
  });
  collector.consume({ type: "response.completed", response: { id: "r" } });
  expect(collector.complete()).toMatchObject({
    text: "I cannot.",
    output: [
      {
        id: "refusal",
        phase: "final_answer",
        content: [{ type: "refusal", refusal: "I cannot." }],
      },
    ],
  });
});

test("applies the same administrator lock to request-level effort and every in-stream configuration change", () => {
  const update = {
    type: "configuration_update",
    reasoning: { effort: "high" },
    text: { format: { type: "text" } },
  };
  const body = {
    model: models[0],
    input: [update],
    reasoning: { effort: "low" },
    top_p: 0.8,
  };
  const policy = {
    lockedFields: ["reasoningEffort"],
    reasoningEffortDefaults: { models: { [models[0]]: "medium" } },
    reasoningMode: "standard",
    reasoningContext: "auto",
    inputImageDetail: "high",
    promptCacheMode: "implicit",
    textVerbosity: "medium",
  } as const;
  const enforced = enforceLockedOpenAIResponsesPolicy(body, policy);
  const stored = enforceLockedOpenAIResponsesPolicy(
    { ...body, input: "Next", previous_response_id: "prior" },
    policy,
  );
  expect(stored.input).toEqual([
    { type: "configuration_update", reasoning: { effort: "medium" } },
    { role: "user", content: "Next" },
  ]);
  expect(() =>
    enforceLockedOpenAIResponsesPolicy(
      {
        ...body,
        multi_agent: { enabled: true },
      },
      policy,
    ),
  ).toThrow("standard single-agent");
  expect(enforced.reasoning).toEqual({ effort: "medium" });
  expect(enforced.input).toEqual([
    { ...update, reasoning: { effort: "medium" } },
  ]);
  expect(enforced.top_p).toBeUndefined();
  expect(update.reasoning.effort).toBe("high");
});

test.each([true, false])(
  "checks the complete budget before a tool result is sent with store=%s",
  async (store) => {
    const call = {
      type: "function_call" as const,
      id: "c",
      call_id: "c",
      name: "check",
      arguments: "{}",
    };
    const run = jest.fn().mockResolvedValue("x".repeat(4000));
    const sendRound = jest
      .fn<Promise<ResponsesRoundResult>, any[]>()
      .mockResolvedValue({
        id: "r",
        output: [call],
        calls: [call],
        text: "",
        contextTokens: 60,
      });
    const onError = jest.fn();
    await runOpenAIResponsesToolLoop({
      initialPayload: build(first, models[0], "low", { store }).payload,
      contextBudget: 400,
      sendRound,
      executors: { check: run },
      controller: new AbortController(),
      callbacks: { onError },
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(sendRound).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][1].openaiResponsesRecoveryPending).toBe(true);
    expect(onError.mock.calls[0][1].openaiResponsesOutput).toContainEqual({
      type: "function_call_output",
      call_id: "c",
      output: "x".repeat(4000),
    });
  },
);

const encrypted = (name: string) => ({
  id: "reason_" + name,
  type: "reasoning",
  encrypted_content: name.padEnd(3108, "X"),
});

test.each([false, true])(
  "uses only measured ciphertext on the wire and stores only the current tool rounds (store=%s)",
  async (store) => {
    const model = models[0];
    const params = { store, contextBudget: 1_000 };
    const initial = build(first, model, "low", params);
    const oldOutput = [encrypted("old"), output[4]];
    const oldCounts = measureOpenAIReasoningTokens(oldOutput, {
      output_tokens_details: { reasoning_tokens: 17 },
    });
    const previous: RequestMessage = {
      role: "assistant",
      model,
      content: "Done",
      openaiResponseId: "old",
      openaiResponseStored: store,
      openaiResponsesOutput: oldOutput,
    };
    previous.openaiContinuation = finishOpenAIContinuation(
      initial.continuation!,
      previous.content,
      previous,
      110,
      oldCounts,
    );
    const request = build([...first, previous, second], model, "low", params);
    expect(request.reasoningTokenCounts).toEqual(store ? undefined : oldCounts);
    expect(request.priorInputTokens).toBe(store ? 110 : undefined);
    const call = {
      type: "function_call",
      id: "item",
      call_id: "x",
      name: "check",
      arguments: "{}",
    };
    const toolOutput = [encrypted("tool"), call];
    const finalOutput = [encrypted("final"), output[4]];
    const toolUsage = {
      input_tokens: 160,
      output_tokens: 30,
      output_tokens_details: { reasoning_tokens: 9 },
    };
    const finalUsage = { input_tokens: 230, output_tokens: 14 };
    const sendRound = jest.fn();
    for (const [id, items, usage] of [
      ["tool", toolOutput, toolUsage],
      ["final", finalOutput, finalUsage],
    ] as const) {
      const collector = createResponsesRoundCollector();
      collector.consume({
        type: "response.completed",
        response: { id, output: items, usage },
      });
      sendRound.mockResolvedValueOnce(collector.complete());
    }
    const onError = jest.fn();
    const onFinish = jest.fn();
    const execute = jest.fn().mockResolvedValue("once");
    await runOpenAIResponsesToolLoop({
      initialPayload: request.payload,
      contextBudget: params.contextBudget,
      continuation: request.continuation,
      reasoningTokenCounts: request.reasoningTokenCounts,
      priorInputTokens: request.priorInputTokens,
      controller: new AbortController(),
      executors: { check: execute },
      sendRound,
      callbacks: { onFinish, onError },
    });
    expect(onError.mock.calls).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sendRound).toHaveBeenCalledTimes(2);
    const secondPayload = sendRound.mock.calls[1][0];
    if (store) {
      expect(secondPayload.input).toEqual([
        { type: "function_call_output", call_id: "x", output: "once" },
      ]);
      expect(secondPayload.previous_response_id).toBe("tool");
    } else {
      expect(() =>
        assertOpenAIContextBudget(
          secondPayload,
          params.contextBudget,
          undefined,
          oldCounts,
        ),
      ).toThrow(OpenAIContextBudgetError);
      expect(secondPayload.input).toEqual(
        expect.arrayContaining([oldOutput[0], toolOutput[0]]),
      );
    }
    expect(
      onFinish.mock.calls[0][2].openaiContinuation.reasoningTokenCounts,
    ).toEqual({
      ...measureOpenAIReasoningTokens(toolOutput, toolUsage),
      ...measureOpenAIReasoningTokens(finalOutput, finalUsage),
    });
  },
);

test("preserves pre-calibration receipts and never discounts missing or modified usage", () => {
  const model = models[0];
  const initial = build(first, model);
  const chat: RequestMessage = {
    role: "assistant",
    model,
    content: "Done",
    openaiResponseId: "old",
    openaiResponseStored: false,
    openaiResponsesOutput: [encrypted("unmeasured"), output[4]],
  };
  const start = initial.continuation!;
  // Persisted format of the first GPT-6.2 release, before usage was recorded.
  chat.openaiContinuation = {
    baseEffort: start.baseEffort,
    effort: start.effort,
    prefix: hash(
      JSON.stringify([
        start.prefix,
        "assistant",
        chat.content,
        chat.openaiResponsesOutput,
        chat.openaiResponseId,
        false,
        start.baseEffort,
        start.effort,
      ]),
    ),
  };
  const noUsage = build([...first, chat, second], model);
  expect(noUsage.payload.input).toEqual(
    expect.arrayContaining(chat.openaiResponsesOutput!),
  );
  expect(noUsage.reasoningTokenCounts).toEqual({});
  expect(() =>
    assertOpenAIContextBudget(
      noUsage.payload,
      1000,
      undefined,
      noUsage.reasoningTokenCounts,
    ),
  ).toThrow(OpenAIContextBudgetError);
  const measurements = measureOpenAIReasoningTokens(
    chat.openaiResponsesOutput!,
    { output_tokens: 19 },
  );
  chat.openaiContinuation = finishOpenAIContinuation(
    start,
    chat.content,
    chat,
    200,
    measurements,
  );
  chat.openaiContinuation.reasoningTokenCounts = Object.fromEntries(
    Object.keys(measurements).map((key) => [key, 1]),
  );
  const edited = build([...first, chat, second], model);
  expect(edited.reasoningTokenCounts).toEqual({});
  expect(JSON.stringify(edited.payload.input)).not.toContain(
    "encrypted_content",
  );
});

test("a locked stored chain meters exactly the effort update sent by the proxy", () => {
  const model = "gpt-6.3-astra";
  const options = { store: true, effortLocked: true };
  const initial = build(first, model, "high", options);
  const previous = answer(initial, model, true);
  const next = build([...first, previous, second], model, "high", options);
  const policy = {
    lockedFields: ["reasoningEffort"],
    reasoningEffortDefaults: { models: { [model]: "high" } },
    reasoningMode: "standard",
    reasoningContext: "auto",
    inputImageDetail: "high",
    promptCacheMode: "implicit",
    textVerbosity: "medium",
  } as const;
  expect(next.payload.input[0]).toEqual({
    type: "configuration_update",
    reasoning: { effort: "high" },
  });
  expect(
    enforceLockedOpenAIResponsesPolicy({ ...next.payload }, policy).input,
  ).toEqual(next.payload.input);
  const input = [
    { type: "function_call_output", call_id: "foo", output: "bar" },
  ];
  expect(
    enforceLockedOpenAIResponsesPolicy({ ...next.payload, input }, policy)
      .input,
  ).toEqual(input);
  const modified = {
    ...previous,
    openaiContinuation: { ...previous.openaiContinuation!, contextTokens: 1 },
  };
  expect(
    build([...first, modified, second], model, "high", options).payload
      .previous_response_id,
  ).toBeUndefined();
});

test.each([true, false])(
  "6.3 safely changes effort when configuration updates are unavailable, store=%s",
  (store) => {
    const model = "gpt-6.3-astra";
    const options = {
      store,
      disabledFeatures: { [model]: ["configuration_update" as const] },
    };
    const initial = build(first, model, "low", options);
    const previous = answer(initial, model, store);
    const next = build([...first, previous, second], model, "high", options);
    expect(next.payload.reasoning).toEqual({ effort: "high" });
    expect(next.payload.previous_response_id).toBeUndefined();
    expect(JSON.stringify(next.payload.input)).not.toMatch(
      /configuration_update|encrypted_content/,
    );
  },
);

test("explicit caching reserves a boundary for a reusable long developer prefix", () => {
  const model = "gpt-6.3-astra";
  const next = build(
    [{ ...first[0], content: "a".repeat(4500) }, first[2], second],
    model,
    "low",
    {
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model,
        promptCacheMode: "explicit",
      },
    },
  );
  const content = JSON.stringify(next.payload.input);
  expect(content.match(/prompt_cache_breakpoint/g)).toHaveLength(2);
  expect(next.payload.input[0]).toMatchObject({
    role: "developer",
    content: [{ prompt_cache_breakpoint: { mode: "explicit" } }],
  });
});
