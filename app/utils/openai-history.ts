import { estimateTokenLength } from "./token";
import type { ChatMessage } from "../store/chat-types";
import { prepareOpenAIResponsesRequest } from "../client/platforms/openai-responses-builder";
export {
  OPENAI_CONTEXT_WINDOW_TOKENS as OPENAI_GPT_56_CONTEXT_WINDOW_TOKENS,
  OPENAI_INPUT_SAFETY_MARGIN_TOKENS as OPENAI_GPT_56_INPUT_SAFETY_MARGIN_TOKENS,
} from "./context-budget";
import {
  estimateOpenAIRequestTokens,
  OPENAI_CONTEXT_WINDOW_TOKENS,
  OPENAI_INPUT_SAFETY_MARGIN_TOKENS,
} from "./context-budget";
import {
  clampOpenAIResponsesMaxOutputTokens,
  getOpenAIResponsesModelCapabilities,
  OPENAI_GPT_56_MAX_OUTPUT_TOKENS,
} from "./openai-responses";

type HistoryRequest = Omit<
  Parameters<typeof prepareOpenAIResponsesRequest>[0],
  "historyScope" | "messages"
>;

export function openAIHistoryScope(
  sessionId: string,
  clearIndex: number | undefined,
  cursor: number,
) {
  return JSON.stringify([sessionId, clearIndex ?? 0, cursor]);
}

export function createOpenAIHistoryMeter(
  request: HistoryRequest,
  pending: ChatMessage | undefined,
) {
  return (messages: ChatMessage[], historyScope: string) => {
    const { payload, priorInputTokens, reasoningTokenCounts } =
      prepareOpenAIResponsesRequest({
        ...request,
        historyScope,
        messages: pending ? messages.concat(pending) : messages,
      });
    return estimateOpenAIRequestTokens(
      payload,
      priorInputTokens,
      reasoningTokenCounts,
    );
  };
}

type OpenAIHistoryMessage = {
  role?: string;
  content: unknown;
  openaiResponsesOutput?: unknown[];
};

export type OpenAIHistorySegment<T extends OpenAIHistoryMessage> = {
  messages: T[];
  pinned: boolean;
};

export class OpenAIResponsesRecoveryContextLimitError extends Error {
  constructor() {
    super("OpenAI Responses recovery trace exceeds the input context budget");
    this.name = "OpenAIResponsesRecoveryContextLimitError";
  }
}

export class OpenAIResponsesFixedInputContextLimitError extends Error {
  constructor() {
    super("OpenAI Responses fixed input exceeds the input context budget");
    this.name = "OpenAIResponsesFixedInputContextLimitError";
  }
}

export function estimateOpenAIResponsesInputTokens(
  message: OpenAIHistoryMessage,
) {
  let serializedContent: string;
  try {
    serializedContent = JSON.stringify({
      role: message.role,
      content: message.content,
    });
  } catch {
    serializedContent = String(message.content ?? "");
  }
  const contentTokens = Math.ceil(estimateTokenLength(serializedContent));

  let replayTokens = 0;
  if (message.openaiResponsesOutput?.length) {
    let serializedReplay: string;
    try {
      serializedReplay = JSON.stringify(message.openaiResponsesOutput);
    } catch {
      serializedReplay = String(message.openaiResponsesOutput);
    }
    // Encrypted reasoning and tool replay data are opaque/high-entropy. UTF-8
    // bytes are a conservative ceiling; natural-language token heuristics can
    // undercount base64 by several times.
    replayTokens = new TextEncoder().encode(serializedReplay).byteLength;
  }

  return Math.max(1, contentTokens + replayTokens);
}

function getReservedOutputTokens(model: string, maxOutputTokens: number) {
  if (!Number.isFinite(maxOutputTokens) || maxOutputTokens <= 0) {
    return OPENAI_GPT_56_MAX_OUTPUT_TOKENS;
  }
  return clampOpenAIResponsesMaxOutputTokens(maxOutputTokens, model);
}

export function getOpenAIAllTurnsHistoryTokenBudget(params: {
  model: string;
  maxOutputTokens: number;
  fixedMessages: OpenAIHistoryMessage[];
}) {
  const fixedInputTokens = params.fixedMessages.reduce(
    (total, message) => total + estimateOpenAIResponsesInputTokens(message),
    0,
  );
  const capabilities = getOpenAIResponsesModelCapabilities(params.model);
  const contextBudget =
    (capabilities?.contextWindowTokens ?? OPENAI_CONTEXT_WINDOW_TOKENS) -
    getReservedOutputTokens(params.model, params.maxOutputTokens);
  const remainingBudget =
    Math.min(capabilities?.maxInputTokens ?? Infinity, contextBudget) -
    OPENAI_INPUT_SAFETY_MARGIN_TOKENS -
    fixedInputTokens;
  if (remainingBudget < 0) {
    throw new OpenAIResponsesFixedInputContextLimitError();
  }
  return remainingBudget;
}

export function selectOpenAIAllTurnsHistory<
  T extends OpenAIHistoryMessage,
>(params: {
  model: string;
  maxOutputTokens: number;
  fixedMessages: OpenAIHistoryMessage[];
  segments: OpenAIHistorySegment<T>[];
}) {
  const budget = getOpenAIAllTurnsHistoryTokenBudget(params);
  const segmentCosts = params.segments.map((segment) =>
    segment.messages.reduce(
      (total, message) => total + estimateOpenAIResponsesInputTokens(message),
      0,
    ),
  );
  return selectRecentHistoryTurns(params.segments, segmentCosts, budget);
}

export function selectRecentHistoryTurns<T>(
  segments: { messages: T[]; pinned: boolean }[],
  segmentCosts: number[],
  budget: number,
  recoveryError = new OpenAIResponsesRecoveryContextLimitError(),
) {
  const selected = new Set<number>();
  let remainingBudget = budget;

  for (let index = 0; index < segments.length; index += 1) {
    if (!segments[index].pinned) continue;
    remainingBudget -= segmentCosts[index];
    selected.add(index);
  }

  if (remainingBudget < 0) {
    throw recoveryError;
  }

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (selected.has(index)) continue;
    const segmentCost = segmentCosts[index];
    if (segmentCost > remainingBudget) break;
    remainingBudget -= segmentCost;
    selected.add(index);
  }

  return segments.flatMap((segment, index) =>
    selected.has(index) ? segment.messages : [],
  );
}
