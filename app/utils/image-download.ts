import { CACHE_URL_PREFIX } from "../constant";

function imageExtension(mimeType?: string) {
  const type = mimeType?.split(";", 1)[0].trim().toLowerCase();
  if (type === "image/jpeg") return "jpg";
  if (type === "image/svg+xml") return "svg";
  return type?.match(/^image\/(png|jpg|webp|gif|avif|heic|heif|bmp|svg)$/)?.[1];
}

function safeStem(value: string) {
  if (
    /(?:data:image\/|blob:)/i.test(value) ||
    /[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i.test(value)
  ) {
    return "";
  }
  const cleaned = value
    .replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}\s]+/gu, " ")
    .replace(/^[. ]+/, "");
  // Even 48 four-byte characters leave room for the version and extension.
  const stem = Array.from(cleaned)
    .slice(0, 48)
    .join("")
    .replace(/[. ]+$/, "");
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(stem) ? "" : stem;
}

function imageSource(src: string) {
  // Data and blob URLs contain the image payload or an ID, never a filename.
  if (/^(?:data|blob):/i.test(src)) {
    return { extension: imageExtension(src.match(/^data:([^;,]+)/i)?.[1]) };
  }
  try {
    const url = new URL(src, "https://neatchat.invalid/");
    const name = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    const dot = name.lastIndexOf(".");
    const stem = dot < 0 ? name : name.slice(0, dot);
    const suffix = dot < 0 ? "" : name.slice(dot + 1);
    const extension = /^[a-z]+$/i.test(suffix)
      ? imageExtension("image/" + suffix)
      : undefined;
    const cachedId =
      url.pathname.startsWith(CACHE_URL_PREFIX + "/") &&
      /^[\w-]{21}$/.test(stem);
    return { stem: cachedId ? "" : stem, suffix, extension };
  } catch {
    return {};
  }
}

export function getImageDownloadName(
  src: string,
  options: {
    topic?: string;
    version?: number;
    mimeType?: string;
  } = {},
) {
  const { topic = "", version = 0, mimeType } = options;
  const source = imageSource(src.trim());
  const extension = imageExtension(mimeType) ?? source.extension ?? "png";
  if (Number.isSafeInteger(version) && version > 0) {
    return `${safeStem(topic) || "NeatChat"}-V${version}.${extension}`;
  }

  const stem = safeStem(source.stem ?? "");
  if (!stem) return `generated-image.${extension}`;
  const suffix = source.extension === extension ? source.suffix : extension;
  return `${stem}.${suffix}`;
}
