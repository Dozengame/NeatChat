/** @jest-environment node */
import { NextRequest } from "next/server";
import SparkMD5 from "spark-md5";
import { POST } from "../app/api/upstash/[action]/[...key]/route";
import type { SyncStore } from "../app/store/sync";
import { chunks } from "../app/utils/format";
import { createUpstashClient } from "../app/utils/cloud/upstash";
import { createWebDavClient } from "../app/utils/cloud/webdav";

const config = {
  useProxy: false,
  webdav: {
    username: "account",
    password: "sample",
    endpoint: "https://example.test",
  },
  upstash: {
    username: "data",
    apiKey: "sample",
    endpoint: "https://data.upstash.io",
  },
} as SyncStore;

const request = jest.mocked(global.fetch);
const reply = (status: number, body: unknown) =>
  ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => String(body),
  }) as Response;

beforeEach(() => {
  request.mockReset();
});

// Run the client through the actual Next handler. Only the upstream Redis
// server is simulated so we can pause or interrupt a writer deterministically.
function mockUpstash(db: Map<string, string>) {
  const expiring = new Set<string>();
  const hooks = {
    beforeStage: async (_key: string, _body: string) => {},
    beforePublish: () => {},
  };
  request.mockImplementation(async (input, init) => {
    if (input !== config.upstash.endpoint) {
      const url = new URL(String(input), "https://example.test");
      const [, , , action, key] = url.pathname.split("/");
      const req = new NextRequest(url, {
        method: init?.method,
        body: init?.body,
        headers: init?.headers,
      });
      return POST(req, { params: { action, key: [decodeURIComponent(key)] } });
    }
    const [command, first, second, ...args] = JSON.parse(String(init?.body));
    if (command === "GET") return reply(200, { result: db.get(first) ?? null });
    if (command === "SET") {
      await hooks.beforeStage(first, second);
      expect(args).toEqual(["NX", "EX", 3600]);
      if (db.has(first)) return reply(200, { result: null });
      db.set(first, second);
      expiring.add(first);
      return reply(200, { result: "OK" });
    }
    expect(command).toBe("EVAL");
    hooks.beforePublish();
    const [key, ...chunks] = args.slice(0, second);
    const [expected, next, count, ttl] = args.slice(second);
    expect(ttl).toBe(3600);
    if (db.get(key) !== (expected || undefined)) {
      return reply(200, { result: 0 });
    }
    const staged = chunks.slice(0, count);
    if (staged.some((part: string) => !db.has(part) || !expiring.has(part))) {
      return reply(200, { result: -1 });
    }
    for (const part of staged) expiring.delete(part);
    db.set(key, next);
    for (const part of chunks.slice(count)) expiring.add(part);
    return reply(200, { result: 1 });
  });
  return { hooks, expiring };
}

test.each([
  ["Neat Chat   is here", 7],
  ["中文🙂 混合 UTF-8\n\n\uFEFF", 4],
  ["中文".repeat(180000), 1000000],
  ["abcd\uFEFF12345", 4],
] as const)(
  "round trips UTF-8 fixture %# within the byte limit",
  (value, max) => {
    const parts = Array.from(chunks(value, max));
    expect(parts.join("")).toBe(value);
    expect(
      parts.every((part) => new TextEncoder().encode(part).length <= max),
    ).toBe(true);
  },
);

test("rejects a cut smaller than the current character", () => {
  expect(() => Array.from(chunks("🙂", 3))).toThrow(RangeError);
});

test("reads a legacy backup, stages a new generation and preserves it after a failed write", async () => {
  const db = new Map([
    ["data-chunk-count", "2"],
    ["data-chunk-0", "old "],
    ["data-chunk-1", "backup"],
  ]);
  const { hooks, expiring } = mockUpstash(db);
  const client = createUpstashClient(config);
  expect(await client.get()).toBe("old backup");
  const value = JSON.stringify({
    text: "original content " + "中文".repeat(180000),
  });
  await client.set("data", value);
  expect(await client.get()).toBe(value);
  const index = db.get("data-chunk-count")!;
  const { generation, version } = JSON.parse(index);
  expect(version).toBe(2);
  expect(expiring).toEqual(new Set(["data-chunk-0", "data-chunk-1"]));
  hooks.beforeStage = async (key) => {
    if (key.endsWith("-1")) throw new Error("interrupted");
  };
  await expect(client.set("data", "changed " + value)).rejects.toThrow(
    "interrupted",
  );
  expect(db.get("data-chunk-count")).toBe(index);
  expect(await client.get()).toBe(value);

  const part = `data-chunk-${generation}-1`;
  db.set(part, "corrupt");
  await expect(client.get()).rejects.toThrow("checksum");
  db.delete(part);
  await expect(client.get()).rejects.toThrow("Incomplete");
});

test.each(["a", "b"])(
  "upgrades a v1 slot %s using the exact original manifest",
  async (slot) => {
    const old = "old contents";
    const raw = JSON.stringify(
      { slot, version: 1, checksum: SparkMD5.hash(old), count: 1 },
      null,
      2,
    );
    const chunk = `data-chunk-${slot}-0`;
    const db = new Map([
      ["data-chunk-count", raw],
      [chunk, old],
    ]);
    const { expiring } = mockUpstash(db);
    const client = createUpstashClient(config);
    expect(await client.get()).toBe(old);
    await client.set("data", "\uFEFFupdated");
    expect(expiring).toEqual(new Set([chunk]));
    expect(await client.get()).toBe("\uFEFFupdated");
  },
);

test.each([
  { existing: true, interrupted: true },
  { existing: true, interrupted: false },
  { existing: false, interrupted: true },
  { existing: false, interrupted: false },
])(
  "a concurrent writer cannot damage the winner (existing=$existing, interrupted=$interrupted)",
  async ({ existing, interrupted }) => {
    const db = new Map<string, string>();
    const { hooks, expiring } = mockUpstash(db);
    const a = createUpstashClient(config);
    const b = createUpstashClient(config);
    if (existing) await a.set("data", "previous version");
    await Promise.all([a.get(), b.get()]);

    const winningValue = "A".repeat(1000000) + " end of A";
    let firstB = "";
    hooks.beforeStage = async (key, body) => {
      if (body.startsWith("B")) {
        // B already checked the index. Let A finish before B writes a byte.
        firstB = key;
        await a.set("data", winningValue);
      } else if (interrupted && body === " end of B") {
        throw new Error("interrupted");
      }
    };
    await expect(
      b.set("data", "B".repeat(1000000) + " end of B"),
    ).rejects.toThrow(interrupted ? "interrupted" : "changed");
    expect(db.get(firstB)).toBe("B".repeat(1000000));
    expect(expiring.has(firstB)).toBe(true);
    expect(expiring.size).toBe((existing ? 1 : 0) + (interrupted ? 1 : 2));
    expect(await createUpstashClient(config).get()).toBe(winningValue);
    expect(await b.get()).toBe(winningValue);
  },
);

test("an expired upload cannot replace a complete backup", async () => {
  const db = new Map<string, string>();
  const { hooks, expiring } = mockUpstash(db);
  const client = createUpstashClient(config);
  await client.set("data", "published");
  hooks.beforePublish = () => {
    for (const key of expiring) db.delete(key);
  };
  await expect(client.set("data", "expired")).rejects.toThrow("Incomplete");
  expect(await client.get()).toBe("published");
});

test.each([null, "OK", "1", false])(
  "rejects ambiguous publish result %p without retry",
  async (result) => {
    request
      .mockResolvedValueOnce(reply(200, { result: null }))
      .mockResolvedValueOnce(reply(200, { result: "OK" }))
      .mockResolvedValueOnce(reply(200, { result }));
    await expect(
      createUpstashClient(config).set("data", "text"),
    ).rejects.toThrow("confirm");
    expect(request).toHaveBeenCalledTimes(3);
  },
);

test("only an explicit null count is an empty Upstash store", async () => {
  const client = createUpstashClient(config);
  request
    .mockResolvedValueOnce(reply(200, { result: null }))
    .mockResolvedValueOnce(reply(200, { error: "denied" }))
    .mockResolvedValueOnce(reply(200, {}))
    .mockResolvedValueOnce(reply(200, { result: "-1" }))
    .mockResolvedValueOnce(reply(403, { result: null }));
  await expect(client.get()).resolves.toBe("");
  for (let attempt = 0; attempt < 4; attempt++) {
    await expect(client.get()).rejects.toThrow();
  }
});

test("does not publish a manifest for an unacknowledged write or changed remote", async () => {
  const client = createUpstashClient(config);
  request
    .mockResolvedValueOnce(reply(200, { result: null }))
    .mockResolvedValueOnce(reply(200, { result: null }))
    .mockResolvedValueOnce(reply(200, { error: "quota" }))
    .mockResolvedValueOnce(reply(200, { result: "2" }));
  await client.get();
  await expect(client.set("data", "text")).rejects.toThrow("confirm");
  await expect(client.set("data", "text")).rejects.toThrow("changed");
  expect(
    request.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(1);
});

test("WebDAV distinguishes missing from denied or damaged backups and checks PUT", async () => {
  const client = createWebDavClient(config);
  request
    .mockResolvedValueOnce(reply(404, ""))
    .mockResolvedValueOnce(reply(401, ""))
    .mockResolvedValueOnce(reply(200, ""))
    .mockResolvedValueOnce(reply(507, ""))
    .mockResolvedValueOnce(reply(204, ""));
  await expect(client.get("data")).resolves.toBe("");
  await expect(client.get("data")).rejects.toThrow("401");
  await expect(client.get("data")).rejects.toThrow("Empty");
  await expect(client.set("data", "{}")).rejects.toThrow("507");
  await expect(client.set("data", "{}")).resolves.toBeUndefined();
});

test("a stalled backup response body times out and is not retried", async () => {
  jest.useFakeTimers();
  try {
    request.mockResolvedValueOnce({
      ...reply(200, ""),
      text: () => new Promise<string>(() => {}),
    });
    const read = createWebDavClient(config).get("data");
    const failed = expect(read).rejects.toThrow("timed out");
    await jest.advanceTimersByTimeAsync(60000);
    await failed;
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
