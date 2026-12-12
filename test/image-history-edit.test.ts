jest.mock("nanoid", () => ({ nanoid: () => "test-id" }));
jest.mock("../app/mcp/actions", () => ({ isMcpEnabled: async () => false }));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));

import {
  createMessage,
  useChatStore,
  type ChatSession,
} from "../app/store/chat";
import { applyHistoryEdit } from "../app/utils/context-boundary";
import { activeImage, prepareImageTurn } from "../app/utils/image-creation";

const model = "gpt-image-2";
const image = (id: string) =>
  createMessage({
    id,
    role: "assistant",
    model,
    content: [{ type: "image_url", image_url: { url: "/api/cache/" + id } }],
  });

function history(...ids: string[]): ChatSession {
  const session = useChatStore.getState().currentSession();
  return {
    ...session,
    mask: {
      ...session.mask,
      modelConfig: {
        ...session.mask.modelConfig,
        model,
        historyMessageCount: 8,
      },
    },
    messages: ids.map(image),
    imageCreation: { taskId: "project", activeVersionId: "selected" },
  };
}

test("deleting the only selected image allows the next generation without a base", async () => {
  const session = history("selected");
  applyHistoryEdit(session, []);
  const next = await prepareImageTurn({
    session,
    content: "a new picture",
    attachments: [],
    id: "next",
    optimize: false,
    signal: new AbortController().signal,
    planner: jest.fn(),
    onPlanning: jest.fn(),
  });
  expect(next.references).toEqual([]);
  expect(next.version.parentVersionId).toBeUndefined();
});

test("bulk removal leaves the cleared prefix intact and never reselects an older image", () => {
  const session = history("cleared", "older", "selected", "other");
  session.clearContextIndex = 1;
  session.lastSummarizeIndex = 3;
  session.memoryPrompt = "old summary";
  const [cleared, older, selected, other] = session.messages;
  expect(applyHistoryEdit(session, [older])).toEqual([selected, other]);
  expect(session.messages).toEqual([cleared, older]);
  expect(session.clearContextIndex).toBe(1);
  expect(session.memoryPrompt).toBe("");
  expect(session.lastSummarizeIndex).toBe(0);
  expect(session.imageCreation).toEqual({ taskId: "project" });
  expect(activeImage(session)).toBeUndefined();
});

test("removing another version preserves both explicit selection and new image mode", () => {
  const session = history("selected", "other", "latest");
  const [selected, , latest] = session.messages;
  applyHistoryEdit(session, [{ ...selected }, latest]);
  expect(activeImage(session)?.id).toBe("selected");
  session.imageCreation = { taskId: "fresh" };
  applyHistoryEdit(session, [latest]);
  expect(session.imageCreation).toEqual({ taskId: "fresh" });
  expect(activeImage(session)).toBeUndefined();
});

test("changing the selected image's role clears the base but keeps the attachment", () => {
  const session = history("selected");
  const [selected] = session.messages;
  expect(applyHistoryEdit(session, [{ ...selected, role: "user" }])).toEqual(
    [],
  );
  expect(session.imageCreation).toEqual({ taskId: "project" });
  expect(session.messages[0].content).toEqual(selected.content);
});
