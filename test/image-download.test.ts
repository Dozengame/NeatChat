import { getImageDownloadName } from "../app/utils/image-download";

describe("image download names", () => {
  const payload = "data:image/png;base64,iVBORw0KGgo/" + "a".repeat(10000);
  const id = "beae0aa6-c603-43a3-a761-6fb4076a17b1";

  test("names a generated version after its session and actual blob type", () => {
    expect(
      getImageDownloadName(payload, {
        topic: "  海报 🌊 / 夏天:  2026? ",
        version: 3,
        mimeType: "image/webp",
      }),
    ).toBe("海报 🌊 夏天 2026-V3.webp");
    expect(
      getImageDownloadName("/image.jpg?key=secret", {
        version: 12,
        topic: " . /:*? ",
      }),
    ).toBe("NeatChat-V12.jpg");
  });

  test("bounds long Unicode names without splitting emoji or the suffix", () => {
    const result = getImageDownloadName("data:image/jpeg;base64,/9j/", {
      topic: "海" + "🌊".repeat(100),
      version: 1,
    });
    expect(result).toBe("海" + "🌊".repeat(47) + "-V1.jpg");
  });

  test.each([
    [payload, "generated-image.png"],
    ["DATA:image/JPEG;charset=utf-8;base64,/9j/", "generated-image.jpg"],
    ["data:image/webp;base64,AAAA", "generated-image.webp"],
    [`blob:https://example.com/${id}`, "generated-image.png"],
    [`https://example.com/${id}.webp?sig=secret`, "generated-image.webp"],
    ["/api/cache/vJT_9q64Mh-gmRrnuPLv8.png", "generated-image.png"],
    ["https://example.com/?token=secret", "generated-image.png"],
    ["../images/CON.png", "generated-image.png"],
  ])("does not expose the source in fallback names (case %#)", (src, name) => {
    expect(getImageDownloadName(src)).toBe(name);
  });

  test("uses the blob MIME when available and ignores generic MIME", () => {
    expect(
      getImageDownloadName(`blob:https://example.com/${id}`, {
        mimeType: "image/jpeg; charset=binary",
      }),
    ).toBe("generated-image.jpg");
    expect(
      getImageDownloadName("data:image/webp;base64,AAAA", {
        mimeType: "application/octet-stream",
      }),
    ).toBe("generated-image.webp");
  });

  test("keeps meaningful decoded URL names, correcting mismatched suffixes", () => {
    const src = "https://example.com/花%20v1.2.jpeg?token=secret#ref";
    expect(getImageDownloadName(src, { mimeType: "image/jpeg" })).toBe(
      "花 v1.2.jpeg",
    );
    expect(getImageDownloadName(src, { mimeType: "image/png" })).toBe(
      "花 v1.2.png",
    );
    expect(getImageDownloadName("/images/%2E%2E%2Fflower%5Cred.gif")).toBe(
      "flower red.gif",
    );
    expect(getImageDownloadName("/image.png;%2Fsecret")).toBe("image.png");
  });

  test.each([0, -2, 1.5, NaN, Infinity])(
    "ignores invalid version %s",
    (version) => {
      const opts = { topic: "Draft", version };
      expect(getImageDownloadName("photo.png", opts)).toBe("photo.png");
    },
  );
});
