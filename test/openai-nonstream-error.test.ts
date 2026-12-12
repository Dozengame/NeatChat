jest.mock("nanoid", () => ({ nanoid: () => "openai-test-id" }));
jest.mock("lodash-es/mapKeys", () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock("lodash-es/mapValues", () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock("lodash-es/isArray", () => ({
  __esModule: true,
  default: Array.isArray,
}));
jest.mock("lodash-es/isObject", () => ({
  __esModule: true,
  default: (value: unknown) => typeof value === "object" && value !== null,
}));
jest.mock("@/app/store", () => {
  const { useAccessStore } = jest.requireActual("../app/store/access");
  const { useAppConfig } = jest.requireActual("../app/store/config");
  const { useChatStore } = jest.requireActual("../app/store/chat");
  return {
    useAccessStore,
    useAppConfig,
    useChatStore,
    usePluginStore: {
      getState: () => ({ getAsTools: () => [[], {}] }),
    },
  };
});
jest.mock("../app/client/header-loader", () => ({
  getHeadersAsync: jest.fn(async () => ({})),
}));
jest.mock("../app/utils/stream", () => ({
  ...jest.requireActual("../app/utils/stream"),
  fetch: jest.fn(),
}));

import { ChatGPTApi } from "../app/client/platforms/openai";
import { ServiceProvider } from "../app/constant";
import Locale from "../app/locales";
import { useAccessStore } from "../app/store/access";
import { useChatStore } from "../app/store/chat";
import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import * as streamUtils from "../app/utils/stream";

describe("OpenAI non-stream response validation", () => {
  const consoleError = jest
    .spyOn(console, "error")
    .mockImplementation(() => undefined);

  beforeEach(() => {
    jest.clearAllMocks();
    const modelConfig = {
      ...DEFAULT_CONFIG.modelConfig,
      model: "gpt-5.6-terra" as any,
      providerName: ServiceProvider.OpenAI,
      stream: false,
    };
    useAppConfig.setState({ ...DEFAULT_CONFIG, modelConfig });
    useChatStore.getState().currentSession().mask.modelConfig = {
      ...modelConfig,
    };
    useAccessStore.setState({
      useCustomConfig: false,
      hideUserApiKey: true,
      lockedFields: [],
    });
  });

  afterAll(() => {
    consoleError.mockRestore();
  });

  async function requestWithResponse(options: {
    status: number;
    body: string;
    contentType?: string;
  }) {
    const response = {
      ok: options.status >= 200 && options.status < 300,
      status: options.status,
      headers: new Headers({
        "content-type": options.contentType ?? "application/json",
      }),
      text: async () => options.body,
    } as Response;
    (streamUtils.fetch as jest.Mock).mockResolvedValueOnce(response);
    const onFinish = jest.fn();
    const onError = jest.fn();

    await new ChatGPTApi().chat({
      messages: [{ role: "user", content: "Hello" }],
      config: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-5.6-terra" as any,
        providerName: ServiceProvider.OpenAI,
        stream: false,
      },
      onFinish,
      onError,
    });

    return { onError, onFinish };
  }

  test("rejects a non-JSON upstream failure without exposing its body", async () => {
    const { onError, onFinish } = await requestWithResponse({
      status: 502,
      contentType: "text/html",
      body: "<html>Authorization: Bearer upstream-secret</html>",
    });

    expect(onFinish).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    const message = String(onError.mock.calls[0][0]?.message);
    expect(message).toContain("502");
    expect(message).not.toContain("upstream-secret");
    expect(message).not.toContain("<html>");
  });

  test("rejects an incomplete Responses result as a terminal error", async () => {
    const { onError, onFinish } = await requestWithResponse({
      status: 200,
      body: JSON.stringify({
        id: "resp_incomplete",
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [],
      }),
    });

    expect(onFinish).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test("rejects a completed response with no displayable output", async () => {
    const { onError, onFinish } = await requestWithResponse({
      status: 200,
      body: JSON.stringify({
        id: "resp_empty",
        status: "completed",
        output: [],
      }),
    });

    expect(onFinish).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });
  test.each([{}, { data: [] }, { data: [{}] }])(
    "rejects Flare responses without a generated image: %j",
    async (payload) => {
      (streamUtils.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify(payload),
      });
      const onFinish = jest.fn();
      const onError = jest.fn();
      await new ChatGPTApi().chat({
        messages: [{ role: "user", content: "Draw a square" }],
        config: {
          ...DEFAULT_CONFIG.modelConfig,
          model: "gpt-image-2.5-flare",
          providerName: ServiceProvider.OpenAI,
        },
        onFinish,
        onError,
      });
      expect(onFinish).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledTimes(1);
    },
  );
});

describe("image transport", () => {
  const config = {
    model: "gpt-image-2.5-flare",
    providerName: ServiceProvider.OpenAI,
  };
  const messages = [{ role: "user" as const, content: "short follow-up" }];
  const imageRequest = {
    prompt: "use the exact artwork",
    images: ["data:image/png;base64,YmFzZQ=="],
  };
  const transport = streamUtils.fetch as jest.Mock;
  beforeEach(() => {
    jest.clearAllMocks();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  test.each(["chat", "image-brief"] as const)(
    "%s sends all oversized references as copies without replacing the originals",
    async (openaiPurpose) => {
      const originals = ["a", "b"].map(
        (letter) => "data:image/png;base64," + letter.repeat(2_600_000),
      );
      const references = originals.map((url) => ({
        type: "image_url" as const,
        image_url: { url },
      }));
      jest.spyOn(globalThis, "Image").mockImplementation(() => {
        const image = document.createElement("img");
        Object.defineProperties(image, {
          naturalWidth: { value: 2048 },
          naturalHeight: { value: 1024 },
        });
        image.decode = async () => {};
        return image;
      });
      jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
        drawImage: jest.fn(),
      } as unknown as CanvasRenderingContext2D);
      const copies = ["a", "b"].map(
        (letter) => "data:image/webp;base64," + letter.repeat(2_000_000),
      );
      jest
        .spyOn(HTMLCanvasElement.prototype, "toDataURL")
        .mockReturnValueOnce(originals[0])
        .mockReturnValueOnce(copies[0])
        .mockReturnValueOnce(copies[1]);
      transport.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify({ id: "resp", output_text: "ok" }),
      });
      const onError = jest.fn();
      const onFinish = jest.fn();
      await new ChatGPTApi().chat({
        config: { ...config, model: "gpt-6.3-astra", stream: false },
        openaiPurpose,
        messages: [{ role: "user", content: references }],
        onError,
        onFinish,
      });
      expect(onError.mock.calls).toEqual([]);
      expect(onFinish).toHaveBeenCalledTimes(1);
      const [path, init] = transport.mock.calls[0];
      expect(path).toMatch(/responses$/);
      const content = JSON.parse(init.body).input.at(-1).content;
      expect(
        content.map((part: { image_url: string }) => part.image_url),
      ).toEqual(copies);
      expect(references.map((part) => part.image_url.url)).toEqual(originals);
    },
  );

  test("reports the localized size error when an image cannot be reduced", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(globalThis, "Image").mockImplementation(() => {
      throw Error("Cannot decode");
    });
    const onError = jest.fn();
    await new ChatGPTApi().chat({
      config: { ...config, model: "gpt-6.3-astra", stream: false },
      openaiPurpose: "image-brief",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: {
                url: "data:image/png;base64," + "a".repeat(4_500_000),
              },
            },
          ],
        },
      ],
      onFinish: jest.fn(),
      onError,
    });
    expect(transport).not.toHaveBeenCalled();
    expect(onError.mock.calls[0][0].message).toBe(
      Locale.Error.OpenAIRequestTooLarge,
    );
  });
  test("edits use original file bytes plus a separate markup overlay", async () => {
    transport.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({ data: [{ url: "https://example.test/result.png" }] }),
    });
    const onFinish = jest.fn();
    await new ChatGPTApi().chat({
      messages,
      config,
      imageRequest: { ...imageRequest, markup: "data:image/png;base64,cG5n" },
      onFinish,
    });
    expect(onFinish).toHaveBeenCalledTimes(1);
    const [path, init] = transport.mock.calls[0];
    expect(path).toMatch(/images\/edits$/);
    expect(init.body.get("image[]").size).toBe(4);
    expect(init.body.get("markup").size).toBe(3);
    expect(init.body.get("prompt")).toContain(imageRequest.prompt);
  });
  test("rejects lost images before dispatch without silently falling back", async () => {
    await expect(
      new ChatGPTApi().chat({
        config,
        messages,
        onFinish: jest.fn(),
        imageRequest: { ...imageRequest, images: ["data:image/png;base64,"] },
      }),
    ).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
  test("rechecks request ownership after loading the base image", async () => {
    const onError = jest.fn();
    await new ChatGPTApi().chat({
      config,
      messages,
      onFinish: jest.fn(),
      onError,
      imageRequest: { ...imageRequest, isCurrent: () => false },
    });
    expect(transport).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
