import SparkMD5 from "spark-md5";
import { tryExtractMcpJson } from "../mcp/utils";
import { getMessageTextContentWithoutThinking } from "../utils";
import type { ChatMessage } from "../store/chat-types";
import {
  estimateOpenAIContextTokens,
  getSummaryTriggerTokens,
} from "./context-budget";

type Turn = {
  end: number;
  messages: ChatMessage[];
  pinned: boolean;
  complete: boolean;
};

export function hasClosedResponsesFunctionTrace(message: ChatMessage) {
  const output = message.openaiResponsesOutput;
  if (!Array.isArray(output)) return false;
  const callIds = new Set(
    output.flatMap((item: any) =>
      item?.type === "function_call" && typeof item.call_id === "string"
        ? [item.call_id]
        : [],
    ),
  );
  if (callIds.size === 0) return false;
  const outputIds = new Set(
    output.flatMap((item: any) =>
      item?.type === "function_call_output" && typeof item.call_id === "string"
        ? [item.call_id]
        : [],
    ),
  );
  return Array.from(callIds).every((callId) => outputIds.has(callId));
}

export function hasToolTrace(reply: ChatMessage) {
  return (
    reply.role === "assistant" &&
    (!!reply.tools?.length ||
      !!reply.openaiResponsesRecoveryPending ||
      hasClosedResponsesFunctionTrace(reply) ||
      tryExtractMcpJson(getMessageTextContentWithoutThinking(reply))?.mcp
        ?.method === "tools/call")
  );
}

export function getReplyForRetry(messages: ChatMessage[], index: number) {
  const request = messages[index];
  if (!request) return;
  const next = messages[index + 1];
  // A role edit must not detach an explicitly linked reply from its request.
  return (
    messages.find((message) => message.replyTo === request.id) ??
    (next?.role === "assistant" && !next.replyTo ? next : undefined)
  );
}

export function isToolRetryBlocked(
  messages: ChatMessage[],
  requestIndex: number,
) {
  const request = messages[requestIndex];
  if (!request || request.role !== "user") return false;
  if (request.toolRetryBlocked) return true;
  return messages.some(
    (reply, index) =>
      (reply.replyTo
        ? reply.replyTo === request.id
        : index === requestIndex + 1) && hasToolTrace(reply),
  );
}

export function includeInHistory(
  message: ChatMessage,
  index: number,
  messages: ChatMessage[],
) {
  if (!message.isError) return true;
  const assistant = message.role === "user" ? messages[index + 1] : message;
  return (
    assistant?.role === "assistant" &&
    hasClosedResponsesFunctionTrace(assistant)
  );
}

// Only for the fresh, text-only summary task. Chat uses its actual Responses payload.
export function estimateHistoryMessage({ role, content }: ChatMessage) {
  return estimateOpenAIContextTokens({
    role,
    content: [
      {
        type: role === "assistant" ? "output_text" : "input_text",
        text: content,
      },
    ],
  });
}

// Keep original positions even when failed exchanges are omitted from the request.
// A summary cursor always points just past a contiguous prefix in session.messages.
export function getHistoryTurns(
  messages: ChatMessage[],
  start: number,
  continuingMcp = false,
): Turn[] {
  const turns: Turn[] = [];
  for (let i = start; i < messages.length; i++) {
    const message = messages[i];
    let turn = turns.at(-1);
    // MCP returns a user-role wire message, but the originating question,
    // calls and results must always travel as one exchange.
    if (!turn || (message.role === "user" && !message.isMcpResponse)) {
      turn = {
        end: i,
        messages: [],
        pinned: false,
        complete: true,
      };
      turns.push(turn);
    }
    turn.end = i + 1;
    turn.messages.push(message);
    // A deleted reply leaves a settled fragment. Only a live request or a
    // pending tool outcome must prevent the cursor from crossing this turn.
    turn.pinned ||= !!message.openaiResponsesRecoveryPending;
    if (message.streaming) turn.complete = false;
  }
  // The first tool result is still pending and is not in messages yet.
  const latest = turns.at(-1);
  if (continuingMcp && latest) latest.pinned = true;
  for (const turn of turns) {
    // Recovery needs both sides of a failed tool turn, including its user input.
    if (!turn.pinned) turn.messages = turn.messages.filter(includeInHistory);
  }
  return turns;
}

// Dropping a prefix can invalidate a stored continuation or a native trace.
// Measure each candidate through the same builder as the eventual request.
export function selectBudgetedTurns(
  turns: Turn[],
  budget: number,
  measure: (history: ChatMessage[]) => number,
  summarize: boolean,
) {
  const remaining = (start: number) =>
    turns.flatMap((turn, index) =>
      index >= start || turn.pinned ? turn.messages : [],
    );
  const messages = remaining(0);
  const total = measure(messages);
  const threshold = summarize ? getSummaryTriggerTokens(budget) : budget + 1;
  let high = total > budget ? turns.length : turns.length - 1;
  if (summarize) {
    const barrier = turns.findIndex((t) => t.pinned || !t.complete);
    if (barrier >= 0) high = Math.min(barrier, high);
  }
  if (total < threshold || high <= 0)
    return { total, messages, end: undefined };
  const target = summarize ? budget / 2 : budget;
  let low = 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (measure(remaining(mid)) <= target) high = mid;
    else low = mid + 1;
  }
  return {
    total,
    messages: summarize ? messages : remaining(low),
    end: summarize ? turns[low - 1].end : undefined,
  };
}

// The signature covers the exact visible source and native tool results.  It is
// persisted with the summary so edits/deletes/imports are detected after reload.
export function summarySourceHash(
  messages: ChatMessage[],
  start: number,
  end: number,
) {
  const hash = new SparkMD5();
  for (let i = start; i < end; i++) {
    const msg = messages[i];
    if (!msg) break;
    hash.append(
      JSON.stringify([
        msg.role,
        msg.content,
        !!msg.isError,
        !!msg.streaming,
        !!msg.openaiResponsesRecoveryPending,
        msg.openaiResponsesOutput,
        ...(msg.isMcpResponse ? [true] : []),
      ]),
    );
  }
  return hash.end();
}
