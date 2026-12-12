import { getVisibleChatMessages } from "./chat-render";
import type { ChatMessage, ChatSession } from "../store/chat";
import { getMessageImages, hasMessageContent } from "../utils";
import Locale from "../locales";
import { ConversationCopy as copy } from "../locales/conversations";

function messageText(message: ChatMessage) {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
}

export function conversationText(message: ChatMessage) {
  const count = getMessageImages(message).length;
  return [messageText(message), count ? `[${copy.image(count)}]` : ""]
    .filter(Boolean)
    .join("\n");
}

function searchableText(message: ChatMessage) {
  const version = message.imageVersion;
  return [
    conversationText(message),
    version?.originalPrompt,
    version?.brief?.subject,
  ]
    .filter(Boolean)
    .join("\n");
}

export type ConversationResult = {
  id: string;
  messageId?: string;
  name: string;
  content: string;
  archived?: boolean;
};

function snippet(content: string, index = 0) {
  const start = Math.max(0, index - 32);
  const end = Math.min(start + 116, content.length);
  return (
    (start ? "…" : "") +
    content.slice(start, end).replace(/\s+/g, " ").trim() +
    (end < content.length ? "…" : "")
  );
}

export function findConversations(sessions: ChatSession[], input: string) {
  const query = input.trim().toLowerCase();
  const sorted = sessions
    .filter((session) => query || !session.archived)
    .sort((a, b) => b.lastUpdate - a.lastUpdate);
  const titles: ConversationResult[] = [];
  const matches: ConversationResult[] = [];
  for (const session of query ? sorted : sorted.slice(0, 8)) {
    const item = {
      id: session.id,
      name: session.topic,
      archived: session.archived,
    };
    const titleHit = session.topic.toLowerCase().includes(query);
    let preview = "";
    let hit: ConversationResult | undefined;
    const messages = getVisibleChatMessages(session.messages);
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      const content = searchableText(message);
      if (!content.trim()) continue;
      if (!preview) preview = snippet(content);
      if (!query) break;
      const index = content.toLowerCase().indexOf(query);
      if (index < 0) continue;
      hit = {
        ...item,
        messageId: message.id,
        content: snippet(content, index),
      };
      break;
    }
    if (titleHit)
      titles.push(
        hit ?? { ...item, content: preview || Locale.SearchChat.Page.NoData },
      );
    else if (hit) matches.push(hit);
  }
  return titles.concat(matches);
}

export function exportChoices(session: ChatSession) {
  const start = Math.max(0, session.clearContextIndex ?? 0);
  const eligible = (messages: ChatMessage[]) =>
    getVisibleChatMessages(messages).filter(
      (m) => !m.streaming && hasMessageContent(m),
    );
  return {
    messages: eligible(session.messages.slice(start)).filter((m) => !!m.id),
    presets: eligible(session.mask.context),
  };
}

export function selectExportMessages(
  choices: ReturnType<typeof exportChoices>,
  selection: Set<string>,
  includeContext: boolean,
) {
  const selected = choices.messages.filter((m) => selection.has(m.id));
  return includeContext && selected.length
    ? choices.presets.concat(selected)
    : selected;
}

export function exportMarkdown(topic: string, messages: ChatMessage[]) {
  const labels = {
    system: copy.system,
    user: Locale.Export.MessageFromYou,
    assistant: copy.assistant,
  };
  return [
    `# ${topic}`,
    ...messages.map((m) => `## ${labels[m.role]}\n${conversationText(m)}`),
  ].join("\n\n");
}

export function exportJson(messages: ChatMessage[]) {
  return JSON.stringify(
    {
      messages: messages.map(({ role, content }) => ({ role, content })),
    },
    null,
    2,
  );
}

// Send only reviewed text. No original image URLs, model traces or implicit presets.
export function shareText(messages: ChatMessage[]) {
  if (!messages.some((m) => messageText(m).trim())) return [];
  return messages.map(
    (m): ChatMessage => ({
      id: m.id,
      role: m.role,
      date: m.date,
      content: conversationText(m),
    }),
  );
}
