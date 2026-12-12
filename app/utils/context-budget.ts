import type { ModelConfigMeta } from "./public-app-config";
import {
  clampOpenAIResponsesMaxOutputTokens,
  getOpenAIResponsesModelCapabilities,
  isGpt6Model,
  isOpenAIResponsesAdvancedModelConfig,
  OPENAI_GPT_56_MAX_OUTPUT_TOKENS,
} from "./openai-responses";
import { estimateTokenLength } from "./token";
import { hash } from "./hmac";

export const DEFAULT_CONTEXT_BUDGET_TOKENS = 16_384;
export const OPENAI_CONTEXT_WINDOW_TOKENS = 1_050_000;
export const OPENAI_INPUT_SAFETY_MARGIN_TOKENS = 64_000;

export function getSummaryTriggerTokens(budget: number) {
  return Math.ceil(budget * 0.75);
}

export function parseContextBudgetTokens(raw?: string) {
  const value = raw?.trim();
  if (!value) return DEFAULT_CONTEXT_BUDGET_TOKENS;
  const budget = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(budget)) {
    throw new Error(
      "OPENAI_CONTEXT_BUDGET_TOKENS must be a nonnegative integer.",
    );
  }
  return budget;
}

type HistoryConfig = {
  model?: string;
  providerName?: string;
  historyMessageCount?: number;
  historyMode?: "tokens" | "count";
  contextBudgetTokens?: number;
  reasoningContext?: string;
};

export function supportsOpenAIContextBudget(config: HistoryConfig) {
  return (
    isGpt6Model(config.model) &&
    isOpenAIResponsesAdvancedModelConfig(config) &&
    config.reasoningContext !== "all_turns"
  );
}

function explicitlySet(meta: ModelConfigMeta | undefined, field: string) {
  const source = meta?.[field]?.source;
  return (
    source === "user_override" ||
    source === "conversation_override" ||
    source === "admin_forced"
  );
}

export function historyModePreference(
  config: HistoryConfig,
  meta?: ModelConfigMeta,
) {
  if (config.historyMode) return config.historyMode;
  // Older backups predate field provenance. A non-default count (including
  // zero) represents an existing choice until the user opts into a budget.
  const explicitCount =
    explicitlySet(meta, "historyMessageCount") ||
    (!meta?.historyMessageCount &&
      config.historyMessageCount !== undefined &&
      config.historyMessageCount !== 4);
  const previousBudgetChoice =
    meta?.contextBudgetTokens?.source === "conversation_override" ||
    (meta?.contextBudgetTokens?.source === "user_override" &&
      meta?.historyMessageCount?.source !== "conversation_override");
  if (previousBudgetChoice) return "tokens";
  if (explicitCount) return "count";
}

export function resolveOpenAIContextBudget(
  config: HistoryConfig,
  meta?: ModelConfigMeta,
  deploymentBudget?: number,
) {
  if (deploymentBudget === 0 || !supportsOpenAIContextBudget(config)) return 0;
  if (
    meta?.historyMessageCount?.locked ||
    historyModePreference(config, meta) === "count"
  )
    return 0;
  if (meta?.contextBudgetTokens?.locked && deploymentBudget !== undefined)
    return deploymentBudget;
  return (
    config.contextBudgetTokens ??
    deploymentBudget ??
    DEFAULT_CONTEXT_BUDGET_TOKENS
  );
}

export function getEffectiveOpenAIInputBudget(
  model: string,
  maxOutputTokens: number,
  budget: number,
) {
  const caps = getOpenAIResponsesModelCapabilities(model);
  const output =
    maxOutputTokens > 0
      ? clampOpenAIResponsesMaxOutputTokens(maxOutputTokens, model)
      : caps?.maxOutputTokens ?? OPENAI_GPT_56_MAX_OUTPUT_TOKENS;
  const inputLimit = Math.min(
    caps?.maxInputTokens ?? Infinity,
    (caps?.contextWindowTokens ?? OPENAI_CONTEXT_WINDOW_TOKENS) - output,
  );
  return Math.min(budget, inputLimit - OPENAI_INPUT_SAFETY_MARGIN_TOKENS);
}

// Read common inline image headers without decoding/uploading the image, or
// fetching an external URL merely to estimate its size.
function imageDimensions(url: unknown): [number, number] | undefined {
  if (typeof url !== "string" || !url.startsWith("data:image/")) return;
  const comma = url.indexOf(",");
  if (comma < 0 || !url.slice(0, comma).endsWith(";base64")) return;
  let bytes: DataView;
  try {
    const prefix = url.slice(comma + 1, comma + 1 + 32768);
    const binary = atob(prefix);
    bytes = new DataView(
      Uint8Array.from(binary, (c) => c.charCodeAt(0)).buffer,
    );
  } catch {
    return;
  }
  if (bytes.byteLength < 24) return;
  const magic = bytes.getUint32(0);
  if (magic === 0x89504e47) return [bytes.getUint32(16), bytes.getUint32(20)];
  if (magic === 0x47494638)
    return [bytes.getUint16(6, true), bytes.getUint16(8, true)];
  if (
    magic === 0x52494646 &&
    bytes.byteLength >= 30 &&
    bytes.getUint32(8) === 0x57454250
  ) {
    const format = bytes.getUint32(12);
    if (format === 0x56503858) {
      const uint24 = (pos: number) =>
        bytes.getUint16(pos, true) + bytes.getUint8(pos + 2) * 65536;
      return [uint24(24) + 1, uint24(27) + 1];
    }
    if (format === 0x56503820)
      return [
        bytes.getUint16(26, true) & 0x3fff,
        bytes.getUint16(28, true) & 0x3fff,
      ];
    if (format === 0x5650384c) {
      const size = bytes.getUint32(21, true);
      return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
    }
  }
  if (bytes.getUint16(0) === 0xffd8) {
    let offset = 2;
    while (offset + 9 <= bytes.byteLength && bytes.getUint8(offset) === 0xff) {
      const marker = bytes.getUint8(offset + 1);
      const length = bytes.getUint16(offset + 2);
      if (marker >= 0xc0 && marker <= 0xc3) {
        return [bytes.getUint16(offset + 7), bytes.getUint16(offset + 5)];
      }
      if (length < 2) break;
      offset += 2 + length;
    }
  }
}

function imageTokens(url: unknown, detail: unknown) {
  // 32px visual patches. Remote or unknown formats use the detail ceiling;
  // the actual charge is reported by the provider in usage.input_tokens.
  const ceiling =
    detail === "low"
      ? 256
      : detail === "original" || detail === "auto"
      ? 30000
      : 2500;
  const size = imageDimensions(url);
  const patches =
    size && size[0] && size[1]
      ? Math.ceil(size[0] / 32) * Math.ceil(size[1] / 32)
      : ceiling;
  return Math.min(ceiling, patches) + 8;
}

export type OpenAIReasoningTokenCounts = Record<string, number>;

export function measureOpenAIReasoningTokens(
  output: readonly unknown[],
  usage?: {
    output_tokens?: number;
    output_tokens_details?: { reasoning_tokens?: number };
  },
): OpenAIReasoningTokenCounts {
  const counts: OpenAIReasoningTokenCounts = {};
  const reported =
    usage?.output_tokens_details?.reasoning_tokens ?? usage?.output_tokens;
  if (
    typeof reported !== "number" ||
    !Number.isSafeInteger(reported) ||
    reported < 0
  )
    return counts;
  const envelopes = output.flatMap((item) =>
    item &&
    typeof item === "object" &&
    "type" in item &&
    item.type === "reasoning" &&
    "encrypted_content" in item &&
    typeof item.encrypted_content === "string" &&
    item.encrypted_content
      ? [item.encrypted_content]
      : [],
  );
  // Usage is reported per round. Complete output items are replayed together.
  // Keep a proportional estimate for each envelope, rounded up when split.
  const bytes = envelopes.reduce((sum, envelope) => sum + envelope.length, 0);
  for (const envelope of envelopes) {
    counts[hash(envelope)] = Math.ceil((reported * envelope.length) / bytes);
  }
  return counts;
}

export function estimateOpenAIContextTokens(
  value: unknown,
  reasoningCounts?: OpenAIReasoningTokenCounts,
): number {
  if (value == null) return 0;
  if (typeof value === "string") return Math.ceil(estimateTokenLength(value));
  let opaqueTokens = 0;
  const text = JSON.stringify(value, (key, item) => {
    if (key === "encrypted_content" && typeof item === "string") {
      // A few reasoning tokens can travel in a multi-kilobyte encrypted
      // envelope. Only reuse usage associated with the identical ciphertext.
      const measured = reasoningCounts?.[hash(item)];
      opaqueTokens +=
        typeof measured === "number" &&
        Number.isSafeInteger(measured) &&
        measured >= 0
          ? measured
          : item.length;
      return "";
    }
    if (item?.type === "input_image" || item?.type === "image_url") {
      const image = item.image_url;
      opaqueTokens += imageTokens(
        typeof image === "string" ? image : image?.url,
        item.detail ?? image?.detail,
      );
      return { type: "input_image" };
    }
    return item;
  });
  return opaqueTokens + Math.ceil(estimateTokenLength(text ?? ""));
}

export class OpenAIContextBudgetError extends Error {
  constructor(
    readonly estimate: number,
    readonly budget: number,
  ) {
    super(
      `Estimated input (${estimate} tokens) exceeds the context budget (${budget}). Increase the budget or shorten the input or attachments.`,
    );
    this.name = "OpenAIContextBudgetError";
  }
}

type BudgetedRequest = {
  model: string;
  input?: unknown;
  instructions?: string;
  tools?: unknown;
  text?: unknown;
  max_output_tokens?: number;
};

export function estimateOpenAIRequestTokens(
  payload: BudgetedRequest,
  priorInputTokens = 0,
  reasoningCounts?: OpenAIReasoningTokenCounts,
) {
  return (
    priorInputTokens +
    estimateOpenAIContextTokens(
      {
        input: payload.input,
        instructions: payload.instructions,
        tools: payload.tools,
        text: payload.text,
      },
      reasoningCounts,
    )
  );
}

export function assertOpenAIContextBudget(
  payload: BudgetedRequest,
  budget?: number,
  priorInputTokens = 0,
  reasoningCounts?: OpenAIReasoningTokenCounts,
) {
  if (!budget) return 0;
  const limit = getEffectiveOpenAIInputBudget(
    payload.model,
    payload.max_output_tokens ?? 0,
    budget,
  );
  const estimate = estimateOpenAIRequestTokens(
    payload,
    priorInputTokens,
    reasoningCounts,
  );
  if (estimate > limit) throw new OpenAIContextBudgetError(estimate, limit);
  return estimate;
}
