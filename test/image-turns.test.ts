jest.mock("nanoid", () => {
  let n = 0;
  return { nanoid: () => "img-test-" + ++n };
});
jest.mock("../app/mcp/actions", () => ({
  isMcpEnabled: jest.fn(async () => false),
}));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));
import Locale from "../app/locales";
import { getClientApi } from "../app/client/api";
import { useChatStore } from "../app/store/chat";
import { useAppConfig, DEFAULT_CONFIG } from "../app/store/config";
import { useAccessStore } from "../app/store/access";
import { ServiceProvider } from "../app/constant";
import { type ChatOptions } from "../app/client/types";
import {
  activeImage,
  getCreationImages,
  type ImageTurnOptions,
  resolveImagePrompt,
} from "../app/utils/image-creation";
import { getMessageImages, getMessageTextContent } from "../app/utils";
import {
  ATTACHMENT_WIRE_HEADER_PATTERN,
  formatAttachmentForPrompt,
} from "../app/utils/attachment-wire";
import {
  setContextBoundary,
  removeChatMessage,
} from "../app/utils/context-boundary";
import { ChatControllerPool } from "../app/client/controller";
import { isMcpEnabled } from "../app/mcp/actions";
import { useChatCommand } from "../app/command";

const model = "gpt-image-2.5-flare";
const plannerOutput = {
  brief: {
    subject: "cat",
    layout: "center",
    style: "photo",
    colors: "red",
    text: "夏日限定",
    preserve: "white fur",
    change: "title",
    exclude: "logo",
    references: "base",
  },
  prompt: "cat with the exact title 夏日限定",
};
const sent: ChatOptions[] = [];
let generated = 0;
let nextPlan = JSON.stringify(plannerOutput);
const store = () => useChatStore.getState();
const send = (text: string, images?: string[]) =>
  store().onUserInput(text, images);
function retryLastImage(options: ImageTurnOptions = {}) {
  const [user, reply] = store().currentSession().messages.slice(-2);
  const retry = reply.imageVersion!;
  return store().onUserInput(
    retry.originalPrompt,
    getMessageImages(user),
    false,
    {
      retryOf: user.id,
      openaiSearchInput: user.openaiSearchInput ?? retry.originalPrompt,
      image: { retry, ...options },
    },
  );
}
const chat = jest.fn(async (options: ChatOptions) => {
  sent.push(options);
  const result = options.imageRequest
    ? [
        {
          type: "image_url",
          image_url: { url: "data:image/png;base64,picture" + ++generated },
        },
      ]
    : nextPlan;
  Reflect.apply(options.onFinish, undefined, [result, {}]);
});
beforeEach(() => {
  jest.clearAllMocks();
  ChatControllerPool.controllers = {};
  sent.length = 0;
  generated = 0;
  nextPlan = JSON.stringify(plannerOutput);
  (getClientApi as jest.Mock).mockReturnValue({ llm: { chat } });
  useAppConfig.setState({
    ...DEFAULT_CONFIG,
    modelConfig: {
      ...DEFAULT_CONFIG.modelConfig,
      model: "gpt-6-luna",
      providerName: ServiceProvider.OpenAI,
    },
    customModels: "-all,gpt-6-luna@OpenAI,gpt-image-2.5-flare@OpenAI",
    serverConfigSnapshot: undefined,
  });
  useAccessStore.setState({
    lockedFields: [],
    allowedModels: [],
    defaultModel: "gpt-6-luna@OpenAI",
  });
  useChatStore.setState({
    sessions: [],
    temporarySession: undefined,
    currentSessionIndex: -1,
  });
  store().currentSession().mask.modelConfig.model = model;
});
test("five edits reuse exactly the last successful original with no planner, tools or duplicated references", async () => {
  await send("white cat");
  const s = store().currentSession();
  expect(sent[0].imageRequest).toMatchObject({
    images: [],
    prompt: "white cat",
  });
  for (let i = 1; i <= 5; i++) {
    await send("blue scarf " + i);
    expect(sent[i].imageRequest?.images).toEqual([
      "data:image/png;base64,picture" + i,
    ]);
    expect(sent[i].messages).toHaveLength(1);
    expect(sent[i].messages[0].content).toBe("blue scarf " + i);
    expect(sent[i].allowTools).toBe(false);
  }
  expect(sent).toHaveLength(6);
  expect(getCreationImages(s)).toHaveLength(6);
  expect(activeImage(s)?.id).toBe(s.messages.at(-1)?.id);
  expect(isMcpEnabled).not.toHaveBeenCalled();
});
test("user can branch from V1, retry using its parent, start fresh, and clear", async () => {
  await send("white cat");
  await send("red scarf");
  const s = store().currentSession();
  s.imageCreation = { taskId: "cat", activeVersionId: s.messages[1].id };
  await send("blue scarf");
  expect(sent[2].imageRequest?.images[0]).toContain("picture1");
  const v = s.messages[5].imageVersion!;
  await store().onUserInput(v.originalPrompt, [], false, {
    retryOf: s.messages[4].id,
    image: { retry: v },
  });
  expect(sent[3].imageRequest?.images[0]).toContain("picture1");
  expect(s.messages.length).toBe(8);
  s.imageCreation = { taskId: "new" };
  await send("robot");
  expect(sent[4].imageRequest?.images).toEqual([]);
  setContextBoundary(s, true);
  await send("coffee");
  expect(sent[5].imageRequest?.images).toEqual([]);
  expect(getCreationImages(s)).toHaveLength(1);
});
test("no stale base across sessions, disabled history or deletion", async () => {
  await send("white cat");
  const first = store().currentSession();
  store().newSession();
  const next = store().currentSession();
  next.mask.modelConfig.model = model;
  await send("mountain");
  expect(sent[1].imageRequest?.images).toEqual([]);
  next.mask.modelConfig.historyMessageCount = 0;
  await send("tree");
  expect(sent[2].imageRequest?.images).toEqual([]);
  store().selectSession(1);
  expect(store().currentSession().id).toBe(first.id);
  removeChatMessage(first, first.messages[1].id);
  expect(activeImage(first)).toBeUndefined();
});
test("complex creation uses an isolated brief, then carries its constraints and exact words to the next edit", async () => {
  await send("海报标题为「夏日限定」");
  expect(sent[0]).toMatchObject({
    openaiPurpose: "image-brief",
    allowTools: false,
    pluginIds: [],
    config: { store: false },
  });
  expect(sent[1].imageRequest?.prompt).toBe(plannerOutput.prompt);
  await send("海报改成横版");
  expect(JSON.stringify(sent[2].messages)).toContain("white fur");
  expect(sent[3].imageRequest?.images).toHaveLength(1);
  expect(isMcpEnabled).not.toHaveBeenCalled();
});
test("clarifications and missing exact text stop before image generation; user can bypass failed refinement", async () => {
  nextPlan = JSON.stringify({ question: "哪个标题？" });
  await send("做一张海报");
  const s = store().currentSession();
  expect(s.messages[1].imageIssue).toBe("clarify");
  nextPlan = JSON.stringify({ ...plannerOutput, prompt: "missing title" });
  await send("海报标题为「夏日限定」");
  const failed = s.messages.at(-1)!;
  expect(failed.imageIssue).toBe("optimize");
  expect(generated).toBe(0);
  await store().onUserInput(failed.imageVersion!.originalPrompt, [], false, {
    retryOf: s.messages.at(-2)!.id,
    image: { retry: failed.imageVersion, skipOptimization: true },
  });
  expect(sent.at(-1)?.imageRequest?.prompt).toBe("海报标题为「夏日限定」");
});
test("edited text takes precedence over details and plain input stays intact", () => {
  expect(resolveImagePrompt("  cat  ")).toBe("  cat  ");
  expect(
    resolveImagePrompt("cat", {
      promptOverride: "  bear  ",
      additionalRequest: "white",
    }),
  ).toBe("bear");
  expect(
    resolveImagePrompt("cat", {
      promptOverride: " ",
      additionalRequest: "white",
    }),
  ).toBe("cat\nwhite");
});
test("a recalled description edited during clarification replaces the full draft without bypassing review", async () => {
  const s = store().currentSession();
  s.mask.modelConfig.historyMessageCount = 0;
  nextPlan = JSON.stringify({ question: "什么颜色？" });
  await store().onUserInput("猫", [], false, { image: { review: true } });
  nextPlan = JSON.stringify({ question: "什么风格？" });
  await retryLastImage({ additionalRequest: "白色" });
  const recalled = getMessageTextContent(s.messages.at(-2)!);
  expect(recalled).toBe("猫\n白色");
  const replacement = recalled + "\n摄影";
  nextPlan = JSON.stringify(plannerOutput);
  await retryLastImage({
    additionalRequest: replacement,
    replaceDescription: true,
  });
  expect(generated).toBe(0);
  expect(s.messages.at(-2)?.content).toBe(replacement);
  expect(s.messages.at(-1)?.imageIssue).toBe("review");
  expect(
    JSON.parse(getMessageTextContent(sent.at(-1)!.messages[1])).request,
  ).toBe(replacement);
});
test("recalling a clarification preserves preceding answers and the original attached file", async () => {
  const file = formatAttachmentForPrompt({
    name: "brief.txt",
    type: "text/plain",
    size: 11,
    content: "summer copy",
  });
  expect(resolveImagePrompt(file, { additionalRequest: "海报" })).toBe(
    "海报\n\n" + file,
  );
  nextPlan = JSON.stringify({ question: "什么颜色？" });
  await store().onUserInput("海报\n\n" + file, [], false, {
    image: { review: true },
    openaiSearchInput: "海报",
  });
  nextPlan = JSON.stringify({ question: "什么风格？" });
  await retryLastImage({ additionalRequest: "蓝色" });
  const user = store().currentSession().messages.at(-2)!;
  const recalled =
    user.openaiSearchInput ??
    getMessageTextContent(user).split(ATTACHMENT_WIRE_HEADER_PATTERN, 1)[0];
  expect(recalled).toBe("海报\n蓝色");
  const description = recalled + "\n摄影";
  nextPlan = JSON.stringify(plannerOutput);
  await retryLastImage({
    additionalRequest: description,
    replaceDescription: true,
  });
  const expected = description + "\n\n" + file;
  expect(store().currentSession().messages.at(-2)?.content).toBe(expected);
  expect(
    JSON.parse(getMessageTextContent(sent.at(-1)!.messages[1])).request,
  ).toBe(expected);
  expect(generated).toBe(0);
});
test("manual refinement waits through repeated simple answers even with history off", async () => {
  const s = store().currentSession();
  s.mask.modelConfig.historyMessageCount = 0;
  nextPlan = JSON.stringify({ question: "什么颜色？" });
  await store().onUserInput("猫", [], false, { image: { review: true } });
  expect(s.messages.at(-1)?.imageIssue).toBe("clarify");
  // Resume with only the saved messages, as after a reload.
  s.messages = JSON.parse(JSON.stringify(s.messages));
  nextPlan = JSON.stringify({ question: "什么风格？" });
  await retryLastImage({ additionalRequest: "白色" });
  expect(s.messages.at(-1)?.imageIssue).toBe("clarify");
  nextPlan = JSON.stringify(plannerOutput);
  await retryLastImage({ additionalRequest: "摄影" });
  const descriptions = ["猫", "猫\n白色", "猫\n白色\n摄影"];
  expect(
    s.messages.filter((m) => m.role === "user").map((m) => m.content),
  ).toEqual(descriptions);
  expect(s.messages[4].openaiSearchInput).toBeUndefined();
  expect(s.messages.at(-1)).toMatchObject({
    imageIssue: "review",
    imageVersion: { originalPrompt: descriptions[2] },
  });
  expect(generated).toBe(0);
  expect(
    sent.map((r) => JSON.parse(getMessageTextContent(r.messages[1])).request),
  ).toEqual(descriptions);
  await retryLastImage({ confirmReview: true });
  expect(sent).toHaveLength(4);
  expect(sent[3].imageRequest?.prompt).toBe(plannerOutput.prompt);
  expect(generated).toBe(1);
});
test.each([true, false])(
  "a planned poster answer follows the original review choice (%s)",
  async (review) => {
    nextPlan = JSON.stringify({ question: "海报标题是什么？" });
    await store().onUserInput("猫咪海报", [], false, { image: { review } });
    nextPlan = JSON.stringify(plannerOutput);
    await retryLastImage({ additionalRequest: "「夏日限定」" });
    expect(generated).toBe(review ? 0 : 1);
    if (review) {
      expect(store().currentSession().messages.at(-1)?.imageIssue).toBe(
        "review",
      );
      await retryLastImage({ confirmReview: true });
    }
    expect(sent).toHaveLength(3);
    expect(sent[2].imageRequest?.prompt).toBe(plannerOutput.prompt);
    expect(sent[2].messages[0].content).toBe("猫咪海报\n「夏日限定」");
  },
);
test("manual poster refinement preserves its base and references when a failed plan falls back to the original", async () => {
  await send("cat");
  const s = store().currentSession();
  const reference = "data:image/png;base64,reference";
  nextPlan = JSON.stringify({ question: "哪个标题？" });
  await store().onUserInput("海报", [reference], false, {
    image: { review: true },
  });
  nextPlan = "invalid";
  await retryLastImage({ additionalRequest: "标题为「夏日限定」" });
  expect(s.messages.at(-1)?.imageIssue).toBe("optimize");
  const prompt = "海报\n标题为「夏日限定」";
  expect(s.messages[4].content).toEqual([
    { type: "text", text: prompt },
    { type: "image_url", image_url: { url: reference } },
  ]);
  expect(s.messages[3].imageVersion?.originalPrompt).toBe("海报");
  await retryLastImage({ skipOptimization: true });
  expect(s.messages.at(-1)).toMatchObject({
    imageIssue: "review",
    imageVersion: { originalPrompt: prompt, parentVersionId: s.messages[1].id },
  });
  expect(generated).toBe(1);
  await retryLastImage({ confirmReview: true });
  expect(generated).toBe(2);
  expect(sent.at(-1)?.imageRequest).toMatchObject({
    prompt: s.messages[7].content,
    images: ["data:image/png;base64,picture1", reference],
  });
});
test.each([true, false])(
  "image-only clarification appends the first description once (review %s)",
  async (review) => {
    const reference = "data:image/png;base64,reference";
    await store().onUserInput("", [reference], false, { image: { review } });
    const s = store().currentSession();
    expect(s.messages[1].imageIssue).toBe("clarify");
    expect(sent).toHaveLength(0);
    await retryLastImage({ additionalRequest: "换成白色" });
    expect(s.messages[2].content).toEqual([
      { type: "text", text: "换成白色" },
      { type: "image_url", image_url: { url: reference } },
    ]);
    expect(s.messages[3].imageVersion?.originalPrompt).toBe("换成白色");
    expect(sent).toHaveLength(1);
    if (review) {
      expect(s.messages[3].imageIssue).toBe("review");
      expect(generated).toBe(0);
      await retryLastImage({ promptOverride: "改成红色" });
    }
    expect(generated).toBe(1);
    expect(sent.at(-1)?.imageRequest).toMatchObject({
      prompt: review ? "改成红色" : "换成白色",
      images: [reference],
    });
  },
);
test.each(["review", "clarify", "optimize"])(
  "generic retry of a %s request can only produce another plan",
  async (issue) => {
    if (issue === "clarify") nextPlan = JSON.stringify({ question: "颜色？" });
    if (issue === "optimize") nextPlan = "invalid";
    await store().onUserInput("海报", [], false, {
      image: { review: issue === "review" },
    });
    const s = store().currentSession();
    expect(s.messages.at(-1)?.imageIssue).toBe(issue);
    s.messages = JSON.parse(JSON.stringify(s.messages));
    nextPlan = JSON.stringify(plannerOutput);
    await retryLastImage();
    expect(s.messages.at(-1)?.imageIssue).toBe("review");
    expect(sent.map((r) => r.openaiPurpose)).toEqual([
      "image-brief",
      "image-brief",
    ]);
    expect(generated).toBe(0);
    await retryLastImage({ confirmReview: true });
    expect(generated).toBe(1);
    expect(sent.at(-1)?.imageRequest?.prompt).toBe(plannerOutput.prompt);
  },
);
test("a retry stays in review after deleting the preview", async () => {
  await store().onUserInput("cat", [], false, { image: { review: true } });
  const s = store().currentSession();
  removeChatMessage(s, s.messages[1].id);
  await store().onUserInput("cat", [], false, { retryOf: s.messages[0].id });
  expect(generated).toBe(0);
  expect(s.messages.at(-1)?.imageIssue).toBe("review");
});

test.each(["delete", "batch-delete", "change-role"])(
  "a legacy preview still protects its question after %s",
  async (action) => {
    await store().onUserInput("cat", [], false, { image: { review: true } });
    const s = store().currentSession();
    const [question, preview] = s.messages;
    delete question.imagePlanOnly;
    if (action === "delete") removeChatMessage(s, preview.id);
    else
      await store().saveHistoryEdit(
        s,
        s.topic,
        action === "batch-delete"
          ? [{ ...question }]
          : [{ ...question }, { ...preview, role: "system" }],
      );
    expect(s.messages[0].imagePlanOnly).toBe(true);
    await store().onUserInput("cat", [], false, {
      retryOf: question.id,
      image:
        action === "change-role" ? { retry: preview.imageVersion } : undefined,
    });
    expect(generated).toBe(0);
    expect(s.messages.at(-1)?.imageIssue).toBe("review");
  },
);
test("confirming an older edited preview uses the visible description", async () => {
  await store().onUserInput("cat", [], false, { image: { review: true } });
  const s = store().currentSession();
  s.messages[1].content = "a tabby";
  delete s.messages[0].imagePlanOnly;
  await retryLastImage({ confirmReview: true });
  expect(generated).toBe(1);
  expect(sent.at(-1)?.imageRequest?.prompt).toBe("a tabby");
  expect(s.messages.at(-2)?.content).toBe("a tabby");
});

test("batch editing a preview changes exactly the confirmed request without rerunning the planner", async () => {
  await send("cat");
  const s = store().currentSession();
  const reference = "data:image/png;base64,reference";
  await store().onUserInput("海报", [reference], false, {
    image: { review: true },
  });
  const original = s.messages.at(-1)!;
  const edited = "海报标题改为「冬日限定」";
  await store().saveHistoryEdit(
    s,
    s.topic,
    s.messages.map((m) =>
      m === original ? { ...m, content: edited } : { ...m },
    ),
  );
  expect(original.imageVersion?.effectivePrompt).toBe(plannerOutput.prompt);
  expect(s.messages.at(-1)?.imageVersion?.brief).toBeUndefined();
  expect(s.messages.at(-1)?.imageVersion?.effectivePrompt).toBe(edited);
  expect(generated).toBe(1);
  await retryLastImage({ confirmReview: true });
  expect(sent).toHaveLength(3);
  expect(sent.at(-1)?.imageRequest).toMatchObject({
    prompt: edited,
    images: ["data:image/png;base64,picture1", reference],
  });
  expect(getMessageTextContent(s.messages.at(-2)!)).toBe(edited);
  expect(s.messages.at(-1)?.imageVersion?.brief).toBeUndefined();
});
test("preview waits for user and edited prompt bypasses a second model pass", async () => {
  await store().onUserInput("海报", [], false, { image: { review: true } });
  const s = store().currentSession();
  expect(s.messages[1].imageIssue).toBe("review");
  expect(generated).toBe(0);
  await store().onUserInput("海报", [], false, {
    retryOf: s.messages[0].id,
    openaiSearchInput: "海报",
    image: {
      retry: s.messages[1].imageVersion,
      promptOverride: "  new wording  ",
    },
  });
  expect(s.messages[0].content).toBe("海报");
  expect(s.messages[1].imageVersion?.effectivePrompt).toBe(
    plannerOutput.prompt,
  );
  expect(s.messages[2].content).toBe("new wording");
  expect(s.messages[2].openaiSearchInput).toBeUndefined();
  expect(s.messages[3].imageVersion).toMatchObject({
    originalPrompt: "new wording",
    effectivePrompt: "new wording",
  });
  expect(sent).toHaveLength(2);
  expect(sent[1].imageRequest?.prompt).toBe("new wording");
  expect(sent[1].messages[0].content).toBe("new wording");
});
test("edits to an existing version keep its original base and attachments on later retries", async () => {
  await send("a cup");
  const reference = "data:image/png;base64,reference";
  await send("match the reference", [reference]);
  const s = store().currentSession();
  const source = s.messages[3].imageVersion!;
  const edited = "two leaves\nno lettering";
  await store().onUserInput(source.originalPrompt, [reference], false, {
    retryOf: s.messages[2].id,
    image: { retry: source, promptOverride: edited },
  });
  const version = s.messages[5].imageVersion!;
  expect(s.messages[4].content).toEqual([
    { type: "text", text: edited },
    { type: "image_url", image_url: { url: reference } },
  ]);
  expect(version.parentVersionId).toBe(s.messages[1].id);
  expect(version.originalPrompt).toBe(edited);
  expect(source.originalPrompt).toBe("match the reference");
  await store().onUserInput(version.originalPrompt, [reference], false, {
    retryOf: s.messages[4].id,
    image: { retry: version },
  });
  for (const request of sent.slice(-2)) {
    expect(request.imageRequest).toMatchObject({
      prompt: edited,
      images: ["data:image/png;base64,picture1", reference],
    });
  }
});
test("disabled optimization and errors leave the prior image active", async () => {
  useAppConfig.setState({ imagePromptOptimization: false });
  await send("海报");
  expect(sent).toHaveLength(1);
  const s = store().currentSession();
  const original = activeImage(s);
  chat.mockImplementationOnce(async (opts) => {
    opts.onError?.(new Error("mock failure"));
  });
  await send("new color");
  expect(activeImage(s)).toBe(original);
  expect(s.messages.at(-1)?.imageIssue).toBe("failed");
  expect(s.messages.at(-2)?.content).toBe("new color");
});
test("a response finishing after a boundary change does not become the next base", async () => {
  const s = store().currentSession();
  let callbacks: ChatOptions | undefined;
  chat.mockImplementationOnce(async (opts) => {
    callbacks = opts;
  });
  await send("boat");
  setContextBoundary(s, true);
  Reflect.apply(callbacks!.onFinish, undefined, [
    [{ type: "image_url", image_url: { url: "a.png" } }],
    {},
  ]);
  expect(activeImage(s)).toBeUndefined();
  await send("house");
  expect(sent[0].imageRequest?.images).toEqual([]);
});
test("fork remaps all image parents to the copied messages", async () => {
  await send("cat");
  await send("yellow scarf");
  const source = store().currentSession();
  store().forkSession();
  const copy = store().currentSession();
  expect(activeImage(copy)?.id).not.toBe(activeImage(source)?.id);
  expect(activeImage(copy)?.imageVersion?.parentVersionId).toBe(
    copy.messages[1].id,
  );
});
test("explicit command prefix is required even for reserved and inherited names", () => {
  const del = jest.fn();
  const commands = useChatCommand({ del });
  for (const input of ["del", "clear", "toString", ":toString"])
    expect(commands.match(input).matched).toBe(false);
  commands.match("：del").invoke();
  expect(del).toHaveBeenCalledTimes(1);
});

test("manual edits remain ordered in the next brief and do not leak from a sibling version", async () => {
  await send("a red cup");
  await send("turn blue");
  await send("move left");
  await send("make a poster");
  const llm = sent[3];
  const text = JSON.stringify(llm.messages);
  expect(text).toContain("a red cup");
  expect(text.indexOf("turn blue")).toBeLessThan(text.indexOf("move left"));
  const s = store().currentSession();
  s.imageCreation = {
    taskId: s.messages[1].id,
    activeVersionId: s.messages[1].id,
  };
  await send("design a poster");
  expect(JSON.stringify(sent.at(-2)?.messages)).not.toContain("turn blue");
});
test("the request owner rejects an invalidated base before transport and user cancellation is not a failure", async () => {
  await send("base");
  const s = store().currentSession();
  const first = activeImage(s);
  chat.mockImplementationOnce(async (options) => {
    const controller = new AbortController();
    options.onController?.(controller);
    expect(options.imageRequest?.isCurrent?.()).toBe(true);
    setContextBoundary(s, true);
    expect(options.imageRequest?.isCurrent?.()).toBe(false);
    expect(controller.signal.aborted).toBe(true);
    throw new DOMException("Aborted", "AbortError");
  });
  await send("use blue");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(s.messages.at(-1)).toMatchObject({
    streaming: false,
    imageIssue: "cancelled",
    isError: false,
  });
  expect(s.messages[1]).toBe(first);
  expect(activeImage(s)).toBeUndefined();
});
test("a slow image belongs to its starting session, not to the currently selected session", async () => {
  const first = store().currentSession();
  let finish: ChatOptions["onFinish"] | undefined;
  chat.mockImplementationOnce(async (options) => {
    finish = options.onFinish;
  });
  await send("a rose");
  store().newSession();
  const next = store().currentSession();
  Reflect.apply(finish!, undefined, [
    [{ type: "image_url", image_url: { url: "asset" } }],
    {},
  ]);
  expect(activeImage(first)?.replyTo).toBe(first.messages[0].id);
  expect(activeImage(next)).toBeUndefined();
});
test("retrying an earlier text turn leaves the original reply intact and excludes later turns", async () => {
  const s = store().currentSession();
  s.mask.modelConfig.model = "gpt-6-luna";
  useAppConfig.setState({ enableAutoGenerateTitle: false });
  nextPlan = "response a";
  await send("a");
  nextPlan = "response b";
  await send("turn b");
  const original = s.messages.slice();
  await store().onUserInput("a", [], false, { retryOf: original[0].id });
  expect(s.messages.slice(0, 4)).toEqual(original);
  expect(JSON.stringify(sent.at(-1)?.messages)).not.toContain("turn b");
});
test.each([ServiceProvider.OpenAI, ServiceProvider.Azure])(
  "DALL-E on %s starts independent text generations and still rejects explicit image edits",
  async (providerName) => {
    const s = store().currentSession();
    s.mask.modelConfig = {
      ...s.mask.modelConfig,
      model: "dall-e-3",
      providerName,
    };
    await send("blue square");
    expect(activeImage(s)).toBeUndefined();
    await send("green circle");
    expect(sent.map((r) => r.imageRequest)).toMatchObject([
      { images: [], prompt: "blue square" },
      { images: [], prompt: "green circle" },
    ]);
    expect(s.messages[3].imageVersion?.parentVersionId).toBeUndefined();
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      await send("edit", ["data:image/png;base64,QUJD"]);
      expect(sent).toHaveLength(2);
      expect(s.messages.at(-1)?.imageIssue).toBe("failed");
    } finally {
      log.mockRestore();
    }
  },
);

test("prompt planning keeps an actionable body size warning without dispatching an image", async () => {
  chat.mockImplementationOnce(async (options) => {
    options.onError?.(new Error(Locale.Error.OpenAIRequestTooLarge));
  });
  await send("请制作一张宣传海报");
  expect(store().currentSession().messages.at(-1)).toMatchObject({
    imageIssue: "optimize",
    content: Locale.Error.OpenAIRequestTooLarge,
  });
  expect(generated).toBe(0);
});
