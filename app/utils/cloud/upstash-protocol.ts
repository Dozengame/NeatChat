export const INDEX_SUFFIX = "-chunk-count";
// The proxy expands the manifest into explicit Redis keys for EVAL.
export const MAX_CHUNKS = 1024;

export function chunkKey(store: string, i: number, generation?: string) {
  return `${store}-chunk-${generation ? generation + "-" : ""}${i}`;
}

export function isGeneration(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}

type ChunkIndex = {
  version: 0 | 1 | 2;
  count: number;
  generation?: string;
  checksum?: string;
};

export function parseIndex(raw: string): ChunkIndex {
  // The first two formats used unversioned keys and alternating slots.
  if (/^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw))) {
    return { version: 0, count: Number(raw) };
  }
  const { version, count, slot, generation, checksum } = JSON.parse(raw) ?? {};
  if (
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    typeof checksum !== "string" ||
    !/^[a-f0-9]{32}$/.test(checksum)
  ) {
    throw new Error("Invalid backup index");
  }
  if (version === 1 && (slot === "a" || slot === "b")) {
    return { version, count, generation: slot, checksum };
  }
  if (version === 2 && count <= MAX_CHUNKS && isGeneration(generation)) {
    return { version, count, generation, checksum };
  }
  throw new Error("Invalid backup index");
}
