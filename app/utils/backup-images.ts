import SparkMD5 from "spark-md5";
import { CACHE_URL_PREFIX, StoreKey } from "../constant";
import type { ChatMessage } from "../store/chat-types";
import type { AppState } from "./sync";
import { base64Image2Blob, originalDataUrl } from "./chat";

const FILE_CACHE = "chatgpt-next-web-file";

type Original = {
  url: string;
  mime: string;
  base64: string;
  checksum: string;
};

export type BackupImages = {
  version: 1;
  files: Original[];
  missing: string[];
};

type ImageSources = Partial<Pick<AppState, StoreKey.Chat | StoreKey.Mask>>;

function cacheReferences(state: ImageSources) {
  const references = new Map<string, { url: string }[]>();
  const collect = (messages: ChatMessage[] = []) => {
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue;
      for (const item of message.content) {
        const image = item.image_url;
        if (
          item.type !== "image_url" ||
          typeof image?.url !== "string" ||
          image.url.startsWith("data:") ||
          !image.url.includes(CACHE_URL_PREFIX + "/")
        )
          continue;
        let url: URL;
        try {
          url = new URL(image.url, location.origin);
        } catch {
          continue;
        }
        if (
          (url.protocol !== "https:" && url.protocol !== "http:") ||
          !url.pathname.startsWith(CACHE_URL_PREFIX + "/") ||
          !/^[\w-]+\.(png|jpe?g|webp|gif)$/i.test(
            url.pathname.slice(CACHE_URL_PREFIX.length + 1),
          ) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          continue;
        const group = references.get(url.href) ?? [];
        group.push(image);
        references.set(url.href, group);
      }
    }
  };
  for (const session of state[StoreKey.Chat]?.sessions ?? []) {
    collect(session.messages);
    collect(session.mask.context);
  }
  for (const mask of Object.values(state[StoreKey.Mask]?.masks ?? {}))
    collect(mask.context);
  return references;
}

export function localizeCacheReferences(state: ImageSources) {
  for (const [url, refs] of cacheReferences(state)) {
    const destination = new URL(new URL(url).pathname, location.origin).href;
    for (const ref of refs) ref.url = destination;
  }
}

async function openCache() {
  if (typeof caches === "undefined") return;
  try {
    return await caches.open(FILE_CACHE);
  } catch {
    return;
  }
}

function matchesMime(mime: string, base64: string) {
  const header = atob(base64.slice(0, 24));
  switch (mime) {
    case "image/png":
      return header.startsWith("\x89PNG\r\n\x1a\n");
    case "image/jpeg":
      return header.startsWith("\xff\xd8\xff");
    case "image/webp":
      return header.startsWith("RIFF") && header.slice(8, 12) === "WEBP";
    case "image/gif":
      return /^GIF8[79]a/.test(header);
    default:
      return false;
  }
}

// Only look in the local file cache. Chat text and external URLs never cause
// network requests during export or restore.
export async function collectBackupImages(
  state: AppState,
): Promise<BackupImages> {
  const result: BackupImages = { version: 1, files: [], missing: [] };
  const references = cacheReferences(state);
  if (!references.size) return result;
  const cache = await openCache();
  for (const url of references.keys()) {
    if (cache && new URL(url).origin === location.origin) {
      try {
        const response = await cache.match(url);
        if (response?.ok) {
          const blob = await response.blob();
          const base64 = (await originalDataUrl(blob)).split(",")[1];
          if (matchesMime(blob.type, base64)) {
            result.files.push({
              url,
              mime: blob.type,
              base64,
              checksum: SparkMD5.hash(base64),
            });
            continue;
          }
        }
      } catch {
        // A failed image read still permits a partial, explicitly marked backup.
      }
    }
    result.missing.push(url);
  }
  return result;
}

function decodeOriginal(file: Original) {
  if (
    typeof file.base64 !== "string" ||
    file.checksum !== SparkMD5.hash(file.base64) ||
    !matchesMime(file.mime, file.base64)
  )
    throw new Error("Invalid backup image");
  return base64Image2Blob(file.base64, file.mime);
}

export async function restoreBackupImages(
  state: Partial<AppState> & { imageAssets?: BackupImages },
) {
  const references = cacheReferences(state);
  const manifest = state.imageAssets;
  const originals = new Map<string, Blob>();
  if (manifest !== undefined) {
    if (
      manifest?.version !== 1 ||
      !Array.isArray(manifest.files) ||
      !Array.isArray(manifest.missing)
    ) {
      throw new Error("Invalid image manifest");
    }
    // Validate each file and its owner before changing any cache entry.
    for (const file of manifest.files) {
      if (!references.has(file?.url) || originals.has(file.url)) {
        throw new Error("Invalid image reference");
      }
      originals.set(file.url, decodeOriginal(file));
    }
    if (
      manifest.missing.some((url) => !references.has(url) || originals.has(url))
    ) {
      throw new Error("Invalid missing image reference");
    }
  }
  if (!references.size) return 0;
  const cache = await openCache();
  let missing = 0;
  for (const [url, refs] of references) {
    const localUrl = new URL(url).pathname;
    const destination = new URL(localUrl, location.origin).href;
    const original = originals.get(url);
    // A restored local reference must never point back at the old deployment.
    for (const ref of refs) ref.url = destination;
    if (!cache) {
      missing++;
      continue;
    }
    const existing = await cache.match(destination);
    if (existing?.ok) continue;
    if (!original) {
      missing++;
      continue;
    }
    await cache.put(
      destination,
      new Response(original, {
        headers: {
          "Content-Type": original.type,
          "Content-Length": String(original.size),
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      }),
    );
  }
  return missing;
}
