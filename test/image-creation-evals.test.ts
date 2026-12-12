import type { ChatOptions, LLMApi } from "../app/client/types";
import type { ChatMessage, ChatSession } from "../app/store/chat";
import {
  needsImagePlanning,
  prepareImageTurn,
} from "../app/utils/image-creation";
import { imageCreationEvals } from "./fixtures/image-creation-evals";

const counts = {
  简单修改: 10,
  连续多轮: 10,
  中文海报: 10,
  商品: 8,
  多图: 8,
  复杂构图: 6,
  局部修改: 4,
  歧义: 4,
};

test("image evaluation matrix contains sixty unique, reviewable scenarios", () => {
  expect(imageCreationEvals).toHaveLength(60);
  expect(new Set(imageCreationEvals.map((item) => item.id)).size).toBe(60);
  expect(new Set(imageCreationEvals.map((item) => item.scene)).size).toBe(60);
  for (const [category, expected] of Object.entries(counts)) {
    expect(
      imageCreationEvals.filter((item) => item.category === category),
    ).toHaveLength(expected);
  }
  for (const item of imageCreationEvals) {
    expect(item.turns.length).toBeGreaterThan(0);
    expect(item.references.length).toBeLessThanOrEqual(3);
    for (const field of [
      item.scene,
      ...item.turns,
      ...item.references,
      item.preserve,
      item.change,
      item.rubric,
    ]) {
      expect(field.trim()).not.toBe("");
    }
    if (item.category === "连续多轮")
      expect(item.turns.length).toBeGreaterThanOrEqual(3);
    if (item.category === "多图")
      expect(item.references.length).toBeGreaterThan(1);
    if (item.category === "局部修改") expect(item.region?.trim()).toBeTruthy();
    if (item.category === "中文海报") expect(item.turns[0]).toMatch(/“[^”]+”/);
  }
});

// Only test request preparation. No pixel generation or provider request occurs here.
const model = "gpt-image-2";
const fixtureUrl = (id: string) => "/api/cache/" + id + ".png";

function output(id: string): ChatMessage {
  return {
    id,
    role: "assistant",
    model,
    date: "2026-01-01",
    content: [{ type: "image_url", image_url: { url: fixtureUrl(id) } }],
  };
}

const brief = {
  subject: "",
  layout: "",
  style: "",
  colors: "",
  text: "",
  preserve: "",
  change: "",
  exclude: "",
  references: "",
};

test.each(imageCreationEvals)(
  "offline routing and reference order for $id · $scene",
  async (item) => {
    const session = {
      id: item.id,
      messages: [] as ChatMessage[],
      mask: {
        modelConfig: { model, providerName: "OpenAI", historyMessageCount: 8 },
      },
    } as ChatSession;
    const referenceIds = item.references.map(
      (_, i) => item.id + "-reference-" + (i + 1),
    );
    if (referenceIds.length && item.category !== "多图") {
      session.messages.push(output(referenceIds.shift()!));
    }
    for (const [index, content] of item.turns.entries()) {
      const id = item.id + "-" + index;
      const parent = session.messages.at(-1);
      const attachments = index === 0 ? referenceIds.map(fixtureUrl) : [];
      const expectedRefs = [
        ...(parent ? [fixtureUrl(parent.id)] : []),
        ...attachments,
      ];
      const needsPlan = needsImagePlanning(content, expectedRefs.length);
      if (item.category === "简单修改") expect(needsPlan).toBe(false);
      if (
        ["中文海报", "商品", "多图", "复杂构图", "歧义"].includes(item.category)
      )
        expect(needsPlan).toBe(true);
      const chat = jest.fn(async (options: ChatOptions) => {
        const result =
          item.category === "歧义"
            ? { question: "需要修改哪一处？" }
            : { prompt: content, brief };
        options.onFinish(JSON.stringify(result), {} as Response);
      });
      const llm: LLMApi = {
        chat,
        speech: jest.fn(),
        usage: jest.fn(),
        models: jest.fn(),
      };
      const result = await prepareImageTurn({
        session,
        id,
        content,
        attachments,
        optimize: true,
        signal: new AbortController().signal,
        planner: async () => ({ llm, config: { model: "offline" } }),
        onPlanning: jest.fn(),
        options: item.region
          ? { markup: fixtureUrl("marked-" + item.id) }
          : undefined,
      });
      expect(chat).toHaveBeenCalledTimes(needsPlan ? 1 : 0);
      expect(result.references).toEqual(expectedRefs);
      expect(result.version.parentVersionId).toBe(parent?.id);
      expect(result.version.originalPrompt).toBe(content);
      if (item.region)
        expect(result.version.markup).toBe(fixtureUrl("marked-" + item.id));
      if (item.category === "歧义") {
        expect(result.issue).toBe("clarify");
        expect(result.notice).toBeTruthy();
        continue;
      }
      expect(result.issue).toBeUndefined();
      expect(result.version.effectivePrompt).toContain(content);
      session.messages.push({ ...output(id), imageVersion: result.version });
      session.imageCreation = {
        taskId: result.version.taskId,
        activeVersionId: id,
      };
    }
  },
);
