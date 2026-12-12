import { NextRequest, NextResponse } from "next/server";
import {
  chunkKey,
  INDEX_SUFFIX,
  isGeneration,
  MAX_CHUNKS,
  parseIndex,
} from "@/app/utils/cloud/upstash-protocol";

// Abandoned uploads expire. Retain superseded chunks for in-flight readers.
const TTL_SECONDS = 60 * 60;

// KEYS contains the index, the new chunks, then the previous chunks.
// An empty expected value represents a missing key, never an empty string.
// Check every staged key before making any change. Redis script errors do
// not roll back earlier commands.
const PUBLISH = `
local current = redis.call("GET", KEYS[1])
if ARGV[1] == "" then
  if current then return 0 end
elseif current ~= ARGV[1] then
  return 0
end
local last = 1 + tonumber(ARGV[3])
for i = 2, last do
  if redis.call("PTTL", KEYS[i]) <= 0 then return -1 end
end
for i = 2, last do
  redis.call("PERSIST", KEYS[i])
end
redis.call("SET", KEYS[1], ARGV[2])
for i = last + 1, #KEYS do
  redis.call("EXPIRE", KEYS[i], ARGV[4])
end
return 1
`;

function publishCommand(key: string, body: string) {
  if (!key.endsWith(INDEX_SUFFIX) || key.length > 512 || body.length > 4096)
    return;
  const store = key.slice(0, -INDEX_SUFFIX.length);
  const data = JSON.parse(body);
  if (
    !store ||
    typeof data?.next !== "string" ||
    (data.expected !== null && typeof data.expected !== "string") ||
    Object.keys(data).length !== 2
  ) {
    return;
  }

  const previous = data.expected === null ? null : parseIndex(data.expected);
  const next = parseIndex(data.next);
  if (
    next.version !== 2 ||
    previous?.generation === next.generation ||
    (previous && previous.count > MAX_CHUNKS)
  ) {
    return;
  }

  const keys = [key];
  for (const index of [next, previous]) {
    if (!index) continue;
    for (let i = 0; i < index.count; i++) {
      keys.push(chunkKey(store, i, index.generation));
    }
  }
  return [
    "EVAL",
    PUBLISH,
    keys.length,
    ...keys,
    data.expected ?? "",
    data.next,
    next.count,
    TTL_SECONDS,
  ];
}

// Old clients treat a JSON manifest as an empty store. A late legacy SET
// must not replace a published manifest after another device upgrades.
const LEGACY_PUBLISH = `
local current = redis.call("GET", KEYS[1])
if current and not string.match(current, "^%d+$") then return 0 end
return redis.call("SET", KEYS[1], ARGV[1])
`;

function command(action: string, key: string, body: string) {
  if (action === "get") return ["GET", key];
  if (action === "publish") return publishCommand(key, body);

  const part = /^.+-chunk-([^-]+)-(0|[1-9]\d*)$/s.exec(key);
  const staged = part && isGeneration(part[1]);
  if (action === "stage") {
    if (!body || !staged || Number(part[2]) >= MAX_CHUNKS) return;
    return ["SET", key, body, "NX", "EX", TTL_SECONDS];
  }
  // Legacy clients may write their own keys, never overwrite staged chunks.
  if (action === "set" && !staged) {
    if (key.endsWith(INDEX_SUFFIX)) {
      if (!/^[1-9]\d*$/.test(body) || Number(body) > MAX_CHUNKS) return;
      return ["EVAL", LEGACY_PUBLISH, 1, key, body];
    }
    return ["SET", key, body];
  }
}

async function handle(
  req: NextRequest,
  { params }: { params: { action: string; key: string[] } },
) {
  if (req.method === "OPTIONS") {
    return NextResponse.json({ body: "OK" });
  }
  const endpoint = new URL(req.url).searchParams.get("endpoint");
  const denied = () => NextResponse.json({ error: true }, { status: 403 });
  let target: URL;
  try {
    target = new URL(endpoint ?? "");
  } catch {
    return denied();
  }
  if (
    target.protocol !== "https:" ||
    !target.hostname.endsWith(".upstash.io") ||
    target.port ||
    target.href !== target.origin + "/" ||
    params.key.length !== 1 ||
    !params.key[0] ||
    !["get", "set", "stage", "publish"].includes(params.action) ||
    req.method !== (params.action === "get" ? "GET" : "POST")
  ) {
    return denied();
  }

  let args;
  try {
    // A chunk may start with a literal U+FEFF inside the backup.
    const body = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(await req.arrayBuffer());
    args = command(params.action, params.key[0], body);
  } catch {
    return NextResponse.json({ error: true }, { status: 400 });
  }
  if (!args) return NextResponse.json({ error: true }, { status: 400 });

  return fetch(target.origin, {
    cache: "no-store",
    redirect: "error",
    headers: {
      authorization: req.headers.get("authorization") ?? "",
      "content-type": "application/json",
    },
    method: "POST",
    body: JSON.stringify(args),
  });
}

export const POST = handle;
export const GET = handle;
export const OPTIONS = handle;

export const runtime = "edge";
