/** @jest-environment node */
import { NextRequest } from "next/server";
import { auth, authErrorResponse } from "../app/api/auth";
import { withUsageAccounting } from "../app/api/abuse-control";
import {
  POST,
  OPTIONS,
  runtime,
  maxDuration,
} from "../app/api/openai/v1/responses/route";
import {
  assertOpenAIRequestSize,
  OpenAIRequestSizeError,
  OPENAI_RESPONSE_ROUND_TIMEOUT_MS,
} from "../app/utils/openai-transport";

jest.mock("../app/config/server", () => ({
  getServerSideConfig: () => ({
    baseUrl: "https://private.example.test",
    customModels: "",
  }),
}));
jest.mock("../app/api/auth", () => ({
  auth: jest.fn(async () => ({ error: false })),
  authErrorResponse: jest.fn(() => new Response(null, { status: 401 })),
}));
jest.mock("../app/api/abuse-control", () => ({
  getVerifiedAccessDeviceId: jest.fn(),
  withUsageAccounting: jest.fn(async (_req, response) => response),
}));

function request(signal?: AbortSignal, input = "hello") {
  return new NextRequest("https://example.test/api/openai/v1/responses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-5.5", input }),
    signal,
  });
}

const fetchMock = jest.mocked(fetch);
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("the dedicated Responses route preserves auth, preflight and accounting", async () => {
  expect([runtime, maxDuration, OPENAI_RESPONSE_ROUND_TIMEOUT_MS]).toEqual([
    "nodejs",
    300,
    290_000,
  ]);
  const options = new NextRequest(request().url, { method: "OPTIONS" });
  expect((await OPTIONS(options)).status).toBe(200);
  expect(auth).not.toHaveBeenCalled();
  (auth as jest.Mock).mockResolvedValueOnce({ error: true });
  expect((await POST(request())).status).toBe(401);
  expect(authErrorResponse).toHaveBeenCalledTimes(1);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(withUsageAccounting).not.toHaveBeenCalled();

  const req = request();
  fetchMock.mockResolvedValueOnce(Response.json({ output_text: "done" }));
  const response = await POST(req);
  expect(await response.json()).toEqual({ output_text: "done" });
  expect(withUsageAccounting).toHaveBeenCalledWith(req, response);
  expect(fetchMock.mock.calls[0][0]).toBe(
    "https://private.example.test/v1/responses",
  );
  await jest.advanceTimersByTimeAsync(300_000);
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(false);
});

test("checks UTF-8 bytes and rejects oversized input before forwarding", async () => {
  const body = "字".repeat(1_500_000);
  expect(() => assertOpenAIRequestSize(body)).not.toThrow();
  expect(() => assertOpenAIRequestSize(body + "1")).toThrow(
    OpenAIRequestSizeError,
  );
  const res = await POST(request(undefined, body));
  expect(res.status).toBe(413);
  expect(await res.json()).toMatchObject({ code: "request_too_large" });
  expect(fetchMock).not.toHaveBeenCalled();
});

test.each(["headers", "json"])(
  "times out stalled %s before committing headers",
  async (stage) => {
    const cancel = jest.fn();
    fetchMock.mockImplementationOnce(async (_url, options) => {
      if (stage === "headers") {
        const signal = options!.signal!;
        return new Promise<Response>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      }
      return new Response(new ReadableStream({ cancel }), {
        headers: { "content-type": "application/json" },
      });
    });
    const pending = POST(request());
    await jest.advanceTimersByTimeAsync(279_999);
    const signal = fetchMock.mock.calls[0][1]!.signal!;
    expect(signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    const res = await pending;
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ code: "upstream_timeout" });
    expect(signal.aborted).toBe(true);
    if (stage === "json") expect(cancel).toHaveBeenCalledTimes(1);
  },
);

test.each(["deadline", "disconnect", "cancel", "eof"])(
  "tracks the upstream lifetime until SSE %s",
  async (end) => {
    const cancel = jest.fn();
    const client = new AbortController();
    const event = 'data: {"type":"response.created"}\n\n';
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(event));
            if (end === "eof") controller.close();
          },
          cancel,
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    );
    const res = await POST(request(client.signal));
    const signal = fetchMock.mock.calls[0][1]!.signal!;
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(event);
    expect(signal.aborted).toBe(false);
    if (end === "deadline") {
      await jest.advanceTimersByTimeAsync(280_000);
      const terminal = new TextDecoder().decode((await reader.read()).value);
      expect(terminal).toContain('"type":"error"');
      expect(terminal).toContain('"code":"upstream_timeout"');
      expect((await reader.read()).done).toBe(true);
    } else if (end === "disconnect") {
      client.abort();
      await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" });
    } else if (end === "cancel") {
      await reader.cancel();
    } else {
      expect((await reader.read()).done).toBe(true);
    }
    await jest.advanceTimersByTimeAsync(300_000);
    expect(signal.aborted).toBe(end !== "eof");
    expect(cancel).toHaveBeenCalledTimes(end === "eof" ? 0 : 1);
    expect(withUsageAccounting).toHaveBeenCalledTimes(1);
  },
);

test("does not expose upstream credentials or private URLs on transport errors", async () => {
  const log = jest.spyOn(console, "log").mockImplementation(() => {});
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  fetchMock.mockRejectedValueOnce(
    new Error("private.example.test Bearer secret-value"),
  );
  const res = await POST(request());
  expect(res.status).toBe(502);
  expect(
    JSON.stringify([await res.text(), log.mock.calls, error.mock.calls]),
  ).not.toMatch(/private\.example\.test|secret-value/);
});
