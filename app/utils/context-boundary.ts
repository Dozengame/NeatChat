import { ChatControllerPool } from "../client/controller";
import { isOpenAIImageGenerationModel } from "./openai-image";
import type { ChatSession } from "../store/chat";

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

// A backup may still contain a removed message. Keep only its ID (no text)
// while the clear is in force, even when it was the last message in the prefix.
export function removeChatMessage(session: ChatSession, id: string) {
  const index = session.messages.findIndex((message) => message.id === id);
  if (index < 0) return;
  if (session.clearContextIndex && index < session.clearContextIndex) {
    session.deletedClearedMessageIds = [
      ...(session.deletedClearedMessageIds ?? []),
      id,
    ];
    session.clearContextIndex--;
  }
  if (index < session.lastSummarizeIndex) invalidateHistorySummary(session);
  if (session.imageCreation?.activeVersionId === id) {
    session.imageCreation = { taskId: session.imageCreation.taskId };
  }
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
