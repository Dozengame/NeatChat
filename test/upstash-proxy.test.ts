/** @jest-environment node */
import { NextRequest } from "next/server";
import { GET, POST } from "../app/api/upstash/[action]/[...key]/route";

const request = jest.mocked(global.fetch);
const endpoint = "https://data.upstash.io";
const key = "data-chunk-count";
const manifest = {
  version: 2,
  count: 2,
  generation: "a".repeat(32),
  checksum: "b".repeat(32),
};
const next = JSON.stringify(manifest);
const stagedKey = `data-chunk-${manifest.generation}-0`;

function invoke(
  action: string,
  keys: string[],
  body?: string,
  target = endpoint,
) {
  const url = new URL("https://example.test/api/upstash");
  url.searchParams.set("endpoint", target);
  const req = new NextRequest(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: "Bearer sample", cookie: "private" },
    body,
  });
  return (body === undefined ? GET : POST)(req, {
    params: { action, key: keys },
  });
}

beforeEach(() => {
  request.mockReset().mockResolvedValue(Response.json({ result: 1 }));
});

test.each([
  "invalid",
  "https://other.example",
  "https://data.upstash.io.other.example",
  "http://data.upstash.io",
  "https://user:pass@data.upstash.io",
  "https://data.upstash.io/eval",
  "https://data.upstash.io/?command=eval",
])("rejects an invalid Upstash root %s", async (target) => {
  const res = await invoke(
    "publish",
    [key],
    JSON.stringify({ expected: null, next }),
    target,
  );
  expect(res.status).toBe(403);
  expect(request).not.toHaveBeenCalled();
});

test.each([
  ["eval", [key], "return 1"],
  ["get", [key], "data"],
  ["set", [key], undefined],
  ["set", [key], next],
  ["stage", [stagedKey], undefined],
  ["stage", ["unrelated"], "data"],
  ["stage", [stagedKey, "EX"], "data"],
  ["stage", [stagedKey], ""],
  ["stage", [`data-chunk-${manifest.generation}-1024`], "data"],
  ["set", [stagedKey], "overwrite"],
  ["publish", [key], undefined],
  ["publish", ["unrelated"], JSON.stringify({ expected: null, next })],
  ["publish", [key], "invalid"],
  ["publish", [key], JSON.stringify({ next })],
  [
    "publish",
    [key],
    JSON.stringify({ expected: null, next, script: "return 1" }),
  ],
  ["publish", [key], JSON.stringify({ expected: "1025", next })],
  ["publish", [key], JSON.stringify({ expected: next, next })],
  ["publish", [key], JSON.stringify({ expected: null, next: "1" })],
  [
    "publish",
    [key],
    JSON.stringify({
      expected: null,
      next: JSON.stringify({ ...manifest, generation: "../../key" }),
    }),
  ],
  [
    "publish",
    [key],
    JSON.stringify({
      expected: null,
      next: JSON.stringify({ ...manifest, count: 1e10 }),
    }),
  ],
] as const)(
  "rejects unsafe or malformed request %#",
  async (action, keys, body) => {
    const response = await invoke(action, [...keys], body);
    expect(response.ok).toBe(false);
    expect(await response.json()).toEqual({ error: true });
    expect(request).not.toHaveBeenCalled();
  },
);

test("derives all EVAL keys from one namespace and keeps input out of the script", async () => {
  const store = "store with / punctuation '";
  const index = store + "-chunk-count";
  const body = JSON.stringify({ expected: "1", next });
  await invoke("publish", [index], body);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(url).toBe(endpoint);
  expect(init).toMatchObject({
    method: "POST",
    redirect: "error",
    cache: "no-store",
  });
  expect(init?.headers).toEqual({
    authorization: "Bearer sample",
    "content-type": "application/json",
  });
  const [op, script, ...args] = JSON.parse(String(init?.body));
  expect(op).toBe("EVAL");
  expect(script).not.toContain(store);
  expect(script).not.toContain(next);
  expect(args).toEqual([
    4,
    index,
    `${store}-chunk-${manifest.generation}-0`,
    `${store}-chunk-${manifest.generation}-1`,
    store + "-chunk-0",
    "1",
    next,
    2,
    3600,
  ]);
});

test("legacy clients cannot publish over the active generation with an unconditional SET", async () => {
  await invoke("set", [key], "2");
  const [operation, script, ...args] = JSON.parse(
    String(request.mock.calls[0][1]?.body),
  );
  expect(operation).toBe("EVAL");
  expect(args).toEqual([1, key, "2"]);
  expect(script).toContain('not string.match(current, "^%d+$")');
});

test("forwards legacy values as data only, including command-shaped text", async () => {
  const command = '["EVAL","return 1",0]';
  await invoke("set", ["data-chunk-a-0"], command);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual([
    "SET",
    "data-chunk-a-0",
    command,
  ]);
});
