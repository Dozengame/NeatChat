import type {
  ChatOptions,
  OpenAIResponsesContinuation,
  OpenAIResponsesTraceMetadata,
} from "../types";
import { finishOpenAIContinuation } from "./openai-responses-builder";
import {
  assertOpenAIContextBudget,
  estimateOpenAIContextTokens,
  measureOpenAIReasoningTokens,
  type OpenAIReasoningTokenCounts,
  OpenAIContextBudgetError,
} from "@/app/utils/context-budget";
import {
  EventStreamContentType,
  fetchEventSource,
} from "@fortaine/fetch-event-source";

import type { ChatMessageTool } from "@/app/store";
import type { FunctionToolItem } from "@/app/store/plugin";
import { fetch as tauriFetch } from "@/app/utils/stream";
import { OpenAIRequestSizeError } from "@/app/utils/openai-transport";
import { serializeOpenAIResponsesBody } from "./openai-responses-body";
import {
  getAccessRestrictedPublicErrorMessage,
  getPublicUpstreamErrorMessage,
  hasUpstreamErrorPayload,
} from "@/app/utils/public-error";
import Locale from "@/app/locales";
import type { ResponsesRequestPayload } from "./openai-responses-builder";

export type ResponsesFunctionTool = {
  type: "function";
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
  strict?: boolean;
};

export type ResponsesFunctionCall = {
  id: string;
  type: "function_call";
  call_id: string;
  name: string;
  arguments: string;
};

export type ResponsesFunctionCallOutput = {
  type: "function_call_output";
  call_id: string;
  output: string;
};

export type PluginFunctionExecutor = (
  args: Record<string, unknown>,
  options?: { signal?: AbortSignal },
) => unknown | Promise<unknown>;

type CachedToolExecution = {
  signature: string;
  output: ResponsesFunctionCallOutput;
  outcome: "completed" | "unknown";
};

export type ResponsesRoundResult = {
  id?: string;
  output: Record<string, unknown>[];
  calls: ResponsesFunctionCall[];
  text: string;
  response?: Response;
  contextTokens?: number;
  reasoningTokenCounts?: OpenAIReasoningTokenCounts;
};

type ToolCallbacks = {
  onUpdate?: (message: string, chunk: string) => void;
  onFinish?: (
    message: string,
    response: Response,
    metadata?: OpenAIResponsesTraceMetadata,
  ) => void;
  onError?: (error: Error, metadata?: OpenAIResponsesTraceMetadata) => void;
  onToolCheckpoint?: ChatOptions["onToolCheckpoint"];
  onBeforeTool?: (tool: ChatMessageTool) => void;
  onAfterTool?: (tool: ChatMessageTool) => void;
};

const FUNCTION_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_MAX_TOOL_ROUNDS = 4;
const DEFAULT_MAX_TOOL_CALLS = 8;
const TOOL_OUTCOME_UNKNOWN_MESSAGE =
  "Tool execution outcome is unknown; do not retry automatically.";

class ToolExecutionOutcomeUnknownError extends Error {
  constructor() {
    super(TOOL_OUTCOME_UNKNOWN_MESSAGE);
    this.name = "ToolExecutionOutcomeUnknownError";
  }
}

function cloneSchema(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") {
    return { type: "object", properties: {} };
  }

  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

export function adaptPluginToolsForResponses(
  tools: FunctionToolItem[],
  funcs: Record<string, PluginFunctionExecutor>,
) {
  const names = new Set<string>();
  const responsesTools: ResponsesFunctionTool[] = [];
  const executors: Record<string, PluginFunctionExecutor> = {};

  for (const tool of tools) {
    if (tool?.type !== "function" || !tool.function) continue;
    const name = tool.function.name;
    if (!FUNCTION_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid Plugin function name: ${name}`);
    }
    if (names.has(name)) {
      throw new Error(`Duplicate Plugin function name: ${name}`);
    }
    const executor = funcs[name];
    if (!Object.hasOwn(funcs, name) || typeof executor !== "function") {
      throw new Error(`Missing executor for Plugin function: ${name}`);
    }

    names.add(name);
    responsesTools.push({
      type: "function",
      name,
      ...(tool.function.description
        ? { description: tool.function.description }
        : {}),
      parameters: cloneSchema(tool.function.parameters),
      strict: false,
    });
    executors[name] = executor;
  }

  return { tools: responsesTools, executors };
}

export function hasPendingResponsesToolRecovery(
  messages: readonly { openaiResponsesRecoveryPending?: boolean }[],
) {
  return messages.some(
    (message) => message.openaiResponsesRecoveryPending === true,
  );
}

/** Total rendered input plus generated output for a stored response chain. */
export function getResponseContextTokens(usage?: {
  input_tokens?: number;
  output_tokens?: number;
}): number | undefined {
  if (
    !usage ||
    !Number.isSafeInteger(usage.input_tokens) ||
    !Number.isSafeInteger(usage.output_tokens) ||
    usage.input_tokens! < 0 ||
    usage.output_tokens! < 0
  )
    return undefined;
  return usage.input_tokens! + usage.output_tokens!;
}

export function presentOpenAIRequestError(error: Error) {
  if (error instanceof OpenAIRequestSizeError) {
    return new Error(Locale.Error.OpenAIRequestTooLarge);
  }
  if (error.name === "TimeoutError") {
    return Object.assign(new Error(Locale.Error.OpenAIResponseTimeout), {
      name: "TimeoutError",
    });
  }
  return error instanceof OpenAIContextBudgetError
    ? new Error(
        `${Locale.Error.ContextBudgetExceeded} (${error.estimate} / ${error.budget})`,
      )
    : error;
}

export function extractOpenAIResponsesText(response: any) {
  const outputText =
    typeof response?.output_text === "string"
      ? response.output_text
      : undefined;
  const parts: string[] = [];
  const citations = new Map<string, string>();
  const outputItems = Array.isArray(response?.output) ? response.output : [];
  const finalItems = outputItems.filter(
    (item: any) => item?.phase === "final_answer",
  );
  const answers = finalItems.length
    ? finalItems
    : outputItems.filter((item: any) => item?.phase !== "commentary");
  for (const output of answers) {
    if (output?.type !== "message" || !Array.isArray(output.content)) continue;
    for (const content of output.content) {
      if (content?.type === "refusal" && content.refusal) {
        parts.push(content.refusal);
        continue;
      }
      if (content?.type === "output_text" && content.text) {
        parts.push(content.text);
        for (const annotation of content.annotations ?? []) {
          if (annotation?.type === "url_citation" && annotation.url) {
            citations.set(annotation.url, annotation.title || annotation.url);
          }
        }
      }
    }
  }

  const hasPhase = outputItems.some(
    (item: any) =>
      item?.phase === "commentary" || item?.phase === "final_answer",
  );
  const text = parts.join("") || (!hasPhase ? outputText : "") || "";
  if (!text.trim()) return "";
  if (citations.size === 0) return text;

  const sources = Array.from(citations.entries())
    .map(([url, title]) => `- [${title}](${url})`)
    .join("\n");
  return `${text}\n\n${Locale.Chat.SourcesHeading}:\n${sources}`;
}

function isResponsesFunctionCall(
  value: unknown,
): value is ResponsesFunctionCall {
  const item = value as
    | (Partial<ResponsesFunctionCall> & { status?: string })
    | undefined;
  return (
    item?.type === "function_call" &&
    (item.status === undefined || item.status === "completed") &&
    typeof item.id === "string" &&
    !!item.id.trim() &&
    typeof item.call_id === "string" &&
    !!item.call_id.trim() &&
    typeof item.name === "string" &&
    FUNCTION_NAME_PATTERN.test(item.name) &&
    typeof item.arguments === "string"
  );
}

type StreamedContentPart = {
  type: string;
  text?: string;
  refusal?: string;
  annotations?: unknown[];
};
type StreamedMessage = {
  type: "message";
  role: "assistant";
  id?: string;
  phase?: string;
  status?: string;
  content: StreamedContentPart[];
};

function setStreamedContentPart(
  message: StreamedMessage,
  index: number,
  part: StreamedContentPart,
) {
  const previous = message.content[index];
  message.content[index] = {
    ...previous,
    ...part,
    ...(part.annotations?.length
      ? { annotations: [...part.annotations] }
      : previous?.annotations?.length
      ? { annotations: previous.annotations }
      : {}),
  };
}

function mergeStreamedMessage(
  previous: StreamedMessage | undefined,
  item: StreamedMessage,
): StreamedMessage {
  const message = {
    ...previous,
    ...item,
    content: previous?.content.slice() ?? [],
  };
  item.content?.forEach((part, index) => {
    if (part) setStreamedContentPart(message, index, part);
  });
  return message;
}

export function createResponsesRoundCollector() {
  const doneItems = new Map<number, Record<string, unknown>>();
  const messages = new Map<number, StreamedMessage>();
  const itemIndexes = new Map<string, number>();
  let nextIndex = 0;
  let activeMessageIndex: number | undefined;
  let completedResponse: any;
  let incomplete = false;

  return {
    consume(event: any) {
      if (!event || typeof event !== "object") return undefined;

      if (event.type === "response.error" || event.type === "error") {
        if (event.code === "upstream_timeout") {
          throw Object.assign(new Error(Locale.Error.OpenAIResponseTimeout), {
            name: "TimeoutError",
          });
        }
        const detail =
          typeof event.error?.message === "string"
            ? event.error.message
            : typeof event.message === "string"
            ? event.message
            : undefined;
        throw new Error(
          getPublicUpstreamErrorMessage({
            fallback: "OpenAI Responses request failed",
            payload: event,
            detail,
          }),
        );
      }
      if (event.type === "response.failed") {
        const detail =
          typeof event.response?.error?.message === "string"
            ? event.response.error.message
            : undefined;
        throw new Error(
          getPublicUpstreamErrorMessage({
            fallback: "OpenAI Responses request failed",
            payload: event.response,
            detail,
          }),
        );
      }

      if (event.type === "response.incomplete") {
        incomplete = true;
        return;
      }
      if (completedResponse || incomplete) return;
      const itemId = event.item_id ?? event.item?.id;
      const isMessagePart =
        typeof event.type === "string" &&
        /^response\.(content_part|output_text|refusal)\./.test(event.type);
      const knownIndex =
        typeof itemId === "string" ? itemIndexes.get(itemId) : undefined;
      const index =
        Number.isInteger(event.output_index) && event.output_index >= 0
          ? (event.output_index as number)
          : knownIndex ??
            (typeof itemId === "string"
              ? nextIndex
              : isMessagePart
              ? activeMessageIndex ?? nextIndex
              : undefined);
      const outputIndex = index ?? NaN;
      if (index !== undefined) {
        if (typeof itemId === "string") itemIndexes.set(itemId, index);
        nextIndex = Math.max(nextIndex, index + 1);
        if (
          event.item?.type === "message" &&
          (event.type === "response.output_item.added" ||
            event.type === "response.output_item.done")
        ) {
          messages.set(
            index,
            mergeStreamedMessage(messages.get(index), event.item),
          );
          activeMessageIndex =
            event.type === "response.output_item.added" ? index : undefined;
        }
      }
      if (isMessagePart && index !== undefined) {
        const message =
          messages.get(index) ??
          ({
            type: "message",
            role: "assistant",
            ...(itemId ? { id: itemId } : {}),
            content: [],
          } as StreamedMessage);
        messages.set(index, message);
        activeMessageIndex = index;
        const partIndex =
          Number.isInteger(event.content_index) && event.content_index >= 0
            ? event.content_index
            : 0;
        if (event.type.startsWith("response.content_part.")) {
          if (event.part && typeof event.part.type === "string")
            setStreamedContentPart(message, partIndex, event.part);
          return undefined;
        }
        const isRefusal = event.type.startsWith("response.refusal.");
        const field = isRefusal ? "refusal" : "text";
        const part = message.content[partIndex] ?? {
          type: isRefusal ? "refusal" : "output_text",
        };
        message.content[partIndex] = part;
        if (event.type === "response.output_text.annotation.added") {
          if (event.annotation) {
            const annotations = (part.annotations ??= []);
            const position =
              Number.isInteger(event.annotation_index) &&
              event.annotation_index >= 0
                ? event.annotation_index
                : annotations.length;
            annotations[position] = event.annotation;
          }
          return undefined;
        }
        if (event.type.endsWith(".done") && typeof event[field] === "string") {
          part[field] = event[field];
          return undefined;
        }
        if (event.type.endsWith(".delta") && typeof event.delta === "string") {
          part[field] = (part[field] ?? "") + event.delta;
          return {
            kind: message.phase === "commentary" ? "commentary" : "text",
            delta: event.delta,
          } as const;
        }
      }

      if (event.type === "response.reasoning_summary_text.delta") {
        return typeof event.delta === "string"
          ? ({ kind: "reasoning", delta: event.delta } as const)
          : undefined;
      }

      // Arguments and added items are provisional. Only a completed item or
      // the final response's output can authorize an executable call.
      if (
        event.type === "response.output_item.done" &&
        Number.isInteger(outputIndex) &&
        event.item &&
        typeof event.item.type === "string"
      ) {
        const previous = doneItems.get(outputIndex);
        if (
          previous &&
          (previous.type === "function_call" ||
            event.item.type === "function_call") &&
          (previous.id !== event.item.id ||
            previous.call_id !== event.item.call_id ||
            previous.name !== event.item.name ||
            previous.arguments !== event.item.arguments)
        ) {
          throw new Error(Locale.Error.OpenAIInvalidToolCall);
        }
        doneItems.set(outputIndex, { ...event.item });
      } else if (event.type === "response.completed" && event.response) {
        completedResponse = event.response;
      }

      return undefined;
    },

    complete(): ResponsesRoundResult {
      if (
        incomplete ||
        typeof completedResponse?.id !== "string" ||
        !completedResponse.id.trim() ||
        hasUpstreamErrorPayload(completedResponse) ||
        (completedResponse.status !== undefined &&
          completedResponse.status !== "completed")
      ) {
        throw new Error(Locale.Error.OpenAIResponseIncomplete);
      }

      // Some gateways supply only a terminal response ID. The same collected
      // message used for display must then become the next turn's replay item.
      const terminal: Record<string, unknown>[] = Array.isArray(
        completedResponse.output,
      )
        ? completedResponse.output
        : [];
      // A partial terminal output must not discard completed reasoning or tool
      // items. Terminal versions still win for the items they do include.
      const indexed = new Map<number, Record<string, unknown>>(doneItems);
      const terminalCalls = new Map<string, Record<string, unknown>>();
      terminal.forEach((item, position) => {
        if (!item || typeof item !== "object") {
          throw new Error(Locale.Error.OpenAIResponseIncomplete);
        }
        if (item.type === "function_call" && typeof item.id === "string") {
          const seen = terminalCalls.get(item.id);
          if (seen) {
            if (
              seen.call_id !== item.call_id ||
              seen.name !== item.name ||
              seen.arguments !== item.arguments
            ) {
              throw new Error("Conflicting reuse of function call_id");
            }
            return;
          }
          terminalCalls.set(item.id, item);
        }
        const known =
          typeof item.id === "string" ? itemIndexes.get(item.id) : undefined;
        let index = known ?? position;
        const previous = indexed.get(index) ?? messages.get(index);
        if (
          known === undefined &&
          previous &&
          (previous.type !== item.type ||
            (previous.id && item.id && previous.id !== item.id))
        ) {
          // A sparse terminal array can start with a previously unseen item.
          // Never let its local array position overwrite a completed tool.
          index = nextIndex++;
        }
        const earlier = indexed.get(index);
        if (
          earlier?.type === "function_call" &&
          (item.type !== earlier.type ||
            earlier.call_id !== item.call_id ||
            earlier.name !== item.name)
        ) {
          throw new Error(Locale.Error.OpenAIInvalidToolCall);
        }
        const captured = messages.get(index);
        if (item.type === "message" && captured) {
          messages.set(
            index,
            mergeStreamedMessage(captured, item as StreamedMessage),
          );
        }
        indexed.set(index, item);
      });
      for (const [index, item] of messages) {
        const content = item.content.filter(Boolean);
        if (
          !content.length ||
          (indexed.has(index) && indexed.get(index)?.type !== "message")
        )
          continue;
        indexed.set(index, {
          ...item,
          content,
          ...(item.status === "in_progress" ? { status: "completed" } : {}),
        });
      }
      const rawOutput = Array.from(indexed.entries())
        .sort(([left], [right]) => left - right)
        .map(([, item]) => item);
      const callSignatures = new Map<string, string>();
      const output = rawOutput.filter((item) => {
        if (item.type !== "function_call") return true;
        if (!isResponsesFunctionCall(item)) {
          throw new Error(Locale.Error.OpenAIInvalidToolCall);
        }
        const signature = `${item.name}\n${item.arguments}`;
        const previous = callSignatures.get(item.call_id);
        if (previous === undefined) {
          callSignatures.set(item.call_id, signature);
          return true;
        }
        if (previous !== signature) {
          throw new Error(`Conflicting reuse of call_id ${item.call_id}`);
        }
        return false;
      });
      const calls = output.filter(isResponsesFunctionCall);
      const text = extractOpenAIResponsesText({ ...completedResponse, output });
      if (!calls.length && !text)
        throw new Error(Locale.Error.OpenAIResponseIncomplete);

      return {
        id: completedResponse.id,
        output,
        calls,
        text,
        contextTokens: getResponseContextTokens(completedResponse?.usage),
        reasoningTokenCounts: measureOpenAIReasoningTokens(
          output,
          completedResponse?.usage,
        ),
      };
    },
  };
}

function abortError() {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function getAbortReason(signal: AbortSignal) {
  return signal.reason instanceof Error ? signal.reason : abortError();
}

async function executeWithAbort<T>(
  operation: () => T | Promise<T>,
  signal: AbortSignal,
) {
  if (signal.aborted) throw getAbortReason(signal);

  let removeAbortListener: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    const rejectAborted = () => reject(getAbortReason(signal));
    signal.addEventListener("abort", rejectAborted, { once: true });
    removeAbortListener = () =>
      signal.removeEventListener("abort", rejectAborted);
  });

  try {
    return await Promise.race([Promise.resolve().then(operation), aborted]);
  } finally {
    removeAbortListener();
  }
}

function callSafely<T extends unknown[]>(
  callback: ((...args: T) => void) | undefined,
  ...args: T
) {
  try {
    callback?.(...args);
  } catch {
    // UI callback failures must not re-settle or replay tool side effects.
  }
}

function stringifyToolResult(value: unknown) {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  return JSON.stringify(value);
}

function toUiTool(call: ResponsesFunctionCall): ChatMessageTool {
  return {
    id: call.call_id,
    type: "function",
    function: {
      name: call.name,
      arguments: call.arguments,
    },
  };
}

function toolErrorOutput(type: string, message: string) {
  return JSON.stringify({ error: { type, message } });
}

async function validateToolArguments(
  schema: ResponsesFunctionTool["parameters"],
  args: Record<string, unknown>,
) {
  // The plugin's OpenAPI schema is non-strict on the wire. Check the actual
  // arguments here before making a request that may change external state.
  const [{ default: Ajv }, { default: addFormats }] = await Promise.all([
    import("ajv"),
    import("ajv-formats"),
  ]);
  const ajv = new Ajv({ strict: false, ownProperties: true, logger: false });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  return !("$async" in validate && validate.$async) && validate(args) === true;
}

export async function executeResponsesFunctionCalls(params: {
  calls: ResponsesFunctionCall[];
  executors: Record<string, PluginFunctionExecutor>;
  tools?: ResponsesFunctionTool[];
  signal: AbortSignal;
  executedCalls: Map<string, CachedToolExecution>;
  onToolResult?: () => Promise<void>;
  onBeforeTool?: ToolCallbacks["onBeforeTool"];
  onAfterTool?: ToolCallbacks["onAfterTool"];
}) {
  const batchSignatures = new Map<string, string>();
  const calls = params.calls.filter((call) => {
    const signature = `${call.name}\n${call.arguments}`;
    const previous = batchSignatures.get(call.call_id);
    if (previous === undefined) {
      batchSignatures.set(call.call_id, signature);
      return true;
    }
    if (previous !== signature) {
      throw new Error(`Conflicting reuse of call_id ${call.call_id}`);
    }
    return false;
  });
  const executeOne = async (call: ResponsesFunctionCall) => {
    const signature = `${call.name}\n${call.arguments}`;
    const cached = params.executedCalls.get(call.call_id);
    if (cached) {
      if (cached.signature !== signature) {
        throw new Error(`Conflicting reuse of call_id ${call.call_id}`);
      }
      if (cached.outcome === "unknown") {
        throw new ToolExecutionOutcomeUnknownError();
      }
      return cached.output;
    }
    if (params.signal.aborted) throw getAbortReason(params.signal);
    const uiTool = toUiTool(call);
    callSafely(params.onBeforeTool, uiTool);

    let args: Record<string, unknown>;
    const tool = params.tools?.find((item) => item.name === call.name);
    try {
      const parsed = JSON.parse(call.arguments);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Function arguments must be a JSON object.");
      }
      args = parsed as Record<string, unknown>;
      if (tool && !(await validateToolArguments(tool.parameters, args))) {
        throw new Error("Invalid tool arguments.");
      }
    } catch {
      const message =
        "Function arguments must be a valid JSON object matching the tool schema.";
      const output = {
        type: "function_call_output" as const,
        call_id: call.call_id,
        output: toolErrorOutput("invalid_arguments", message),
      };
      callSafely(params.onAfterTool, {
        ...uiTool,
        isError: true,
        errorMsg: message,
      });
      params.executedCalls.set(call.call_id, {
        signature,
        output,
        outcome: "completed",
      });
      return output;
    }

    const executor = params.executors[call.name];
    if (
      !Object.hasOwn(params.executors, call.name) ||
      (params.tools && !tool) ||
      typeof executor !== "function"
    ) {
      const message = `Unknown function: ${call.name}`;
      const output = {
        type: "function_call_output" as const,
        call_id: call.call_id,
        output: toolErrorOutput("unknown_function", message),
      };
      callSafely(params.onAfterTool, {
        ...uiTool,
        isError: true,
        errorMsg: message,
      });
      params.executedCalls.set(call.call_id, {
        signature,
        output,
        outcome: "completed",
      });
      return output;
    }

    try {
      const result = await executeWithAbort(
        () => executor({ ...args }, { signal: params.signal }),
        params.signal,
      );
      if (params.signal.aborted) throw getAbortReason(params.signal);
      const responseLike = result as {
        status?: number;
        statusText?: string;
        data?: unknown;
      };
      if (
        typeof responseLike?.status === "number" &&
        (responseLike.status <= 0 || responseLike.status >= 500)
      ) {
        throw new ToolExecutionOutcomeUnknownError();
      }
      if (
        typeof responseLike?.status === "number" &&
        responseLike.status >= 300
      ) {
        const message = `Tool request failed (HTTP ${responseLike.status}).`;
        const output = {
          type: "function_call_output" as const,
          call_id: call.call_id,
          output: toolErrorOutput("tool_error", message),
        };
        callSafely(params.onAfterTool, {
          ...uiTool,
          isError: true,
          errorMsg: message,
        });
        params.executedCalls.set(call.call_id, {
          signature,
          output,
          outcome: "completed",
        });
        return output;
      }
      const content = stringifyToolResult(
        typeof responseLike?.status === "number"
          ? responseLike.data ?? responseLike.statusText
          : result,
      );
      const output = {
        type: "function_call_output" as const,
        call_id: call.call_id,
        output: content,
      };
      callSafely(params.onAfterTool, {
        ...uiTool,
        content,
        isError: false,
      });
      params.executedCalls.set(call.call_id, {
        signature,
        output,
        outcome: "completed",
      });
      return output;
    } catch (error) {
      if (params.signal.aborted) {
        throw getAbortReason(params.signal);
      }
      const output = {
        type: "function_call_output" as const,
        call_id: call.call_id,
        output: toolErrorOutput(
          "tool_outcome_unknown",
          TOOL_OUTCOME_UNKNOWN_MESSAGE,
        ),
      };
      callSafely(params.onAfterTool, {
        ...uiTool,
        isError: true,
        errorMsg: TOOL_OUTCOME_UNKNOWN_MESSAGE,
      });
      params.executedCalls.set(call.call_id, {
        signature,
        output,
        outcome: "unknown",
      });
      throw new ToolExecutionOutcomeUnknownError();
    }
  };

  const settled = await Promise.all(
    calls.map(async (call) => {
      try {
        const output = await executeOne(call);
        // A sibling can still be running when the user reloads the page.
        await params.onToolResult?.();
        return { output } as const;
      } catch (error) {
        return { error } as const;
      }
    }),
  );
  const outputs: ResponsesFunctionCallOutput[] = [];
  let hasError = false;
  let firstError: unknown;
  let outcomeUnknownError: ToolExecutionOutcomeUnknownError | undefined;
  for (const result of settled) {
    if ("error" in result) {
      if (!hasError) firstError = result.error;
      if (result.error instanceof ToolExecutionOutcomeUnknownError) {
        outcomeUnknownError = result.error;
      }
      hasError = true;
    } else {
      outputs.push(result.output);
    }
  }
  if (hasError) throw outcomeUnknownError ?? firstError;
  return outputs;
}

function normalizeInputToArray(input: ResponsesRequestPayload["input"]) {
  if (Array.isArray(input)) return [...input];
  if (!input) return [];
  return [
    {
      role: "user" as const,
      content: [{ type: "input_text" as const, text: input }],
    },
  ];
}

export async function runOpenAIResponsesToolLoop(params: {
  initialPayload: ResponsesRequestPayload;
  continuation?: OpenAIResponsesContinuation;
  contextBudget?: number;
  priorInputTokens?: number;
  reasoningTokenCounts?: OpenAIReasoningTokenCounts;
  executors: Record<string, PluginFunctionExecutor>;
  controller: AbortController;
  sendRound: (
    payload: ResponsesRequestPayload,
    signal: AbortSignal,
  ) => Promise<ResponsesRoundResult>;
  callbacks: ToolCallbacks;
  maxToolRounds?: number;
  maxToolCalls?: number;
  timeoutMs?: number;
}) {
  const maxToolRounds = params.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const maxToolCalls = params.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
  const executedCalls = new Map<string, CachedToolExecution>();
  const uniqueCallIds = new Set<string>();
  const callSignatures = new Map<string, string>();
  const trace: Record<string, unknown>[] = [];
  const statelessHistory = normalizeInputToArray(params.initialPayload.input);
  for (const item of statelessHistory) {
    if (
      item &&
      typeof item === "object" &&
      "type" in item &&
      item.type === "function_call_output" &&
      typeof item.call_id === "string"
    ) {
      callSignatures.set(item.call_id, "historical");
    }
  }
  let payload: ResponsesRequestPayload = {
    ...params.initialPayload,
    input: Array.isArray(params.initialPayload.input)
      ? [...params.initialPayload.input]
      : params.initialPayload.input,
  };
  let toolRounds = 0;
  let response: Response | undefined;
  let visibleText = "";
  let priorInputTokens = params.priorInputTokens;
  let replayMeasurements = { ...params.reasoningTokenCounts };
  const turnMeasurements: OpenAIReasoningTokenCounts = {};
  let activeCalls: ResponsesFunctionCall[] = [];
  let settled = false;
  const timeoutId =
    typeof params.timeoutMs === "number" && params.timeoutMs > 0
      ? setTimeout(() => {
          if (params.controller.signal.aborted) return;
          const error = new Error("OpenAI Responses tool loop timed out");
          error.name = "TimeoutError";
          params.controller.abort(error);
        }, params.timeoutMs)
      : undefined;

  const finish = (message: string, metadata?: OpenAIResponsesTraceMetadata) => {
    if (settled) return;
    settled = true;
    callSafely(
      params.callbacks.onFinish,
      message,
      response as Response,
      metadata,
    );
  };
  const fail = (error: Error, metadata?: OpenAIResponsesTraceMetadata) => {
    if (settled) return;
    settled = true;
    callSafely(params.callbacks.onError, error, metadata);
  };
  const safeTraceMetadata = (): OpenAIResponsesTraceMetadata | undefined =>
    trace.length > 0
      ? {
          openaiResponseId: undefined,
          openaiResponseStored: false,
          openaiResponsesOutput: [...trace],
          openaiResponsesRecoveryPending: true,
        }
      : undefined;
  // Keep a complete, stateless replay even while a parallel batch is in
  // flight. Placeholders belong only to storage, never to the live request.
  const checkpoint = async () => {
    if (!params.callbacks.onToolCheckpoint) return;
    const results = activeCalls.map(
      (call) =>
        executedCalls.get(call.call_id)?.output ?? {
          type: "function_call_output",
          call_id: call.call_id,
          output: toolErrorOutput(
            "tool_outcome_unknown",
            TOOL_OUTCOME_UNKNOWN_MESSAGE,
          ),
        },
    );
    await params.callbacks.onToolCheckpoint({
      ...safeTraceMetadata(),
      openaiResponsesOutput: [...trace, ...results],
    });
    if (params.controller.signal.aborted)
      throw getAbortReason(params.controller.signal);
  };
  const closeActiveCalls = (message: string, outcomeUnknown = false) => {
    if (activeCalls.length === 0) return;
    const outputCallIds = new Set(
      trace.flatMap((item) =>
        item.type === "function_call_output" && typeof item.call_id === "string"
          ? [item.call_id]
          : [],
      ),
    );
    const closedCallIds = new Set<string>();
    for (const call of activeCalls) {
      if (closedCallIds.has(call.call_id) || outputCallIds.has(call.call_id)) {
        continue;
      }
      closedCallIds.add(call.call_id);
      const cached = executedCalls.get(call.call_id);
      const output =
        cached?.output ??
        ({
          type: "function_call_output" as const,
          call_id: call.call_id,
          output: toolErrorOutput(
            outcomeUnknown ? "tool_outcome_unknown" : "tool_interrupted",
            message,
          ),
        } satisfies ResponsesFunctionCallOutput);
      trace.push(output);
      if (!cached) {
        callSafely(params.callbacks.onAfterTool, {
          ...toUiTool(call),
          isError: true,
          errorMsg: message,
        });
      }
    }
    activeCalls = [];
  };

  try {
    while (true) {
      if (params.controller.signal.aborted) {
        throw getAbortReason(params.controller.signal);
      }
      const estimatedInput = assertOpenAIContextBudget(
        payload,
        params.contextBudget,
        priorInputTokens,
        replayMeasurements,
      );
      const round = await params.sendRound(payload, params.controller.signal);
      Object.assign(turnMeasurements, round.reasoningTokenCounts);
      const contextTokens =
        round.contextTokens ??
        (estimatedInput
          ? estimatedInput +
            estimateOpenAIContextTokens(
              round.output.length ? round.output : round.text,
              round.reasoningTokenCounts,
            )
          : undefined);
      if (params.controller.signal.aborted) {
        throw getAbortReason(params.controller.signal);
      }
      if (!round.id?.trim() || (!round.calls.length && !round.text.trim())) {
        throw new Error(Locale.Error.OpenAIResponseIncomplete);
      }
      for (const call of round.calls) {
        if (!isResponsesFunctionCall(call))
          throw new Error(Locale.Error.OpenAIInvalidToolCall);
        const signature = `${call.name}\n${call.arguments}`;
        const previous = callSignatures.get(call.call_id);
        if (previous !== undefined) {
          if (previous !== signature) {
            throw new Error(`Conflicting reuse of call_id ${call.call_id}`);
          }
          throw new Error(`Repeated reuse of call_id ${call.call_id}`);
        }
        callSignatures.set(call.call_id, signature);
      }
      response = round.response ?? response;
      visibleText = round.text || visibleText;
      trace.push(...round.output);

      if (round.calls.length === 0) {
        activeCalls = [];
        const answer = round.text;
        const metadata: OpenAIResponsesTraceMetadata = {
          openaiResponseId: round.id,
          openaiResponseStored: params.initialPayload.store === true,
          openaiResponsesOutput: trace,
          ...(toolRounds ? { openaiResponsesRecoveryPending: false } : {}),
        };
        if (params.continuation) {
          metadata.openaiContinuation = finishOpenAIContinuation(
            params.continuation,
            answer,
            metadata,
            contextTokens,
            turnMeasurements,
          );
        }
        finish(answer, metadata);
        if (timeoutId !== undefined) clearTimeout(timeoutId);
        return;
      }

      activeCalls = round.calls;
      toolRounds += 1;
      if (toolRounds > maxToolRounds) {
        throw new Error(
          `OpenAI Responses exceeded ${maxToolRounds} tool rounds`,
        );
      }

      const nextUniqueCallIds = new Set(
        round.calls
          .map((call) => call.call_id)
          .filter((callId) => !uniqueCallIds.has(callId)),
      );
      if (uniqueCallIds.size + nextUniqueCallIds.size > maxToolCalls) {
        throw new Error(`OpenAI Responses exceeded ${maxToolCalls} tool calls`);
      }
      nextUniqueCallIds.forEach((callId) => uniqueCallIds.add(callId));

      // A failed checkpoint must stop dispatch before a possible external write.
      if (params.callbacks.onToolCheckpoint) await checkpoint();
      const outputs = await executeResponsesFunctionCalls({
        calls: round.calls,
        tools: params.initialPayload.tools?.filter(
          (tool): tool is ResponsesFunctionTool => tool.type === "function",
        ),
        executors: params.executors,
        signal: params.controller.signal,
        executedCalls,
        onToolResult: params.callbacks.onToolCheckpoint
          ? checkpoint
          : undefined,
        onBeforeTool: params.callbacks.onBeforeTool,
        onAfterTool: params.callbacks.onAfterTool,
      });
      trace.push(...outputs);
      activeCalls = [];

      if (params.initialPayload.store === true) {
        priorInputTokens = contextTokens;
        replayMeasurements = {};
        payload = {
          ...params.initialPayload,
          previous_response_id: round.id,
          input: outputs,
        };
      } else {
        statelessHistory.push(...round.output, ...outputs);
        Object.assign(replayMeasurements, round.reasoningTokenCounts);
        payload = {
          ...params.initialPayload,
          input: [...statelessHistory],
        };
        delete payload.previous_response_id;
      }
    }
  } catch (error) {
    const normalizedError =
      error instanceof Error ? error : new Error(String(error));
    const wasAborted = params.controller.signal.aborted;
    const outcomeUnknown =
      normalizedError instanceof ToolExecutionOutcomeUnknownError;
    closeActiveCalls(
      wasAborted || outcomeUnknown
        ? TOOL_OUTCOME_UNKNOWN_MESSAGE
        : "Tool call was not completed.",
      wasAborted || outcomeUnknown,
    );
    const metadata = safeTraceMetadata();
    const abortReason = wasAborted
      ? getAbortReason(params.controller.signal)
      : normalizedError;
    if (wasAborted && abortReason.name !== "TimeoutError") {
      finish(visibleText, metadata);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      return;
    }
    fail(presentOpenAIRequestError(abortReason), metadata);
  }
  if (timeoutId !== undefined) clearTimeout(timeoutId);
}

export async function sendOpenAIResponsesSseRound(params: {
  url: string;
  headers: Record<string, string>;
  payload: ResponsesRequestPayload;
  controller: AbortController;
  timeoutMs: number;
  onUpdate?: ToolCallbacks["onUpdate"];
}) {
  if (params.controller.signal.aborted)
    throw getAbortReason(params.controller.signal);
  const body = await serializeOpenAIResponsesBody(
    params.payload,
    params.controller,
    params.url,
  );
  const collector = createResponsesRoundCollector();
  let response: Response | undefined;
  let visibleText = "";
  let hasOutputText = false;
  let commentaryText = "";
  let isThinking = false;
  const timeoutId = setTimeout(() => {
    if (params.controller.signal.aborted) return;
    const error = new Error("OpenAI Responses request timed out");
    error.name = "TimeoutError";
    params.controller.abort(error);
  }, params.timeoutMs);

  try {
    await fetchEventSource(params.url, {
      fetch: tauriFetch as any,
      method: "POST",
      headers: params.headers,
      body,
      signal: params.controller.signal,
      openWhenHidden: true,
      async onopen(res) {
        response = res;
        const contentType = res.headers.get("content-type") ?? "";
        if (!res.ok || !contentType.startsWith(EventStreamContentType)) {
          throw await getOpenAIResponsesStreamError(res);
        }
      },
      onmessage(message) {
        if (!message.data || message.data === "[DONE]") return;
        let event: unknown;
        try {
          event = JSON.parse(message.data);
        } catch {
          throw new Error(Locale.Error.OpenAIResponseIncomplete);
        }
        const display = collector.consume(event);
        if (!display) return;
        if (display.kind === "commentary") {
          commentaryText += display.delta;
          if (!hasOutputText) params.onUpdate?.(commentaryText, display.delta);
          return;
        }
        if (display.kind === "reasoning") {
          if (!isThinking) {
            isThinking = true;
            visibleText += "<think>\n";
          }
          visibleText += display.delta;
          params.onUpdate?.(visibleText, display.delta);
          return;
        }

        if (!hasOutputText) {
          hasOutputText = true;
          isThinking = false;
          visibleText = display.delta;
        } else {
          visibleText += display.delta;
        }
        params.onUpdate?.(visibleText, display.delta);
      },
      onclose() {},
      onerror(error) {
        throw error;
      },
    });

    if (params.controller.signal.aborted)
      throw getAbortReason(params.controller.signal);
    const round = collector.complete();
    if (round.text && round.text !== visibleText) {
      visibleText = round.text;
      params.onUpdate?.(visibleText, round.text);
    }
    return { ...round, response };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function getOpenAIResponsesStreamError(response: Response) {
  if (response.status === 413)
    return new Error(Locale.Error.OpenAIRequestTooLarge);
  if (response.status === 504) {
    return Object.assign(new Error(Locale.Error.OpenAIResponseTimeout), {
      name: "TimeoutError",
    });
  }
  const statusMessage = getAccessRestrictedPublicErrorMessage({
    response,
    message: Locale.Error.AccessRestricted,
  });
  if (statusMessage) return new Error(statusMessage);

  let payload: unknown;
  try {
    payload = await response.clone().json();
  } catch {}
  const accessRestrictedMessage = getAccessRestrictedPublicErrorMessage({
    response,
    payload,
    message: Locale.Error.AccessRestricted,
  });
  return new Error(
    accessRestrictedMessage ??
      getPublicUpstreamErrorMessage({
        fallback: `OpenAI Responses stream failed (${response.status})`,
        payload,
        headers: response.headers,
      }),
  );
}
