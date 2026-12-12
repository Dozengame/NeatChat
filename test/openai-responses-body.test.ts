import { fetchEventSource } from "@fortaine/fetch-event-source";
import { serializeOpenAIResponsesBody } from "../app/client/platforms/openai-responses-body";
import {
  runOpenAIResponsesToolLoop,
  sendOpenAIResponsesSseRound,
} from "../app/client/platforms/openai-responses-tools";
import { REQUEST_TIMEOUT_MS } from "../app/constant";
import Locale from "../app/locales";
import {
  OpenAIRequestSizeError,
  remainingOpenAIRequestBytes,
} from "../app/utils/openai-transport";

jest.mock("@fortaine/fetch-event-source", () => ({
  EventStreamContentType: "text/event-stream",
  fetchEventSource: jest.fn(),
}));

const model = "gpt-6.3-astra";
const direct = "https://provider.example.test/v1/responses";
const proxy = "/api/openai/v1/responses";
const local = location.origin + "/api/cache/original.png";
const png = "data:image/png;base64,";
const message = (...urls: string[]) => ({
  role: "user",
  content: urls.map((url) => ({
    type: "input_image",
    image_url: url,
    detail: "original",
  })),
});
const serialize = (input: ReturnType<typeof message>[], instructions = "") =>
  serializeOpenAIResponsesBody(
    { model, input, instructions },
    new AbortController(),
    direct,
  );

function mockImageCopy(copy: string) {
  const decode = jest.spyOn(globalThis, "Image").mockImplementation(() => {
    const image = document.createElement("img");
    image.decode = async () => {};
    Object.defineProperties(image, {
      naturalWidth: { value: 1920 },
      naturalHeight: { value: 1080 },
    });
    return image;
  });
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: jest.fn(),
  } as unknown as CanvasRenderingContext2D);
  jest.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(copy);
  return decode;
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test("keeps uneven originals byte-for-byte at exactly 4,500,000 UTF-8 bytes", async () => {
  const image = jest.spyOn(globalThis, "Image");
  const input = [
    message(png + "a".repeat(512), png + "b".repeat(4_000_000), png + "YQ=="),
  ];
  const instructions = "中文🌙";
  const base = JSON.stringify({ model, input, instructions });
  const padding = "x".repeat(remainingOpenAIRequestBytes(base));
  const body = await serialize(input, instructions + padding);
  expect(new TextEncoder().encode(body).byteLength).toBe(4_500_000);
  expect(body).toBe(
    JSON.stringify({ model, input, instructions: instructions + padding }),
  );
  expect(image).not.toHaveBeenCalled();
});

test("leaves room for proxy fields even if the client JSON just fits", async () => {
  const input = [message(png + "a".repeat(4_480_000))];
  const base = JSON.stringify({ model, input, instructions: "" });
  const instructions = "x".repeat(remainingOpenAIRequestBytes(base) - 10);
  const copy = "data:image/webp;base64,YQ==";
  mockImageCopy(copy);
  const body = await serializeOpenAIResponsesBody(
    { model, input, instructions },
    new AbortController(),
    proxy,
  );
  expect(JSON.parse(body).input).toEqual([message(copy)]);
  expect(remainingOpenAIRequestBytes(body)).toBeGreaterThanOrEqual(1024);
});

test("loads only same-origin cache originals, leaving external references alone", async () => {
  const remote = "https://images.example.test/api/cache/remote.png";
  jest.mocked(fetch).mockResolvedValueOnce({
    ok: true,
    blob: async () => new Blob(["png"], { type: "image/png" }),
  } as Response);
  const input = [message(local, remote)];
  const body = await serialize(input);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    local,
    expect.objectContaining({ mode: "same-origin" }),
  );
  expect(JSON.parse(body).input).toEqual([message(png + btoa("png"), remote)]);
  expect(input).toEqual([message(local, remote)]);
});

test("rejects missing cache images instead of silently dropping them", async () => {
  jest.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response);
  await expect(serialize([message(local)])).rejects.toThrow(
    Locale.Chat.Attachments.Reader.ImageLoadFailed,
  );
});

test("preserves cancellation while loading a reference", async () => {
  const controller = new AbortController();
  jest.mocked(fetch).mockImplementationOnce(async (_, options) => {
    expect(options?.signal).toBe(controller.signal);
    controller.abort();
    throw Error("Cancelled fetch");
  });
  await expect(
    serializeOpenAIResponsesBody(
      { model, input: [message(local)] },
      controller,
      proxy,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
});

test("times out a stalled cache read before opening a provider request", async () => {
  jest.useFakeTimers();
  jest.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
  const controller = new AbortController();
  const result = expect(
    sendOpenAIResponsesSseRound({
      payload: { model, input: [message(local)] },
      controller,
      url: proxy,
      headers: {},
      timeoutMs: 290_000,
    }),
  ).rejects.toMatchObject({ name: "TimeoutError" });
  await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
  await result;
  expect(controller.signal.aborted).toBe(true);
  expect(fetchEventSource).not.toHaveBeenCalled();
});

test("rejects fixed text that exceeds the cap even without image data", async () => {
  const image = jest.spyOn(globalThis, "Image");
  await expect(
    serialize([message(png + "YQ==")], "字".repeat(1_500_000)),
  ).rejects.toThrow(OpenAIRequestSizeError);
  expect(image).not.toHaveBeenCalled();
});

test("recalculates a stateless SSE follow-up when UTF-8 tool output pushes history over the cap", async () => {
  const original = png + "a".repeat(4_480_000);
  const copy = "data:image/webp;base64,YQ==";
  const history = message(original);
  const recent = message(png + "Yg==");
  const call = {
    id: "fc_1",
    type: "function_call",
    call_id: "call_1",
    name: "lookup",
    arguments: "{}",
  };
  const toolResult = "字".repeat(10_000);
  const lookup = jest.fn().mockResolvedValue(toolResult);
  const bodies: string[] = [];
  jest.mocked(fetchEventSource).mockImplementation(async (_, options) => {
    bodies.push(String(options.body));
    options.onmessage?.({
      event: "",
      id: "",
      data: JSON.stringify({
        type: "response.completed",
        response:
          bodies.length === 1
            ? { id: "round1", output: [call] }
            : { id: "round2", output_text: "done" },
      }),
    });
  });
  const decode = mockImageCopy(copy);
  const controller = new AbortController();
  const onError = jest.fn();
  const onFinish = jest.fn();
  await runOpenAIResponsesToolLoop({
    initialPayload: {
      model,
      input: [history, recent],
      tools: [
        { type: "function", name: "lookup", parameters: { type: "object" } },
      ],
      stream: true,
      store: false,
    },
    controller,
    callbacks: { onError, onFinish },
    executors: { lookup },
    sendRound: (payload) =>
      sendOpenAIResponsesSseRound({
        payload,
        controller,
        url: "/mock-stream",
        headers: {},
        timeoutMs: 5_000,
      }),
  });
  expect(onError.mock.calls).toEqual([]);
  expect(onFinish).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(bodies).toHaveLength(2);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(JSON.parse(bodies[0]).input).toEqual([message(original), recent]);
  expect(JSON.parse(bodies[1]).input).toEqual([
    message(copy),
    recent,
    call,
    { type: "function_call_output", call_id: call.call_id, output: toolResult },
  ]);
  expect(history.content[0].image_url).toBe(original);
});
