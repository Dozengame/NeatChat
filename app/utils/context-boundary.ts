import { ChatControllerPool } from "../client/controller";
import { isOpenAIImageGenerationModel } from "./openai-image";
import { hasToolTrace } from "./rolling-history";
import type { ChatMessage, ChatSession } from "../store/chat";

export function invalidateHistorySummary(session: ChatSession) {
  session.lastSummarizeIndex = 0;
  session.memoryPrompt = "";
  session.memorySourceHash = undefined;
}

// Restoring is an explicit operation even though JSON omits the empty index.
// A message timestamp cannot distinguish it from a later ordinary reply.
export function setContextBoundary(session: ChatSession, clear: boolean) {
  for (const m of session.messages) {
    if (m.streaming && isOpenAIImageGenerationModel(m.model))
      ChatControllerPool.stop(session.id, m.id);
  }
  session.contextBoundaryVersion = Math.max(
    Date.now(),
    (session.contextBoundaryVersion ?? 0) + 1,
  );
  session.clearContextIndex = clear ? session.messages.length : undefined;
  session.imageCreation = undefined;
  if (!clear) session.deletedClearedMessageIds = undefined;
  invalidateHistorySummary(session);
}

function clearImageSelection(session: ChatSession, id: string) {
  if (session.imageCreation?.activeVersionId === id) {
    // Keep an explicit empty choice so an older image is not selected instead.
    session.imageCreation = { taskId: session.imageCreation.taskId };
  }
}

export function applyHistoryEdit(
  session: ChatSession,
  messages: ChatMessage[],
) {
  const boundary = session.clearContextIndex ?? 0;
  const retained = new Map(messages.map((m) => [m.id, m]));
  const removed: ChatMessage[] = [];
  for (let i = boundary; i < session.messages.length; i++) {
    const original = session.messages[i];
    // Older backups can carry the only evidence of a tool call in the reply.
    // Preserve that evidence on the request before editing or reordering it.
    if (hasToolTrace(original)) {
      const request = retained.get(
        original.replyTo ?? session.messages[i - 1]?.id,
      );
      if (request?.role === "user") request.toolRetryBlocked = true;
    }
    const edited = retained.get(original.id);
    if (!edited) removed.push(original);
    if (
      !edited ||
      (original.role === "assistant" && edited.role !== "assistant")
    )
      clearImageSelection(session, original.id);
  }
  session.messages = session.messages.slice(0, boundary).concat(messages);
  invalidateHistorySummary(session);
  return removed;
}

// A backup may still contain a removed message. Keep only its ID (no text)
// while the clear is in force, even when it was the last message in the prefix.
export function removeChatMessage(session: ChatSession, id: string) {
  const index = session.messages.findIndex((message) => message.id === id);
  if (index < 0) return;
  const removed = session.messages[index];
  if (hasToolTrace(removed)) {
    const request = removed.replyTo
      ? session.messages.find((m) => m.id === removed.replyTo)
      : session.messages[index - 1];
    if (request?.role === "user") request.toolRetryBlocked = true;
  }
  if (session.clearContextIndex && index < session.clearContextIndex) {
    session.deletedClearedMessageIds = [
      ...(session.deletedClearedMessageIds ?? []),
      id,
    ];
    session.clearContextIndex--;
  }
  if (index < session.lastSummarizeIndex) invalidateHistorySummary(session);
  clearImageSelection(session, id);
  session.messages = session.messages.filter((message) => message.id !== id);
}

// Capture the winning prefix before sync reorders messages. With no version
// (older backups) or concurrent equal versions, keep the more private union.
export function resolveContextBoundary(
  local: ChatSession,
  remote: ChatSession,
) {
  const left = local.contextBoundaryVersion ?? 0;
  const right = remote.contextBoundaryVersion ?? 0;
  const sources =
    left === right ? [local, remote] : [left > right ? local : remote];
  const clearedIds = new Set(
    sources.flatMap((session) =>
      session.clearContextIndex === undefined
        ? []
        : [
            ...(session.deletedClearedMessageIds ?? []),
            ...session.messages
              .slice(0, session.clearContextIndex)
              .map((message) => message.id),
          ],
    ),
  );
  return {
    version: Math.max(left, right) || undefined,
    clearedIds,
    index: sources.some((session) => session.clearContextIndex !== undefined)
      ? 0
      : undefined,
  };
}
