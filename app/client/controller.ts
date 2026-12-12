import type { ChatMessage } from "../store/chat-types";
import { isOpenAIImageGenerationModel } from "../utils/openai-image";

// To store message streaming controller
export const ChatControllerPool = {
  controllers: {} as Record<string, AbortController>,

  addController(
    sessionId: string,
    messageId: string,
    controller: AbortController,
  ) {
    const key = this.key(sessionId, messageId);
    this.controllers[key] = controller;
    return key;
  },

  stop(sessionId: string, messageId: string) {
    const key = this.key(sessionId, messageId);
    const controller = this.controllers[key];
    controller?.abort();
  },

  stopAll() {
    Object.values(this.controllers).forEach((v) => v.abort());
  },

  isActive(sessionId: string, messageId: string) {
    const controller = this.controllers[this.key(sessionId, messageId)];
    return controller?.signal.aborted === false;
  },

  hasPending() {
    return Object.values(this.controllers).some(
      (controller) => !controller.signal.aborted,
    );
  },

  remove(sessionId: string, messageId: string) {
    const key = this.key(sessionId, messageId);
    delete this.controllers[key];
  },

  key(sessionId: string, messageIndex: string) {
    return `${sessionId},${messageIndex}`;
  },
};

// A local controller owns its message until the terminal callback removes it.
// In particular, an aborted request may still be settling its tool metadata.
export function recoverInterruptedStreams(session: {
  id: string;
  messages: ChatMessage[];
}) {
  let changed = false;
  for (let index = 0; index < session.messages.length; index++) {
    const message = session.messages[index];
    if (!message.streaming) continue;
    const key = ChatControllerPool.key(session.id, message.id);
    if (ChatControllerPool.controllers[key]) continue;

    message.streaming = false;
    message.isError = true;
    if (message.role === "assistant") {
      if (isOpenAIImageGenerationModel(message.model))
        message.imagePlaceholder = true;
      const user = session.messages[index - 1];
      if (user?.role === "user") user.isError = true;
    }
    changed = true;
  }
  return changed;
}
