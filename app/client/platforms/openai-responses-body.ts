import {
  ApiPath,
  CACHE_URL_PREFIX,
  OpenaiPath,
  REQUEST_TIMEOUT_MS,
} from "@/app/constant";
import Locale from "@/app/locales";
import { originalDataUrl } from "@/app/utils/chat";
import {
  cloneOpenAIResponsesInput,
  visitOpenAIResponsesInputParts,
} from "@/app/utils/openai-responses";
import {
  assertOpenAIRequestSize,
  OpenAIRequestSizeError,
  remainingOpenAIRequestBytes,
} from "@/app/utils/openai-transport";
import { withAbortTimeout } from "@/app/utils/request-timeout";
import type { ResponsesRequestPayload } from "./openai-responses-builder";

function checkAbort(signal: AbortSignal) {
  if (signal.aborted)
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

async function resolveImageUrl(url: string, signal: AbortSignal) {
  if (url.startsWith("data:") || !url.includes(CACHE_URL_PREFIX + "/"))
    return url;
  try {
    const parsed = new URL(url, location.href);
    if (
      parsed.origin !== location.origin ||
      !parsed.pathname.startsWith(CACHE_URL_PREFIX + "/")
    )
      return url;
    const response = await fetch(parsed.href, { mode: "same-origin", signal });
    if (!response.ok) throw Error("Image unavailable");
    const blob = await response.blob();
    if (!blob.size || !/^image\/(png|jpeg|webp|gif)$/i.test(blob.type))
      throw Error("Invalid image");
    return await originalDataUrl(blob);
  } catch {
    checkAbort(signal);
    throw new Error(Locale.Chat.Attachments.Reader.ImageLoadFailed);
  }
}

async function resizeImage(url: string, limit: number, signal: AbortSignal) {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    checkAbort(signal);
    if (!image.naturalWidth || !image.naturalHeight)
      throw new OpenAIRequestSizeError();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new OpenAIRequestSizeError();
    // Keep temporary canvases within 16 megapixels on mobile browsers.
    let scale = Math.min(
      1,
      4096 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    while (true) {
      canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const copy = canvas.toDataURL("image/webp", 0.9);
      if (!copy.startsWith("data:image/")) throw new OpenAIRequestSizeError();
      if (copy.length <= limit) return copy;
      if (canvas.width === 1 && canvas.height === 1)
        throw new OpenAIRequestSizeError();
      scale *= Math.min(0.9, Math.sqrt(limit / copy.length) * 0.95);
    }
  } catch {
    checkAbort(signal);
    throw new OpenAIRequestSizeError();
  }
}

export async function serializeOpenAIResponsesBody(
  payload: ResponsesRequestPayload,
  controller: AbortController,
  endpoint: string,
) {
  const { signal } = controller;
  checkAbort(signal);
  // Work on the final round only. Stored history and future image edits keep
  // their originals, even when a tool result changes the remaining budget.
  const input = cloneOpenAIResponsesInput(payload.input);
  const images: { part: Record<string, unknown>; url: string }[] = [];
  visitOpenAIResponsesInputParts(input, (part) => {
    if (part.type === "input_image" && typeof part.image_url === "string")
      images.push({ part, url: part.image_url });
  });
  const request = { ...payload, input };
  async function prepareImages() {
    const inline = [];
    for (const { part, url } of images) {
      const resolved = await resolveImageUrl(url, signal);
      checkAbort(signal);
      if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(resolved)) {
        inline.push({ part, url: resolved });
        part.image_url = "";
      }
    }
    if (!inline.length) return;

    // Base64 data URLs are unescaped ASCII. Count everything else in UTF-8
    // without allocating a potentially huge JSON string for the originals.
    let available = remainingOpenAIRequestBytes(JSON.stringify(request));
    // The app proxy adds the safety identifier and can enforce locked fields.
    if (endpoint.endsWith(ApiPath.OpenAI + "/" + OpenaiPath.ResponsesPath))
      available -= 1024;
    if (available <= 0) throw new OpenAIRequestSizeError();
    const total = inline.reduce((bytes, image) => bytes + image.url.length, 0);
    const oversized = total > available;
    if (oversized) {
      // Keep small originals and share any remaining space among larger ones.
      inline.sort((a, b) => a.url.length - b.url.length);
    }
    for (const [index, { part, url }] of inline.entries()) {
      const limit = Math.floor(available / (inline.length - index));
      const copy =
        oversized && url.length > limit
          ? await resizeImage(url, limit, signal)
          : url;
      checkAbort(signal);
      part.image_url = copy;
      available -= copy.length;
    }
  }
  if (images.length) {
    await withAbortTimeout({
      controller,
      timeoutMs: REQUEST_TIMEOUT_MS,
      operation: prepareImages,
    });
  }
  const body = JSON.stringify(request);
  assertOpenAIRequestSize(body);
  return body;
}
