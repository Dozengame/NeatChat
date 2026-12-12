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

const geminiImage = {
  data: "data:image/png;base64,U0VDUkVU",
  type: "base64_image",
  text: "",
};

test("Gemini images alone cannot be shared and Markdown only counts them", () => {
  const single = JSON.stringify(geminiImage);
  const legacy = JSON.stringify({
    type: geminiImage.type,
    data: geminiImage.data,
  });
  const messages = [
    message("one", single),
    message("two", ` ${legacy}\n${single} `),
  ];
  expect(shareText(messages)).toEqual([]);
  const markdown = exportMarkdown("Project", messages);
  expect(markdown).toContain(`[${copy.image(1)}]`);
  expect(markdown).toContain(`[${copy.image(2)}]`);
  expect(markdown).not.toMatch(/base64|U0VDUkVU/);
  expect(
    shareText([message("q", "draw"), ...messages]).map((m) => m.content),
  ).toEqual(["draw", `[${copy.image(1)}]`, `[${copy.image(2)}]`]);
  expect(JSON.parse(exportJson(messages)).messages[0].content).toBe(single);
});

test("mixed Gemini content keeps captions and surrounding text in order", () => {
  const caption = '图示 { "shape": "circle" }\n说明';
  const embedded = JSON.stringify({ ...geminiImage, text: caption }, null, 2);
  const messages = [
    message("mixed", `前文\n${embedded}\n后文${JSON.stringify(geminiImage)}`),
    message("wrapped", `{"result":"${JSON.stringify(geminiImage)}"}`),
    message("parts", [
      { type: "text", text: embedded },
      { type: "image_url", image_url: { url: "private" } },
    ]),
  ];
  const expected = [
    `前文\n${caption}\n后文\n[${copy.image(2)}]`,
    `{"result":""}\n[${copy.image(1)}]`,
    `${caption}\n[${copy.image(2)}]`,
  ];
  expect(shareText(messages).map((m) => m.content)).toEqual(expected);
  const markdown = exportMarkdown("Project", messages);
  for (const text of expected) expect(markdown).toContain(text);
  expect(markdown).not.toMatch(/base64|U0VDUkVU|private/);
  expect(findConversations([conversation(messages)], "U0VDUkVU")).toEqual([]);
});

test("plain text and JSON examples without an image remain verbatim", () => {
  const examples = [
    '  Explain "base64_image" and {braces}  ',
    '{"type":"base64_image","text":"schema example"}',
    '{"data":"base64_image","type":"text"}',
  ];
  const messages = examples.map((text, i) => message(String(i), text));
  expect(shareText(messages).map((m) => m.content)).toEqual(examples);
});

test("an interrupted image envelope cannot leak the payload before the type tag", () => {
  const messages = [message("cut", '{"data":"' + geminiImage.data)];
  expect(exportMarkdown("Project", messages)).not.toMatch(
    /U0VDUkVU|data:image/,
  );
  expect(shareText(messages)).toEqual([]);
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
