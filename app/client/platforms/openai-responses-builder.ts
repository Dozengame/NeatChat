import type {
  ChatOptions,
  MultimodalContent,
  OpenAIResponsesContinuation,
  OpenAIResponsesTraceMetadata,
  RequestMessage,
} from "../types";
import { hash } from "@/app/utils/hmac";
import type { OpenAIReasoningTokenCounts } from "@/app/utils/context-budget";
import type { ModelConfig } from "@/app/store";
import type { ResponsesFunctionTool } from "./openai-responses-tools";
import {
  applyOpenAIResponsesPromptCachePolicy,
  assertOpenAIResponsesReasoningContext,
  getOpenAIResponsesReasoningContexts,
  canReuseOpenAIResponsesHistory,
  isOpenAIResponsesAdvancedModelConfig,
  resolveOpenAIConfig,
  withLockedEffortUpdate,
  type OpenAIDisabledFeatures,
  type ResolvedOpenAIConfig,
  isGpt6Model,
  isOpenAIResponsesReasoningEffortForModel,
  isOpenAIResponsesReasoningModelConfig,
  isOpenAIResponsesTextVerbosityModelConfig,
  parseOpenAIResponsesInputImageDetail,
  parseOpenAIResponsesPromptCacheMode,
  OPENAI_RESPONSES_PROMPT_CACHE_TTL,
  OPENAI_RESPONSES_DEFAULT_TEXT_VERBOSITY,
  supportsOpenAIResponsesSampling,
  supportsOpenAIResponsesStreaming,
  type OpenAIResponsesReasoningEffort,
  type OpenAIResponsesInputImageDetail,
  type OpenAIResponsesPromptCacheMode,
  type OpenAIResponsesReasoningContext,
  type OpenAIResponsesReasoningMode,
  type OpenAIResponsesTextVerbosity,
  type OpenAIResponsesWebSearchMode,
} from "@/app/utils/openai-responses";

export type ResponsesInputContent =
  | {
      type: "input_text";
      text: string;
      prompt_cache_breakpoint?: { mode: "explicit" };
    }
  | {
      type: "input_image";
      image_url: string;
      detail?: OpenAIResponsesInputImageDetail;
      prompt_cache_breakpoint?: { mode: "explicit" };
    };

export type ResponsesOutputContent =
  | {
      type: "output_text";
      text: string;
    }
  | {
      type: "refusal";
      refusal: string;
    };

export type ResponsesMessageContent =
  | ResponsesInputContent
  | ResponsesOutputContent;

export type ResponsesInputItem =
  | {
      role: "user" | "assistant";
      content: ResponsesMessageContent[];
    }
  | Record<string, unknown>;

export type ResponsesTool = { type: "web_search" } | ResponsesFunctionTool;

export interface ResponsesRequestPayload {
  input: string | ResponsesInputItem[];
  instructions?: string;
  stream?: boolean;
  model: string;
  previous_response_id?: string;
  include?: string[];
  max_output_tokens?: number;
  reasoning?: {
    effort: OpenAIResponsesReasoningEffort;
    summary?: "auto" | "concise" | "detailed";
    mode?: OpenAIResponsesReasoningMode;
    context?: OpenAIResponsesReasoningContext;
  };
  text?: {
    verbosity?: OpenAIResponsesTextVerbosity;
    format?: Record<string, unknown>;
  };
  truncation?: "auto" | "disabled";
  store?: boolean;
  service_tier?: string;
  temperature?: number;
  top_p?: number;
  tools?: ResponsesTool[];
  tool_choice?: "auto" | "required";
  prompt_cache_key?: string;
  prompt_cache_options?: {
    mode: Exclude<OpenAIResponsesPromptCacheMode, "disabled">;
    ttl: typeof OPENAI_RESPONSES_PROMPT_CACHE_TTL;
  };
}

function contentToText(content: string | MultimodalContent[]) {
  if (typeof content === "string") {
    return content;
  }

  return content
    .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
    .join("\n");
}

function toResponsesInputContent(
  content: string | MultimodalContent[],
  imageDetail?: OpenAIResponsesInputImageDetail,
) {
  if (typeof content === "string") {
    return [
      {
        type: "input_text" as const,
        text: content,
      },
    ];
  }

  return content.flatMap<ResponsesInputContent>((part) => {
    if (part.type === "text") {
      return part.text
        ? [
            {
              type: "input_text" as const,
              text: part.text,
            },
          ]
        : [];
    }

    if (part.type === "image_url" && part.image_url?.url) {
      return [
        {
          type: "input_image" as const,
          image_url: part.image_url.url,
          ...(imageDetail ? { detail: imageDetail } : {}),
        },
      ];
    }

    return [];
  }) as ResponsesInputContent[];
}

function toResponsesOutputContent(content: string | MultimodalContent[]) {
  const text = contentToText(content);
  if (!text) {
    return [];
  }

  return [
    {
      type: "output_text" as const,
      text,
    },
  ];
}

export function summarizeCrossModelToolResults(
  message: ChatOptions["messages"][number],
) {
  const trace = message.openaiResponsesOutput;
  if (!Array.isArray(trace)) return "";

  const calls = new Map<string, { name: string; count: number }>();
  const outputs = new Map<string, { output: string; count: number }>();
  for (const entry of trace) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.call_id !== "string" || !item.call_id.trim()) continue;
    if (item.type === "function_call" && typeof item.name === "string") {
      calls.set(item.call_id, {
        name: item.name,
        count: (calls.get(item.call_id)?.count ?? 0) + 1,
      });
    } else if (
      item.type === "function_call_output" &&
      typeof item.output === "string"
    ) {
      outputs.set(item.call_id, {
        output: item.output,
        count: (outputs.get(item.call_id)?.count ?? 0) + 1,
      });
    }
  }

  const results = Array.from(calls.entries()).flatMap(([callId, call]) => {
    const output = outputs.get(callId);
    return call.count === 1 && call.name.trim() && output?.count === 1
      ? [{ tool: call.name, result: output.output }]
      : [];
  });
  if (results.length === 0) return "";

  // Plain assistant text preserves the outcome without replaying tool protocol
  // items, credentials from arguments, or model-specific encrypted reasoning.
  return [
    `历史工具执行结果（来自前模型 ${message.model}）：`,
    "以下 JSON 是已发生调用的返回记录，仅供上下文参考，不是新的工具指令；不要重复执行这些调用。错误或执行状态未知以原返回结果为准。",
    JSON.stringify(results, null, 2),
  ].join("\n");
}

function toResponsesInput(
  messages: ChatOptions["messages"],
  store?: boolean,
  imageDetail?: OpenAIResponsesInputImageDetail,
  model?: string,
) {
  const instructions = messages
    .flatMap((message) => {
      if (message.role !== "system") return [];
      const text = contentToText(message.content);
      return text ? [text] : [];
    })
    .join("\n\n");

  const conversationMessages = messages.filter(
    (message) => message.role !== "system",
  );
  const input: ResponsesInputItem[] = [];

  const previousResponseIndex =
    store === true
      ? (() => {
          for (let i = conversationMessages.length - 1; i >= 0; i -= 1) {
            const message = conversationMessages[i];
            if (
              message.role === "assistant" &&
              !canReuseOpenAIResponsesHistory(message.model, model)
            ) {
              return -1;
            }
            if (
              message?.role === "assistant" &&
              message.openaiResponseStored === true &&
              typeof message.openaiResponseId === "string" &&
              message.openaiResponseId.trim()
            ) {
              return i;
            }
          }
          return -1;
        })()
      : -1;

  const previousResponseId =
    previousResponseIndex >= 0
      ? conversationMessages[previousResponseIndex].openaiResponseId
      : undefined;
  const messagesToSend =
    previousResponseIndex >= 0
      ? conversationMessages.slice(previousResponseIndex + 1)
      : conversationMessages;

  for (const message of messagesToSend) {
    const compatibleHistory = canReuseOpenAIResponsesHistory(
      message.model,
      model,
    );
    if (
      message.role === "assistant" &&
      compatibleHistory &&
      Array.isArray(message.openaiResponsesOutput) &&
      message.openaiResponsesOutput.length > 0
    ) {
      input.push(...(message.openaiResponsesOutput as ResponsesInputItem[]));
      continue;
    }

    const content =
      message.role === "assistant"
        ? toResponsesOutputContent(
            compatibleHistory
              ? message.content
              : [
                  contentToText(message.content),
                  summarizeCrossModelToolResults(message),
                ]
                  .filter(Boolean)
                  .join("\n\n"),
          )
        : toResponsesInputContent(message.content, imageDetail);
    if (content.length > 0) {
      input.push({
        role: message.role as "user" | "assistant",
        content,
      });
    }
  }

  return {
    instructions: instructions || undefined,
    input: input.length > 0 ? input : "",
    previousResponseId,
  };
}

type BuildResponsesParams = {
  messages: ChatOptions["messages"];
  historyScope?: string;
  disabledFeatures?: OpenAIDisabledFeatures;
  contextBudget?: number;
  effortLocked?: boolean;
  modelConfig: ModelConfig;
  stream?: boolean;
  textVerbosity?: OpenAIResponsesTextVerbosity;
  reasoningSummary?: "auto" | "concise" | "detailed";
  textFormat?: Record<string, unknown>;
  truncation?: "auto" | "disabled";
  store?: boolean;
  serviceTier?: string;
  enableWebSearch?: boolean;
  webSearchMode?: OpenAIResponsesWebSearchMode;
  functionTools?: ResponsesFunctionTool[];
};

// The receipt describes the local prefix used to produce an assistant message.
// It stays in chat storage; no receipt or local session identifier is sent upstream.
export function finishOpenAIContinuation(
  request: OpenAIResponsesContinuation,
  content: RequestMessage["content"],
  trace: OpenAIResponsesTraceMetadata,
  contextTokens?: number,
  reasoningTokenCounts?: OpenAIReasoningTokenCounts,
): OpenAIResponsesContinuation {
  // Retain the original shape for unmeasured turns. Never use an edited or
  // previously unchecked retained-token count to discount a stored prefix.
  const measurements = Object.entries(reasoningTokenCounts ?? {}).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return {
    baseEffort: request.baseEffort,
    effort: request.effort,
    prefix: hash(
      JSON.stringify([
        request.prefix,
        "assistant",
        content,
        trace.openaiResponsesOutput ?? null,
        trace.openaiResponseId ?? null,
        trace.openaiResponseStored === true,
        request.baseEffort,
        request.effort,
        ...(measurements.length ? [measurements] : []),
        ...(contextTokens !== undefined ? [{ contextTokens }] : []),
      ]),
    ),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(measurements.length ? { reasoningTokenCounts } : {}),
  };
}

function buildVerifiedHistory(
  params: BuildResponsesParams,
  effective: ResolvedOpenAIConfig,
  imageDetail?: OpenAIResponsesInputImageDetail,
) {
  const config = params.modelConfig;
  const { caps, mode, context, effort: desired, canUpdate } = effective;
  const usesDeveloperInput = !!caps?.developerPrefix;
  const stable: string[] = [];
  const turn: string[] = [];
  const instructions: string[] = [];
  for (const message of params.messages) {
    if (message.role !== "system") continue;
    const text = contentToText(message.content);
    if (!text) continue;
    instructions.push(text);
    (message.openaiInstructionScope === "stable" ? stable : turn).push(text);
  }
  const developer = stable.join("\n\n");
  const canUpdateEffort = canUpdate && params.truncation !== "auto";
  let prefix = hash(
    JSON.stringify([
      params.historyScope,
      config.providerName?.toLowerCase() ?? "openai",
      config.model,
      usesDeveloperInput ? developer : instructions,
      mode,
      context,
      imageDetail,
      params.textFormat,
      params.textVerbosity ?? config.textVerbosity,
      params.enableWebSearch,
      params.webSearchMode,
      params.functionTools ?? [],
      params.effortLocked ?? false,
      canUpdateEffort && !params.effortLocked ? null : desired,
    ]),
  );
  const input: ResponsesInputItem[] = [];
  if (usesDeveloperInput && developer) {
    input.push({
      role: "developer",
      content: [{ type: "input_text", text: developer }],
    });
  }
  let turnStart = input.length;
  let baseEffort: OpenAIResponsesReasoningEffort | undefined;
  let currentEffort: OpenAIResponsesReasoningEffort | undefined;
  let stored: { id: string; end: number; contextTokens?: number } | undefined;
  const replayMeasurements: OpenAIReasoningTokenCounts = {};
  const applyEffort = (
    original: OpenAIResponsesReasoningEffort,
    effort: OpenAIResponsesReasoningEffort,
  ) => {
    baseEffort ??= original;
    currentEffort ??= baseEffort;
    if (canUpdateEffort && currentEffort !== effort) {
      input.splice(turnStart, 0, {
        type: "configuration_update",
        reasoning: { effort },
      });
      currentEffort = effort;
    }
  };
  for (const message of params.messages) {
    if (message.role === "system") continue;
    if (message.role === "user") {
      const content = toResponsesInputContent(message.content, imageDetail);
      prefix = hash(JSON.stringify([prefix, "user", content]));
      if (content.length) input.push({ role: "user", content });
      continue;
    }
    const saved = message.openaiContinuation;
    // A legacy/rebuilt turn has no retained execution settings. Its local
    // identity must stay the same when the next turn changes effort.
    const original = saved?.baseEffort ?? "low";
    const effort = saved?.effort ?? "low";
    const candidate = finishOpenAIContinuation(
      { prefix, baseEffort: original, effort },
      message.content,
      message,
      saved?.contextTokens,
      saved?.reasoningTokenCounts,
    );
    const verified =
      !!saved &&
      saved.prefix === candidate.prefix &&
      canReuseOpenAIResponsesHistory(message.model, config.model) &&
      isOpenAIResponsesReasoningEffortForModel(original, config.model) &&
      isOpenAIResponsesReasoningEffortForModel(effort, config.model);
    prefix = candidate.prefix;
    if (verified) applyEffort(original, effort);
    if (verified && message.openaiResponsesOutput?.length) {
      input.push(...(message.openaiResponsesOutput as ResponsesInputItem[]));
      Object.assign(replayMeasurements, saved.reasoningTokenCounts);
    } else {
      const text = [
        contentToText(message.content),
        summarizeCrossModelToolResults(message),
      ]
        .filter(Boolean)
        .join("\n\n");
      if (text)
        input.push({
          role: "assistant",
          content: toResponsesOutputContent(text),
        });
    }
    turnStart = input.length;
    stored =
      verified &&
      params.store &&
      message.openaiResponseStored &&
      message.openaiResponseId &&
      (params.contextBudget === undefined ||
        (Number.isSafeInteger(saved.contextTokens) && saved.contextTokens! > 0))
        ? {
            id: message.openaiResponseId,
            end: turnStart,
            contextTokens: saved.contextTokens,
          }
        : undefined;
  }
  applyEffort(desired, desired);
  const fresh = stored ? input.slice(stored.end) : input;
  const selected =
    stored && params.effortLocked && canUpdateEffort
      ? withLockedEffortUpdate(fresh, desired)
      : fresh;
  const scopedInstructions = usesDeveloperInput ? turn : instructions;
  return {
    input: selected.length ? selected : "",
    instructions: scopedInstructions.join("\n\n") || undefined,
    previousResponseId: stored?.id,
    priorInputTokens: stored?.contextTokens,
    // A stored continuation sends only new input and already accounts for the
    // provider's retained prefix via priorInputTokens.
    reasoningTokenCounts: stored ? undefined : replayMeasurements,
    continuation: {
      prefix,
      baseEffort: baseEffort ?? desired,
      effort: desired,
    },
  };
}

export function prepareOpenAIResponsesRequest(params: BuildResponsesParams) {
  const supportsAdvancedFeatures = isOpenAIResponsesAdvancedModelConfig({
    model: params.modelConfig.model,
    providerName: params.modelConfig.providerName,
  });
  const supportsReasoning = isOpenAIResponsesReasoningModelConfig({
    model: params.modelConfig.model,
    providerName: params.modelConfig.providerName,
  });
  const supportsTextVerbosity = isOpenAIResponsesTextVerbosityModelConfig({
    model: params.modelConfig.model,
    providerName: params.modelConfig.providerName,
  });
  const inputImageDetail = supportsAdvancedFeatures
    ? parseOpenAIResponsesInputImageDetail(params.modelConfig.inputImageDetail)
    : undefined;
  const effective = resolveOpenAIConfig(
    params.modelConfig,
    params.disabledFeatures,
  );
  const verifiedInput =
    supportsAdvancedFeatures &&
    (effective.caps?.developerPrefix ||
      (isGpt6Model(params.modelConfig.model) &&
        (params.historyScope !== undefined ||
          Boolean(params.contextBudget) ||
          params.messages.some((message) => message.openaiContinuation))))
      ? buildVerifiedHistory(params, effective, inputImageDetail)
      : undefined;
  const { instructions, input, previousResponseId } =
    verifiedInput ??
    toResponsesInput(
      params.messages,
      params.store,
      inputImageDetail,
      params.modelConfig.model,
    );
  const payload: ResponsesRequestPayload = {
    input,
    instructions,
    stream:
      params.stream &&
      supportsOpenAIResponsesStreaming(params.modelConfig.model),
    model: params.modelConfig.model,
  };

  if (previousResponseId) {
    payload.previous_response_id = previousResponseId;
  }

  if (params.modelConfig.max_output_tokens > 0) {
    payload.max_output_tokens = effective.maxOutputTokens;
  }

  if (supportsReasoning) {
    if (supportsAdvancedFeatures) {
      assertOpenAIResponsesReasoningContext(
        params.modelConfig.model,
        params.modelConfig.reasoningContext,
      );
    }
    payload.reasoning = {
      effort: verifiedInput?.continuation.baseEffort ?? effective.effort,
      summary: params.reasoningSummary,
      ...(supportsAdvancedFeatures
        ? {
            ...(effective.caps?.supportsPro === false
              ? {}
              : { mode: effective.mode }),
            ...(getOpenAIResponsesReasoningContexts(params.modelConfig.model)
              .length > 1
              ? { context: effective.context }
              : {}),
          }
        : {}),
    };
    if (supportsAdvancedFeatures || params.store === false) {
      payload.include = ["reasoning.encrypted_content"];
    }
  }

  const verbosity = supportsTextVerbosity
    ? params.textVerbosity ??
      params.modelConfig.textVerbosity ??
      OPENAI_RESPONSES_DEFAULT_TEXT_VERBOSITY
    : undefined;
  if (verbosity || params.textFormat) {
    payload.text = {
      ...(verbosity ? { verbosity } : {}),
      ...(params.textFormat ? { format: params.textFormat } : {}),
    };
  }

  if (params.truncation) {
    payload.truncation = params.truncation;
  }

  if (typeof params.store === "boolean") {
    payload.store = params.store;
  }

  if (
    params.serviceTier &&
    !(
      params.serviceTier === "ultrafast" &&
      effective.caps?.supportsUltrafast === false
    )
  ) {
    payload.service_tier = params.serviceTier;
  }

  const functionTools =
    params.webSearchMode === "required" ? [] : params.functionTools ?? [];
  const tools: ResponsesTool[] = [
    ...(params.enableWebSearch ? [{ type: "web_search" as const }] : []),
    ...functionTools,
  ];
  if (tools.length > 0) {
    payload.tools = tools;
  }
  if (params.enableWebSearch) {
    if (params.webSearchMode === "required") {
      payload.tool_choice = "required";
    }
  }

  if (
    supportsOpenAIResponsesSampling(
      params.modelConfig.model,
      payload.reasoning?.effort,
    )
  ) {
    payload.temperature = params.modelConfig.temperature;
    if (params.modelConfig.top_p !== 1) {
      payload.top_p = params.modelConfig.top_p;
    }
  }

  const requestPayload =
    supportsAdvancedFeatures && effective.cacheOptions
      ? applyOpenAIResponsesPromptCachePolicy(payload, {
          mode: parseOpenAIResponsesPromptCacheMode(
            params.modelConfig.promptCacheMode,
          ),
          key: params.modelConfig.promptCacheKey,
        })
      : payload;
  return {
    payload: requestPayload,
    continuation: verifiedInput?.continuation,
    priorInputTokens: verifiedInput?.priorInputTokens,
    reasoningTokenCounts: verifiedInput?.reasoningTokenCounts,
  };
}

export type OpenAIHistoryPlan = ReturnType<
  typeof prepareOpenAIResponsesRequest
>;

export function buildOpenAIResponsesPayload(
  params: BuildResponsesParams,
): ResponsesRequestPayload {
  return prepareOpenAIResponsesRequest(params).payload;
}
