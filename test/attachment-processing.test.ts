import JSZip from "jszip";
import { processAttachmentFiles, readAttachmentFile } from "../app/utils/file";
import { showToast } from "../app/components/ui-lib-actions";
import Locale from "../app/locales";

jest.mock("../app/components/ui-lib-actions", () => ({
  showToast: jest.fn(),
  showModal: jest.fn(),
}));

function note(name: string, content = "message") {
  return new File([content], name + ".txt", { type: "text/plain" });
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test("rejects oversized and excess files before opening a reader", async () => {
  const tooLarge = note("oversized");
  Object.defineProperty(tooLarge, "size", { value: 15 * 1024 * 1024 + 1 });
  const first = note("first");
  const remaining = note("excess");
  const read = jest.spyOn(FileReader.prototype, "readAsText");
  const imageRead = jest.spyOn(FileReader.prototype, "readAsDataURL");
  const { fileInfos, imageUrls } = await processAttachmentFiles(
    [tooLarge, first, remaining, new File(["bytes"], "ignored.png")],
    { files: 1, images: 0 },
  );
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(first);
  expect(imageRead).not.toHaveBeenCalled();
  expect(imageUrls).toHaveLength(0);
  expect(fileInfos.map((file) => file.name)).toEqual([first.name]);
  expect(showToast).toHaveBeenCalledWith(
    expect.stringContaining(tooLarge.name),
  );
});

test("starts at most two file reads at a time and preserves the first five documents in order", async () => {
  const files = Array.from({ length: 7 }, (_, i) => note(String(i)));
  const read = jest.spyOn(FileReader.prototype, "readAsText");
  const pending = processAttachmentFiles(files, { files: 50, images: 50 });
  expect(read).toHaveBeenCalledTimes(2);
  const { fileInfos } = await pending;
  expect(read).toHaveBeenCalledTimes(5);
  expect(fileInfos.map((file) => file.name)).toEqual(
    files.slice(0, 5).map((file) => file.name),
  );
});

test("keeps original bytes, MIME fallback and selection order for the first three images", async () => {
  const image = jest.spyOn(globalThis, "Image").mockImplementation(() => {
    const image = document.createElement("img");
    queueMicrotask(() => image.dispatchEvent(new Event("load")));
    return image;
  });
  const canvas = jest.spyOn(HTMLCanvasElement.prototype, "getContext");
  const { imageUrls } = await processAttachmentFiles([
    new File(["png"], "source.png"),
    new File(["jpg"], "photo.jpg", { type: "image/jpeg" }),
    new File(["webp"], "render.webp", { type: "image/webp" }),
    new File(["extra"], "extra.png"),
  ]);
  expect(imageUrls).toEqual([
    "data:image/png;base64," + btoa("png"),
    "data:image/jpeg;base64," + btoa("jpg"),
    "data:image/webp;base64," + btoa("webp"),
  ]);
  expect(image).toHaveBeenCalledTimes(3);
  expect(canvas).not.toHaveBeenCalled();
});

test("skips failed and empty extractions instead of attaching error messages", async () => {
  const { fileInfos } = await processAttachmentFiles([
    note("empty", "  "),
    new File(["broken"], "legacy.DOC"),
    note("good"),
  ]);
  expect(fileInfos.map((file) => file.name)).toEqual(["good.txt"]);
  expect(showToast).toHaveBeenCalledWith(expect.stringContaining("legacy.DOC"));
});

test("reports truncation without overwriting the original file", async () => {
  const original = note("long", "x".repeat(100001));
  const result = await readAttachmentFile(original);
  expect(result.truncated).toBe(true);
  expect(result.originalFile).toBe(original);
  expect(result.content).toContain(
    Locale.Chat.Attachments.Reader.ContentTruncated(100001),
  );
  expect(showToast).toHaveBeenCalledWith(expect.stringContaining("100000"));
});

test("ZIP reports partially extractable archives and rejects binary-only archives", async () => {
  const zip = new JSZip();
  zip.file("data.bin", "binary");
  const archive = async () =>
    new File([await zip.generateAsync({ type: "uint8array" })], "mixed.zip");
  await expect(readAttachmentFile(await archive())).rejects.toThrow();
  zip.file("README.md", "content");
  const file = await readAttachmentFile(await archive());
  expect(file.truncated).toBe(true);
  expect(file.content).toContain("content");
});
