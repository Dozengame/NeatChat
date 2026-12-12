jest.mock("nanoid", () => ({ nanoid: () => "backup-test" }));
jest.mock("../app/mcp/actions", () => ({
  isMcpEnabled: jest.fn(async () => false),
}));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));
jest.mock("../app/store/prompt", () => ({
  usePromptStore: {
    getState: () => ({ prompts: {}, drafts: { example: "local draft" } }),
    setState: jest.fn(),
  },
}));
jest.mock("../app/components/ui-lib-actions", () => ({
  showConfirm: jest.fn(),
  showToast: jest.fn(),
}));
import { StoreKey } from "../app/constant";
import { createMessage, useChatStore } from "../app/store/chat";
import {
  getLocalAppState,
  parseBackup,
  serializeBackup,
} from "../app/utils/sync";
import {
  collectBackupImages,
  restoreBackupImages,
} from "../app/utils/backup-images";
import { readFromFile } from "../app/utils";
import { useSyncStore } from "../app/store/sync";
import { ErrorBoundary } from "../app/components/error";
import { showConfirm } from "../app/components/ui-lib-actions";

const origin = location.origin;
const url = origin + "/api/cache/art.png";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHh0AAAAASUVORK5CYII=";
const file = new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], {
  type: "image/png",
});
const match = jest.fn();
const put = jest.fn();
const originalResponse = global.Response;
const originalCaches = global.caches;
beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(global, "caches", {
    configurable: true,
    value: { open: async () => ({ match, put }) },
  });
  global.Response = jest.fn((body: Blob) => ({
    ok: true,
    blob: async () => body,
  })) as unknown as typeof Response;
  match.mockResolvedValue({ ok: true, blob: async () => file });
});
afterEach(() => {
  global.Response = originalResponse;
  Object.defineProperty(global, "caches", {
    configurable: true,
    value: originalCaches,
  });
  jest.restoreAllMocks();
});

function fixture(...urls: string[]) {
  const session = useChatStore.getState().currentSession();
  const state = getLocalAppState();
  state[StoreKey.Chat].sessions = [
    {
      ...session,
      mask: { ...session.mask, plugin: ["private-tool"] },
      messages: urls.map((url, index) =>
        createMessage({
          role: "assistant",
          id: "image-" + index,
          content: [{ type: "image_url", image_url: { url } }],
        }),
      ),
    },
  ];
  return state;
}

test("exports each cached original once, leaves cloud backups lightweight and restores across origins", async () => {
  const state = fixture(
    url,
    "/api/cache/art.png",
    "https://example.test/external.png",
  );
  const images = await collectBackupImages(state);
  expect(match).toHaveBeenCalledTimes(1);
  expect(images.files[0]).toMatchObject({ base64: png, mime: "image/png" });
  expect(images.missing).toEqual([]);
  const cloud = serializeBackup(state);
  expect(cloud).not.toContain(png);
  expect(cloud).not.toContain("local draft");
  expect(cloud).not.toContain("private-tool");
  const backup = serializeBackup(state, images);
  const imported = parseBackup(
    backup.replaceAll(url, "https://old.example/api/cache/art.png"),
  );
  // Reproduce a backup from another host containing absolute references only.
  const messages = imported[StoreKey.Chat]!.sessions[0].messages;
  messages[1].content = messages[0].content;
  match.mockResolvedValue(undefined);
  expect(await restoreBackupImages(imported)).toBe(0);
  expect(put).toHaveBeenCalledTimes(1);
  expect(put.mock.calls[0][0]).toBe(url);
  expect((await put.mock.calls[0][1].blob()).size).toBe(file.size);
  expect(JSON.stringify(messages)).not.toContain("old.example");
  expect(global.fetch).not.toHaveBeenCalled();
});

test("missing local and foreign originals are marked without downloading external data", async () => {
  match.mockResolvedValue(undefined);
  const state = fixture(url, "https://foreign.test/api/cache/external.png");
  const images = await collectBackupImages(state);
  expect(images.missing).toHaveLength(2);
  expect(match).toHaveBeenCalledTimes(1);
  const old = parseBackup(serializeBackup(state));
  expect(await restoreBackupImages(old)).toBe(2);
  expect(put).not.toHaveBeenCalled();
  expect(global.fetch).not.toHaveBeenCalled();
});

test("invalid original data or unrelated assets abort before cache writes", async () => {
  const state = fixture(url, "/api/cache/art2.png");
  const images = await collectBackupImages(state);
  match.mockResolvedValue(undefined);
  images.files[1].base64 += "bad";
  await expect(
    restoreBackupImages({ ...state, imageAssets: images }),
  ).rejects.toThrow("Invalid backup image");
  images.files[1].url = "/api/config";
  await expect(
    restoreBackupImages({ ...state, imageAssets: images }),
  ).rejects.toThrow("Invalid image reference");
  expect(put).not.toHaveBeenCalled();
});

test("cancelling a backup file picker releases the pending import", async () => {
  jest.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
    this: HTMLInputElement,
  ) {
    this.dispatchEvent(new Event("cancel"));
  });
  await expect(readFromFile(true)).resolves.toBeUndefined();
});

test("emergency recovery requires a complete backup and confirmation before clearing local data", async () => {
  const boundary = new ErrorBoundary({});
  jest
    .spyOn(useSyncStore.getState(), "export")
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const clear = jest
    .spyOn(useChatStore.getState(), "clearAllData")
    .mockResolvedValue();
  jest
    .mocked(showConfirm)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  await boundary.clearAndSaveData();
  expect(showConfirm).not.toHaveBeenCalled();
  await boundary.clearAndSaveData();
  expect(clear).not.toHaveBeenCalled();
  await boundary.clearAndSaveData();
  expect(clear).toHaveBeenCalledTimes(1);
});
