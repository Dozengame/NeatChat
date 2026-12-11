import {
  assertOpenAIContextBudget,
  DEFAULT_CONTEXT_BUDGET_TOKENS,
  estimateOpenAIContextTokens,
  getEffectiveOpenAIInputBudget,
  measureOpenAIReasoningTokens,
  OpenAIContextBudgetError,
  parseContextBudgetTokens,
  resolveOpenAIContextBudget,
} from "../app/utils/context-budget";

const config = {
  model: "gpt-6-luna",
  providerName: "OpenAI",
  historyMessageCount: 4,
};
const override = { source: "conversation_override" as const, updatedAt: 0 };

test("deployment budget accepts zero and positive integers, and rejects malformed input", () => {
  expect(parseContextBudgetTokens("  ")).toBe(DEFAULT_CONTEXT_BUDGET_TOKENS);
  expect(parseContextBudgetTokens("0")).toBe(0);
  expect(parseContextBudgetTokens(" 22000 ")).toBe(22000);
  for (const raw of ["-1", "1.5", "12x", "1e8", "999999999999999999"]) {
    expect(() => parseContextBudgetTokens(raw)).toThrow(
      "OPENAI_CONTEXT_BUDGET_TOKENS",
    );
  }
});

test("an explicit count including zero survives until the user selects a budget", () => {
  const counted = {
    ...config,
    historyMessageCount: 0,
    contextBudgetTokens: 20000,
  };
  expect(resolveOpenAIContextBudget(counted)).toBe(0);
  expect(
    resolveOpenAIContextBudget(config, { historyMessageCount: override }),
  ).toBe(0);
  expect(
    resolveOpenAIContextBudget(counted, { contextBudgetTokens: override }),
  ).toBe(20000);
  expect(
    resolveOpenAIContextBudget(counted, { contextBudgetTokens: override }, 0),
  ).toBe(0);
  expect(
    resolveOpenAIContextBudget({ ...config, reasoningContext: "all_turns" }),
  ).toBe(0);
  expect(resolveOpenAIContextBudget({ ...config, providerName: "Azure" })).toBe(
    0,
  );
  expect(
    resolveOpenAIContextBudget({ ...config, model: "gpt-6.2-unregistered" }),
  ).toBe(0);
});

test.each([
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-6.1-sol",
  "gpt-6.1-terra",
  "gpt-6.2-astra",
  "gpt-6.2-sol",
])(
  "%s defaults to the shared input budget independently of output budget",
  (model) => {
    expect(resolveOpenAIContextBudget({ ...config, model })).toBe(16384);
    expect(getEffectiveOpenAIInputBudget(model, 100000, 16384)).toBe(16384);
    expect(getEffectiveOpenAIInputBudget(model, 128000, 2000000)).toBe(858000);
  },
);

test("counts image patches rather than the length of the base64 URL", () => {
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC";
  const cost = (url: string) =>
    estimateOpenAIContextTokens({
      type: "input_image",
      image_url: url,
      detail: "high",
    });
  expect(cost(png)).toBeLessThan(64);
  expect(cost(png + "AAAA".repeat(9000))).toBe(cost(png));
  expect(cost("https://example.invalid/image.jpg")).toBeGreaterThanOrEqual(
    2500,
  );
  expect(
    estimateOpenAIContextTokens({
      type: "reasoning",
      encrypted_content: "x".repeat(1000),
    }),
  ).toBeGreaterThanOrEqual(1000);
});

test("uses reported reasoning tokens only for previously measured, identical encrypted items", () => {
  const item = { type: "reasoning", encrypted_content: "a".repeat(2788) };
  const counts = measureOpenAIReasoningTokens([item], {
    output_tokens: 24,
    output_tokens_details: { reasoning_tokens: 17 },
  });
  const overhead = estimateOpenAIContextTokens({
    ...item,
    encrypted_content: "",
  });
  expect(estimateOpenAIContextTokens(item, counts)).toBe(overhead + 17);
  expect(
    estimateOpenAIContextTokens(
      { ...item, encrypted_content: "b".repeat(2788) },
      counts,
    ),
  ).toBe(overhead + 2788);
  expect(
    estimateOpenAIContextTokens(
      item,
      measureOpenAIReasoningTokens([item], { output_tokens: 24 }),
    ),
  ).toBe(overhead + 24);
  expect(
    estimateOpenAIContextTokens(
      item,
      measureOpenAIReasoningTokens([item], {
        output_tokens_details: { reasoning_tokens: 0 },
      }),
    ),
  ).toBe(overhead);
  expect(measureOpenAIReasoningTokens([item], {})).toEqual({});
  const payload = { model: "gpt-6-luna", input: [item] };
  expect(assertOpenAIContextBudget(payload, 300, 0, counts)).toBeLessThan(300);
  expect(() => assertOpenAIContextBudget(payload, 300, 300, counts)).toThrow(
    OpenAIContextBudgetError,
  );
});

test("final request check includes carried context, instructions, tool schemas, and image inputs", () => {
  const payload = {
    model: config.model,
    input: "hello",
    instructions: "read the schema",
    tools: [{ type: "function", name: "lookup", description: "x".repeat(500) }],
  };
  const count = assertOpenAIContextBudget(payload, 4096, 50);
  expect(count).toBeGreaterThan(175);
  expect(() => assertOpenAIContextBudget(payload, count - 1, 50)).toThrow(
    OpenAIContextBudgetError,
  );
  expect(assertOpenAIContextBudget(payload, 0, 100000)).toBe(0);
});
