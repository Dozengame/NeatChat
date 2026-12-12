import { NextRequest, NextResponse } from "next/server";
import { getServerSideConfig } from "../config/server";
import { resolvePublicModelDefaults } from "../config/public";
import { OPENAI_BASE_URL, OpenaiPath, ServiceProvider } from "../constant";
import { cloudflareAIGatewayUrl } from "../utils/cloudflare";
import { getModelProvider, isModelAvailableInServer } from "../utils/model";
import {
  applyOpenAISafetyIdentifier,
  sanitizeOpenAIResponsesSafetyIdentifier,
} from "./openai-safety";
import {
  enforceLockedOpenAIResponsesPolicy,
  OpenAIConfigurationUpdateError,
  OpenAIUnsupportedParameterError,
} from "./openai-responses-policy";
import { resolveLockedFields } from "../utils/public-app-config";
import {
  isGpt56Model,
  isGpt6Model,
  normalizeReasoningEffortModelKey,
  OpenAIResponsesUnsupportedContextError,
} from "../utils/openai-responses";
import {
  assertOpenAIRequestSize,
  OpenAIRequestSizeError,
  OPENAI_RESPONSE_UPSTREAM_TIMEOUT_MS,
} from "../utils/openai-transport";
import {
  isGptImageFlare,
  normalizeOpenAIImageRequestParameters,
  type OpenAIImageGenerationConfig,
} from "../utils/openai-image";

const serverConfig = getServerSideConfig();
const OPENAI_PROXY_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
const TIMEOUT_ERROR = {
  code: "upstream_timeout",
  message: "OpenAI Responses request timed out",
};

// Fetch resolves at the headers. Keep the deadline and downstream disconnect
// listener alive until the last byte has been read or the stream is cancelled.
function monitorResponsesBody(
  body: ReadableStream<Uint8Array>,
  upstream: AbortController,
  isSse: boolean,
  cleanup: () => void,
) {
  const reader = body.getReader();
  let finished = false;
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const finish = () => {
    finished = true;
    upstream.signal.removeEventListener("abort", onAbort);
    cleanup();
  };
  const onAbort = () => {
    finish();
    const reason = upstream.signal.reason;
    if (isSse && reason?.name === "TimeoutError") {
      // HTTP headers have already been committed. Send a terminal SSE error
      // instead of a normal close that could look like a successful answer.
      const data = JSON.stringify({ type: "error", ...TIMEOUT_ERROR });
      stream.enqueue(new TextEncoder().encode(`\n\ndata: ${data}\n\n`));
      stream.close();
    } else {
      stream.error(reason);
    }
    void reader.cancel().catch(() => {
      console.warn("[OpenAI] failed to close the upstream response");
    });
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller;
      upstream.signal.addEventListener("abort", onAbort, { once: true });
      if (upstream.signal.aborted) onAbort();
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch {
        if (finished) return;
        finish();
        controller.error(new Error("OpenAI upstream response interrupted"));
      }
    },
    cancel() {
      if (finished) return;
      finish();
      upstream.abort();
      return reader.cancel();
    },
  });
}

function isOpenAIImagePath(path: string) {
  return path === OpenaiPath.ImagePath || path === OpenaiPath.ImageEditPath;
}

const IMAGE_PARAMETER_FIELDS = [
  "n",
  "size",
  "quality",
  "background",
  "output_format",
  "output_compression",
  "moderation",
  "style",
  "response_format",
  "input_fidelity",
] as const;

function normalizeFlareParameters(
  model: string,
  values: Record<string, unknown>,
) {
  return normalizeOpenAIImageRequestParameters({
    model,
    config: {
      ...values,
      output_compression:
        values.output_compression === undefined
          ? undefined
          : Number(values.output_compression),
    } as OpenAIImageGenerationConfig,
  });
}

export async function requestOpenai(req: NextRequest) {
  const controller = new AbortController();

  const isAzure = req.nextUrl.pathname.includes("azure/deployments");
  const requestContentType = req.headers.get("content-type") ?? "";
  const isMultipartRequest = requestContentType
    .toLowerCase()
    .includes("multipart/form-data");

  var authValue,
    authHeaderName = "";
  if (isAzure) {
    authValue =
      req.headers
        .get("Authorization")
        ?.trim()
        .replaceAll("Bearer ", "")
        .trim() ?? "";

    authHeaderName = "api-key";
  } else {
    authValue = req.headers.get("Authorization") ?? "";
    authHeaderName = "Authorization";
  }

  let path = `${req.nextUrl.pathname}`.replaceAll("/api/openai/", "");

  let baseUrl =
    (isAzure
      ? serverConfig.azureUrl
      : path === OpenaiPath.ResponsesPath
      ? serverConfig.openaiResponsesUrl || serverConfig.baseUrl
      : isOpenAIImagePath(path)
      ? serverConfig.openaiImagesUrl || serverConfig.baseUrl
      : serverConfig.baseUrl) || OPENAI_BASE_URL;

  if (!baseUrl.startsWith("http")) {
    baseUrl = `https://${baseUrl}`;
  }

  if (baseUrl.endsWith("/")) {
    baseUrl = baseUrl.slice(0, -1);
  }

  const isResponses = path === OpenaiPath.ResponsesPath;
  let modelFamily: string | undefined;
  const started = Date.now();

  if (isAzure) {
    const azureApiVersion =
      req?.nextUrl?.searchParams?.get("api-version") ||
      serverConfig.azureApiVersion;
    baseUrl = baseUrl.split("/deployments").shift() as string;
    path = `${req.nextUrl.pathname.replaceAll(
      "/api/azure/",
      "",
    )}?api-version=${azureApiVersion}`;

    // Forward compatibility:
    // if display_name(deployment_name) not set, and '{deploy-id}' in AZURE_URL
    // then using default '{deploy-id}'
    if (serverConfig.customModels && serverConfig.azureUrl) {
      const modelName = path.split("/")[1];
      let realDeployName = "";
      serverConfig.customModels
        .split(",")
        .filter((v) => !!v && !v.startsWith("-") && v.includes(modelName))
        .forEach((m) => {
          const [fullName, displayName] = m.split("=");
          const [_, providerName] = getModelProvider(fullName);
          if (providerName === "azure" && !displayName) {
            const [_, deployId] = (serverConfig?.azureUrl ?? "").split(
              "deployments/",
            );
            if (deployId) {
              realDeployName = deployId;
            }
          }
        });
      if (realDeployName) {
        path = path.replaceAll(modelName, realDeployName);
      }
    }
  }

  const fetchUrl =
    path === OpenaiPath.ResponsesPath &&
    baseUrl.toLowerCase().endsWith(`/${OpenaiPath.ResponsesPath}`)
      ? cloudflareAIGatewayUrl(baseUrl)
      : cloudflareAIGatewayUrl(`${baseUrl}/${path}`);
  const fetchHeaders: Record<string, string> = {
    "Content-Type": isMultipartRequest
      ? requestContentType
      : "application/json",
    "Cache-Control": "no-store",
    [authHeaderName]: authValue,
    ...(serverConfig.openaiOrgId && {
      "OpenAI-Organization": serverConfig.openaiOrgId,
    }),
  };
  const fetchOptions: RequestInit = {
    headers: fetchHeaders,
    method: req.method,
    body: req.body,
    // to fix #2485: https://stackoverflow.com/questions/55920957/cloudflare-worker-typeerror-one-time-use-body
    redirect: "manual",
    // @ts-ignore
    duplex: "half",
    signal: controller.signal,
  };

  const shouldInspectRequestBody =
    !!req.body &&
    (!!serverConfig.customModels ||
      path === OpenaiPath.ResponsesPath ||
      isOpenAIImagePath(path));
  if (shouldInspectRequestBody) {
    try {
      let requestModel = "";
      if (isMultipartRequest) {
        if (isResponses) throw new SyntaxError("Expected a JSON request");
        const formData = await req.formData();
        requestModel = String(formData.get("model") ?? "");
        if (isOpenAIImagePath(path) && isGptImageFlare(requestModel)) {
          const values = Object.fromEntries(
            IMAGE_PARAMETER_FIELDS.flatMap((field) =>
              formData.has(field) ? [[field, formData.get(field)]] : [],
            ),
          );
          const normalized = normalizeFlareParameters(requestModel, values);
          IMAGE_PARAMETER_FIELDS.forEach((field) => formData.delete(field));
          Object.entries(normalized).forEach(([field, value]) => {
            if (value !== undefined) formData.set(field, String(value));
          });
        }
        fetchOptions.body = formData;
        delete fetchHeaders["Content-Type"];
      } else {
        const clonedBody = await req.text();
        if (isResponses) assertOpenAIRequestSize(clonedBody);
        fetchOptions.body = clonedBody;

        let jsonBody = JSON.parse(clonedBody) as Record<string, unknown>;
        if (
          isOpenAIImagePath(path) &&
          isGptImageFlare(String(jsonBody?.model ?? ""))
        ) {
          const normalized = normalizeFlareParameters(
            String(jsonBody.model),
            jsonBody,
          );
          IMAGE_PARAMETER_FIELDS.forEach((field) => delete jsonBody[field]);
          jsonBody = { ...jsonBody, ...normalized };
          fetchOptions.body = JSON.stringify(jsonBody);
        }
        if (path === OpenaiPath.ResponsesPath) {
          if (
            !jsonBody ||
            typeof jsonBody !== "object" ||
            Array.isArray(jsonBody)
          ) {
            throw new SyntaxError(
              "OpenAI Responses body must be a JSON object",
            );
          }
          const lockedFields = resolveLockedFields({
            webuiLockedFields: serverConfig.webuiLockedFields,
            hasForcedMaxOutputTokens:
              typeof serverConfig.openaiMaxOutputTokens === "number",
          });
          jsonBody = enforceLockedOpenAIResponsesPolicy(jsonBody, {
            lockedFields,
            reasoningEffort:
              lockedFields.includes("reasoningEffort") &&
              typeof jsonBody.model === "string" &&
              isGpt56Model(jsonBody.model)
                ? resolvePublicModelDefaults(serverConfig).reasoningEffort
                : undefined,
            temperature: serverConfig.defaultTemperature,
            disabledFeatures: serverConfig.openaiDisabledFeatures,
            reasoningEffortDefaults: serverConfig.openaiReasoningEffortDefaults,
            textVerbosity: serverConfig.openaiTextVerbosity,
            maxOutputTokens: serverConfig.openaiMaxOutputTokens,
            reasoningMode: serverConfig.openaiReasoningMode,
            reasoningContext: serverConfig.openaiReasoningContext,
            inputImageDetail: serverConfig.openaiInputImageDetail,
            promptCacheMode: serverConfig.openaiPromptCacheMode,
            promptCacheKey: serverConfig.openaiPromptCacheKey,
          });
          jsonBody = sanitizeOpenAIResponsesSafetyIdentifier(jsonBody);
          fetchOptions.body = JSON.stringify(jsonBody);
          try {
            jsonBody = await applyOpenAISafetyIdentifier(req, jsonBody);
            fetchOptions.body = JSON.stringify(jsonBody);
          } catch {
            console.error("[OpenAI] safety identifier injection failed");
          }
        }
        if (isResponses && typeof fetchOptions.body === "string")
          assertOpenAIRequestSize(fetchOptions.body);
        requestModel = typeof jsonBody.model === "string" ? jsonBody.model : "";
        if (isResponses && isGpt6Model(requestModel))
          modelFamily = normalizeReasoningEffortModelKey(requestModel);
      }

      if (
        serverConfig.customModels &&
        isModelAvailableInServer(
          serverConfig.customModels,
          String(requestModel),
          (isAzure ? ServiceProvider.Azure : ServiceProvider.OpenAI) as string,
        )
      ) {
        return NextResponse.json(
          {
            error: true,
            message: `you are not allowed to use ${requestModel} model`,
          },
          {
            status: 403,
          },
        );
      }
    } catch (e) {
      if (e instanceof OpenAIRequestSizeError) {
        return NextResponse.json(
          { error: true, code: "request_too_large", message: e.message },
          { status: 413 },
        );
      }
      console.error("[OpenAI] request body preprocessing failed", {
        category:
          e instanceof OpenAIUnsupportedParameterError ||
          e instanceof OpenAIConfigurationUpdateError ||
          e instanceof OpenAIResponsesUnsupportedContextError
            ? e.name
            : "invalid_body",
        status: 400,
      });
      return NextResponse.json(
        {
          error: true,
          message:
            e instanceof OpenAIResponsesUnsupportedContextError ||
            e instanceof OpenAIUnsupportedParameterError ||
            e instanceof OpenAIConfigurationUpdateError
              ? e.message
              : "Invalid request body",
        },
        { status: 400 },
      );
    }
  }

  const timeoutId = setTimeout(
    () => {
      if (isResponses)
        console.warn("[OpenAI] Responses", {
          modelFamily,
          category: TIMEOUT_ERROR.code,
          elapsedMs: Date.now() - started,
        });
      const error = new Error(TIMEOUT_ERROR.message);
      error.name = "TimeoutError";
      controller.abort(error);
    },
    isResponses
      ? OPENAI_RESPONSE_UPSTREAM_TIMEOUT_MS
      : OPENAI_PROXY_REQUEST_TIMEOUT_MS,
  );
  const disconnect = () => controller.abort();
  const cleanup = () => {
    clearTimeout(timeoutId);
    if (isResponses) req.signal?.removeEventListener("abort", disconnect);
  };
  let streaming = false;
  try {
    if (isResponses) {
      req.signal?.addEventListener("abort", disconnect, { once: true });
      if (req.signal?.aborted) {
        disconnect();
        throw controller.signal.reason;
      }
    }
    const res = await fetch(fetchUrl, fetchOptions);
    if (isResponses)
      console.info("[OpenAI] Responses", {
        modelFamily: modelFamily ?? "other",
        status: res.status,
        headersMs: Date.now() - started,
      });

    // to prevent browser prompt for credentials
    const newHeaders = new Headers(res.headers);
    newHeaders.delete("www-authenticate");
    // to disable nginx buffering
    newHeaders.set("X-Accel-Buffering", "no");

    // Conditionally delete the OpenAI-Organization header from the response if [Org ID] is undefined or empty (not setup in ENV)
    // Also, this is to prevent the header from being sent to the client
    if (!serverConfig.openaiOrgId || serverConfig.openaiOrgId.trim() === "") {
      newHeaders.delete("OpenAI-Organization");
    }

    // The latest version of the OpenAI API forced the content-encoding to be "br" in json response
    // So if the streaming is disabled, we need to remove the content-encoding header
    // Because Vercel uses gzip to compress the response, if we don't remove the content-encoding header
    // The browser will try to decode the response with brotli and fail
    newHeaders.delete("content-encoding");

    const responseInit = {
      status: res.status,
      statusText: res.statusText,
      headers: newHeaders,
    };
    if (isResponses && res.body && typeof res.body.getReader === "function") {
      newHeaders.delete("content-length");
      const isSse =
        newHeaders.get("content-type")?.includes("text/event-stream") ?? false;
      const body = monitorResponsesBody(res.body, controller, isSse, cleanup);
      if (isSse) {
        const response = new Response(body, responseInit);
        streaming = true;
        return response;
      }
      // Non-streaming Responses can still return a real HTTP 504 before
      // headers are sent, including when the upstream stalls mid-JSON.
      return new Response(await new Response(body).arrayBuffer(), responseInit);
    }
    return new Response(res.body, responseInit);
  } catch (error) {
    if (!isResponses || !controller.signal.aborted) throw error;
    if (controller.signal.reason?.name === "TimeoutError") {
      return NextResponse.json(
        { error: true, ...TIMEOUT_ERROR },
        { status: 504 },
      );
    }
    return NextResponse.json(
      { error: true, message: "Request cancelled" },
      { status: 499 },
    );
  } finally {
    if (!streaming) cleanup();
  }
}
