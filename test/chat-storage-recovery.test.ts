jest.mock("nanoid", () => ({ nanoid: () => "test-chat" }));
jest.mock("idb-keyval", () => ({
  get: jest.fn(async () => undefined),
  set: jest.fn(async () => {}),
  del: jest.fn(async () => {}),
  clear: jest.fn(async () => {}),
}));
jest.mock("../app/mcp/actions", () => ({ isMcpEnabled: async () => false }));
jest.mock("../app/client/api", () => ({ getClientApi: jest.fn() }));

import { clear, get, set } from "idb-keyval";
import { StoreKey } from "../app/constant";
import Locale from "../app/locales";
import { createMessage, useChatStore } from "../app/store/chat";
import { rawIndexedDBStorage } from "../app/utils/indexedDB-storage";

const key = StoreKey.Chat;
const pending = key + ":pending-indexeddb";

beforeEach(async () => {
  await useChatStore.persist.rehydrate();
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  jest.clearAllMocks();
  localStorage.clear();
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  localStorage.clear();
});

test("an unreadable database never promotes a default snapshot, then reloads the saved conversation", async () => {
  const session = useChatStore.getState().temporarySession!;
  const snapshot = JSON.stringify({
    version: 3.6,
    state: {
      sessions: [
        {
          ...session,
          messages: [createMessage({ role: "user", content: "kept" })],
        },
      ],
      currentSessionIndex: 0,
    },
  });
  jest.mocked(get).mockRejectedValueOnce(new Error("unavailable"));
  jest.mocked(set).mockRejectedValue(new Error("unavailable"));
  await useChatStore.persist.rehydrate();
  expect(useChatStore.getState()).toMatchObject({
    chatLoadFailed: true,
    _hasHydrated: false,
  });
  useChatStore.getState().newSession();
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(localStorage.getItem(pending)).toBeNull();
  expect(set).not.toHaveBeenCalledWith(key, expect.anything());
  jest.mocked(get).mockResolvedValueOnce(snapshot);
  jest.mocked(set).mockResolvedValue(undefined);
  await useChatStore.persist.rehydrate();
  expect(useChatStore.getState()).toMatchObject({
    _hasHydrated: true,
    chatLoadFailed: false,
    sessions: [{ messages: [{ content: "kept" }] }],
  });
});

test("a missing record permits initialization, but failed reads need a usable fallback", async () => {
  await expect(rawIndexedDBStorage.getItem(key)).resolves.toBeNull();
  jest.mocked(get).mockRejectedValueOnce(new Error("offline"));
  await expect(rawIndexedDBStorage.getItem(key)).rejects.toThrow("offline");
  localStorage.setItem(key, "legacy");
  jest.mocked(get).mockRejectedValueOnce(new Error("offline"));
  await expect(rawIndexedDBStorage.getItem(key)).resolves.toBe("legacy");
  localStorage.setItem(pending, "invalid JSON");
  await useChatStore.persist.rehydrate();
  expect(useChatStore.getState().chatLoadFailed).toBe(true);
  expect(localStorage.getItem(pending)).toBe("invalid JSON");
});

test("cache deletion failure reports incomplete cleanup and still reloads the suspended page", async () => {
  const previous = Object.getOwnPropertyDescriptor(window, "caches");
  const remove = jest.fn().mockRejectedValue(new Error("cache denied"));
  const reload = jest.fn();
  jest.spyOn(window, "location", "get").mockReturnValue({
    ...window.location,
    reload,
  });
  jest.spyOn(window, "alert").mockImplementation(() => {});
  Object.defineProperty(window, "caches", {
    configurable: true,
    value: { delete: remove },
  });
  try {
    await useChatStore.getState().clearAllData();
    expect(clear).toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith("chatgpt-next-web-file");
    expect(window.alert).toHaveBeenCalledWith(Locale.Chat.ClearIncomplete);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState()._hasHydrated).toBe(false);
  } finally {
    if (previous) Object.defineProperty(window, "caches", previous);
    else Reflect.deleteProperty(window, "caches");
  }
});
