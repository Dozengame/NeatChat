import SparkMD5 from "spark-md5";
import type { ChatMessage } from "../store/chat-types";
import { canReuseOpenAIResponsesHistory } from "./openai-responses";
import { estimateOpenAIContextTokens } from "./context-budget";

type Turn = {
  end: number;
  messages: ChatMessage[];
  tokens: number;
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

export function estimateHistoryMessage(
  message: ChatMessage,
  model?: string,
  imageDetail?: string,
) {
  const parts =
    typeof message.content === "string"
      ? [{ type: "text" as const, text: message.content }]
      : message.content;
  const content = parts.map((part) =>
    part.type === "image_url"
      ? {
          type: "input_image",
          image_url: part.image_url?.url,
          detail: imageDetail,
        }
      : {
          type: message.role === "assistant" ? "output_text" : "input_text",
          text: part.text,
        },
  );
  const visible = estimateOpenAIContextTokens({ role: message.role, content });
  const trace = message.openaiResponsesOutput;
  if (!trace?.length) return visible;
  if (model && !canReuseOpenAIResponsesHistory(message.model, model)) {
    // A model switch only sends a visible result for completed tools.
    const results = trace.filter(
      (item) =>
        item &&
        typeof item === "object" &&
        "type" in item &&
        item.type === "function_call_output",
    );
    return (
      visible + (results.length ? estimateOpenAIContextTokens(results) : 0)
    );
  }
  return Math.max(
    visible,
    estimateOpenAIContextTokens(
      trace,
      message.openaiContinuation?.reasoningTokenCounts,
    ),
  );
}

// Keep original positions even when failed exchanges are omitted from the request.
// A summary cursor always points just past a contiguous prefix in session.messages.
export function getHistoryTurns(
  messages: ChatMessage[],
  start: number,
  model?: string,
  imageDetail?: string,
): Turn[] {
  const turns: Turn[] = [];
  for (let i = start; i < messages.length; i++) {
    const message = messages[i];
    let turn = turns.at(-1);
    if (!turn || message.role === "user") {
      turn = {
        end: i,
        messages: [],
        tokens: 0,
        pinned: false,
        complete: false,
      };
      turns.push(turn);
    }
    turn.end = i + 1;
    turn.messages.push(message);
    turn.pinned ||=
      !!message.openaiResponsesRecoveryPending &&
      (!model || canReuseOpenAIResponsesHistory(message.model, model));
    turn.complete = message.role === "assistant" && !message.streaming;
  }
  for (const turn of turns) {
    // Recovery needs both sides of a failed tool turn, including its user input.
    if (!turn.pinned) turn.messages = turn.messages.filter(includeInHistory);
    turn.tokens = turn.messages.reduce(
      (n, m) => n + estimateHistoryMessage(m, model, imageDetail),
      0,
    );
  }
  return turns;
}

export function planRollingHistory(
  turns: Turn[],
  fixedTokens: number,
  budget: number,
) {
  const total = fixedTokens + turns.reduce((n, turn) => n + turn.tokens, 0);
  let remaining = total;
  let end: number | undefined;
  if (total >= budget * 0.75) {
    // Keep the latest completed exchange verbatim whenever a new request can fit.
    const limit = total > budget ? turns.length : turns.length - 1;
    for (let i = 0; i < limit && remaining > budget / 2; i++) {
      const turn = turns[i];
      if (turn.pinned || !turn.complete) break;
      remaining -= turn.tokens;
      end = turn.end;
    }
  }
  return { total, end };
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
      ]),
    );
  }
  return hash.end();
}
