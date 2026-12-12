import {
  exportChoices,
  exportJson,
  exportMarkdown,
  findConversations,
  selectExportMessages,
  shareText,
} from "../app/components/conversation-content";
import type { ChatMessage, ChatSession } from "../app/store/chat";
import { formatAttachmentForPrompt } from "../app/utils/attachment-wire";
import { ConversationCopy as copy } from "../app/locales/conversations";

function message(id: string, content: ChatMessage["content"]): ChatMessage {
  return { id, date: new Date(0).toISOString(), role: "user", content };
}

function conversation(
  messages: ChatMessage[],
  options: Partial<ChatSession> = {},
) {
  return {
    id: "a",
    topic: "Project",
    lastUpdate: 1,
    messages,
    mask: { context: [message("preset", "private preset")] },
    ...options,
  } as ChatSession;
}

const image = {
  ...message("image", [
    { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
  ]),
  role: "assistant" as const,
  imageVersion: {
    taskId: "project",
    model: "gpt-image-2",
    providerName: "OpenAI",
    parameters: {},
    referenceCount: 0,
    originalPrompt: "蓝色宣传海报",
    effectivePrompt: "internal planning",
  },
};

test("all formats share the same boundary even with a single image after a reset", () => {
  const session = conversation([message("old", "old secret"), image], {
    clearContextIndex: 1,
  });
  const choices = exportChoices(session);
  expect(choices.messages).toEqual([image]);
  const selection = new Set(["old", "image", "preset"]);
  const messages = selectExportMessages(choices, selection, false);
  expect(messages).toEqual([image]);
  const markdown = exportMarkdown(session.topic, messages);
  expect(markdown).toContain(copy.image(1));
  expect(markdown).not.toMatch(
    /secret|data:image|private preset|internal planning|蓝色/,
  );
  expect(JSON.parse(exportJson(messages))).toEqual({
    messages: [{ role: "assistant", content: image.content }],
  });
  expect(shareText(messages)).toEqual([]);
  expect(selectExportMessages(choices, selection, true)).toEqual([
    ...session.mask.context,
    image,
  ]);
  expect(selectExportMessages(choices, new Set(), true)).toEqual([]);
  session.clearContextIndex = 2;
  expect(exportChoices(session).messages).toEqual([]);
});

test("empty or hidden tool rows never drop their preceding user request", () => {
  const session = conversation([
    message("q", "request"),
    message("empty", ""),
    { ...message("tool", "private tool result"), isMcpResponse: true },
    image,
    { ...message("pending", "intermediate"), streaming: true },
  ]);
  const { messages } = exportChoices(session);
  expect(messages.map((m) => m.id)).toEqual(["q", "image"]);
  const shared = shareText(messages);
  expect(shared.map((m) => m.content)).toEqual([
    "request",
    `[${copy.image(1)}]`,
  ]);
  expect(JSON.stringify(shared)).not.toMatch(
    /private|base64|imageVersion|internal planning/,
  );
});

test("search ranks titles first, anchors the latest hit, and omits hidden tool output", () => {
  const sessions = [
    conversation(
      [
        message("first", "blue"),
        message("match", "x".repeat(4000) + "BLUE" + "y".repeat(4000)),
        { ...message("tool", "secret blue"), isMcpResponse: true },
      ],
      { lastUpdate: 2 },
    ),
    conversation([image], { id: "b", topic: "Blue sky", archived: true }),
  ];
  const results = findConversations(sessions, "  blue ");
  expect(results.map((item) => item.id)).toEqual(["b", "a"]);
  expect(results[1].messageId).toBe("match");
  expect(results[1].content.length).toBeLessThanOrEqual(120);
  expect(results[1].content).toContain("BLUE");
  expect(findConversations(sessions, "secret")).toHaveLength(0);
  expect(findConversations(sessions, "海报")[0].messageId).toBe("image");
  expect(findConversations(sessions, "internal planning")).toHaveLength(0);
  expect(findConversations(sessions, "   ").map((r) => r.id)).toEqual(["a"]);
});

test("file names are searchable and the hit is tied to its message", () => {
  const text = formatAttachmentForPrompt({
    name: "Budget.xlsx",
    type: "application/xlsx",
    size: 18,
    content: "report",
  });
  const results = findConversations(
    [conversation([message("doc", text)])],
    "budget.XLSX",
  );
  expect(results[0]).toMatchObject({ id: "a", messageId: "doc" });
});
