import {
  applyConfiguredOpenAIResponsesReasoningEffortDefault,
  applyOpenAIResponsesContextOnModelChange,
  getOpenAIResponsesDeploymentContext,
  getOpenAIResponsesModelCapabilities,
  getOpenAIWebSearchMode,
  OPENAI_GPT_6_MODELS,
  parseOpenAIDisabledFeatures,
  type OpenAIChatReasoningEffort,
} from "../app/utils/openai-responses";
import { resolveOpenAIContextBudget } from "../app/utils/context-budget";
import { prepareOpenAIResponsesRequest } from "../app/client/platforms/openai-responses-builder";
import { enforceLockedOpenAIResponsesPolicy } from "../app/api/openai-responses-policy";
import { DEFAULT_CONFIG } from "../app/store/config";
import { collectModels } from "../app/utils/model";
import { DEFAULT_MODELS } from "../app/constant";

const astra = "gpt-6.3-astra";
const luna = "gpt-6-luna";
const defaults = {
  default: "medium",
  models: { [luna]: "none", [astra]: "high" },
} as const;
const policy = {
  lockedFields: ["reasoningMode", "reasoningContext", "promptCacheMode"],
  reasoningMode: "pro",
  reasoningContext: "all_turns",
  inputImageDetail: "high",
  textVerbosity: "low",
  promptCacheMode: "explicit",
} as const;

test("recognizes all 8 public families and preserves actual snapshot names", () => {
  expect(OPENAI_GPT_6_MODELS).toHaveLength(8);
  expect(DEFAULT_CONFIG.modelConfig.model).toBe(luna);
  expect(getOpenAIResponsesModelCapabilities(astra)).toMatchObject({
    supportsPro: false,
    knowledgeCutoff: "2026-05-18",
    maxOutputTokens: 128000,
  });
  for (const model of OPENAI_GPT_6_MODELS) {
    const name = model + "-2026-12-11";
    expect(getOpenAIResponsesModelCapabilities(name + "@OpenAI")).toBe(
      getOpenAIResponsesModelCapabilities(model),
    );
    const list = collectModels(DEFAULT_MODELS, "-all," + name + "=Display");
    expect(list.filter((m) => m.available)).toMatchObject([
      { name, displayName: "Display", provider: { providerName: "OpenAI" } },
    ]);
  }
  for (const name of [
    astra + "-healthcare",
    "gpt-6.3-sol",
    "gpt-6-cyber",
    astra + "-local",
  ])
    expect(getOpenAIResponsesModelCapabilities(name)).toBeUndefined();
});

test("an explicit zero count wins over an inherited locked budget", () => {
  const config = {
    model: luna,
    historyMessageCount: 0,
    contextBudgetTokens: 16384,
  };
  const meta = {
    historyMessageCount: { source: "conversation_override", updatedAt: 1 },
    contextBudgetTokens: { source: "admin_forced", locked: true, updatedAt: 2 },
  } as const;
  expect(resolveOpenAIContextBudget(config, meta, 16384)).toBe(0);
  expect(
    resolveOpenAIContextBudget(
      { ...config, historyMode: "tokens" },
      meta,
      16384,
    ),
  ).toBe(16384);
});

test("inherits according to target, separately remembers personal none", () => {
  const config = {
    model: astra,
    reasoningEffort: "none" as OpenAIChatReasoningEffort,
    max_output_tokens: 10000,
  };
  applyConfiguredOpenAIResponsesReasoningEffortDefault({
    config,
    defaults,
    configMeta: { reasoningEffort: { source: "server_default" } },
  });
  expect(config).toMatchObject({
    reasoningEffort: "high",
    max_output_tokens: 30000,
  });
  const personal = {
    ...config,
    reasoningEffort: "none" as OpenAIChatReasoningEffort,
  };
  const update = () =>
    applyConfiguredOpenAIResponsesReasoningEffortDefault({
      config: personal,
      defaults,
      configMeta: { reasoningEffort: { source: "user_override" } },
    });
  update();
  expect(personal.reasoningEffort).toBe("low");
  personal.model = luna;
  update();
  expect(personal.reasoningEffort).toBe("none");
});

test("6.3 uses stable developer input and never sends Pro, Ultrafast or sampling", () => {
  const { payload } = prepareOpenAIResponsesRequest({
    modelConfig: {
      ...DEFAULT_CONFIG.modelConfig,
      model: astra,
      reasoningMode: "pro",
      reasoningEffort: "none",
      max_output_tokens: 200000,
    },
    messages: [
      { role: "system", content: "stable", openaiInstructionScope: "stable" },
      { role: "system", content: "today" },
      { role: "user", content: "go" },
    ],
    serviceTier: "ultrafast",
    store: false,
  });
  expect(payload).toMatchObject({
    model: astra,
    instructions: "today",
    max_output_tokens: 128000,
    include: ["reasoning.encrypted_content"],
  });
  expect(payload.input[0]).toMatchObject({ role: "developer" });
  expect(payload.reasoning).toEqual({ effort: "low" });
  for (const key of ["temperature", "top_p", "service_tier"])
    expect(payload).not.toHaveProperty(key);
  const result = enforceLockedOpenAIResponsesPolicy({ ...payload }, policy);
  expect(result.reasoning).toEqual({ effort: "low" });
  for (const body of [
    { reasoning: { mode: "pro" } },
    { reasoning: { effort: "none" } },
    { service_tier: "ultrafast" },
  ]) {
    expect(() =>
      enforceLockedOpenAIResponsesPolicy({ model: astra, ...body }, policy),
    ).toThrow();
  }
});

test("gateway limits are validated, applied on both sides and scoped by family", () => {
  const disabledFeatures = parseOpenAIDisabledFeatures(
    astra + "=configuration_update,prompt_cache_options",
  );
  const { payload } = prepareOpenAIResponsesRequest({
    modelConfig: {
      ...DEFAULT_CONFIG.modelConfig,
      model: astra,
      promptCacheMode: "explicit",
    },
    messages: [{ role: "user", content: "hello" }],
    disabledFeatures,
  });
  expect(payload).not.toHaveProperty("prompt_cache_options");
  const result = enforceLockedOpenAIResponsesPolicy(
    { ...payload },
    { ...policy, disabledFeatures },
  );
  expect(result).not.toHaveProperty("prompt_cache_options");
  expect(() =>
    enforceLockedOpenAIResponsesPolicy(
      {
        model: astra,
        input: [{ type: "configuration_update", reasoning: { effort: "low" } }],
      },
      { ...policy, disabledFeatures },
    ),
  ).toThrow();
  expect(
    enforceLockedOpenAIResponsesPolicy(
      { model: luna, input: "hello" },
      { ...policy, disabledFeatures },
    ),
  ).toHaveProperty("prompt_cache_options");
  for (const bad of [
    astra + "=other",
    "unknown=configuration_update",
    astra + "=",
    astra + "=prompt_cache_options;" + astra + "=configuration_update",
  ])
    expect(() => parseOpenAIDisabledFeatures(bad)).toThrow();
});

test("only confirmed GPT-6.1 Sol can request all turns", () => {
  for (const model of OPENAI_GPT_6_MODELS)
    expect(getOpenAIResponsesDeploymentContext(model, "all_turns")).toBe(
      model === "gpt-6.1-sol" ? "all_turns" : "auto",
    );
});

test("preserves search intent and excludes ambiguous keywords", () => {
  for (const q of [
    "Use only the attached report to summarize the latest news.",
    "Only use the text below to explain the current prices.",
    "请只使用下面的材料分析最近新闻",
    "我不希望联网，帮我润色这段文字",
    "不想让你联网，查询最新新闻",
    "请不要进行网络搜索，告诉我天气预报",
    "无需连接互联网，请核实附件",
    "互联网是什么？",
    "介绍一下物联网设备",
    "比较两种联网方式",
    "不要去联网，整理今天新闻",
    "不用帮我搜索，概括最新进展",
    "Don’t go online. Summarize this latest news.",
    "不要联网，整理以下结果",
    "只分析我提供的内容，今天更新了什么",
    "Do not browse for the latest prices",
    "请整理当前结果",
    "update the release notes",
  ])
    expect(getOpenAIWebSearchMode(q)).toBeUndefined();
  for (const q of [
    "Search the web for the latest news, use only official sources.",
    "Only use primary sources. Search the web for current prices.",
    "Search the web and use only data from official websites.",
    "联网查询最新消息，只使用下面这些网站",
    "请联网搜索，结果只使用下面这些网站",
    "只使用官方资料，帮我联网核实",
  ])
    expect(getOpenAIWebSearchMode(q)).toBe("required");
  expect(getOpenAIWebSearchMode("请用库存插件查询物联网设备")).toBe("auto");
  expect(getOpenAIWebSearchMode("请联网查一下物联网设备")).toBe("required");
  expect(getOpenAIWebSearchMode("联网搜索")).toBe("required");
  expect(getOpenAIWebSearchMode("帮我联网搜索相关资料")).toBe("required");
  expect(getOpenAIWebSearchMode("查证一下这段话的出处")).toBe("auto");
});

const switches = OPENAI_GPT_6_MODELS.flatMap((from) =>
  OPENAI_GPT_6_MODELS.filter((to) => to !== from).map(
    (to) => [from, to] as const,
  ),
);

test.each(switches)(
  "%s → %s applies the new deployment policy and preserves its request ID",
  (from, to) => {
    const config = {
      ...DEFAULT_CONFIG.modelConfig,
      model: from,
      reasoningEffort: from === luna ? ("none" as const) : defaults.default,
    };
    config.model = to;
    applyOpenAIResponsesContextOnModelChange(
      config,
      from,
      "OpenAI",
      "all_turns",
    );
    applyConfiguredOpenAIResponsesReasoningEffortDefault({
      config,
      defaults,
      configMeta: { reasoningEffort: { source: "server_default" } },
    });
    const { payload } = prepareOpenAIResponsesRequest({
      modelConfig: config,
      messages: [{ role: "user", content: "Hi" }],
      store: false,
    });
    expect(payload.model).toEqual(to);
    expect(payload.reasoning?.effort).toEqual(
      to === astra ? "high" : to === luna ? "none" : "medium",
    );
    expect(payload.reasoning?.context).toEqual(
      to === "gpt-6.1-sol" ? "all_turns" : undefined,
    );
    expect(payload.temperature).toEqual(to === luna ? 1 : undefined);
  },
);
