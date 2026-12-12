export function prettyObject(msg: any) {
  const obj = msg;
  if (typeof msg !== "string") {
    msg = JSON.stringify(msg, null, "  ");
  }
  if (msg === "{}") {
    return obj.toString();
  }
  if (msg.startsWith("```json")) {
    return msg;
  }
  return ["```json", msg, "```"].join("\n");
}

export function* chunks(s: string, maxBytes = 1000 * 1000) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError("Invalid chunk size");
  }
  const bytes = new TextEncoder().encode(s);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let start = 0; start < bytes.length; ) {
    let end = Math.min(start + maxBytes, bytes.length);
    // A boundary may never fall on a UTF-8 continuation byte.
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    if (end === start) throw new RangeError("Chunk smaller than character");
    yield decoder.decode(bytes.subarray(start, end));
    start = end;
  }
}
