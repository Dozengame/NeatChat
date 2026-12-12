"use client";
// azure and openai, using same models. so using same LLMApi.
import {
  ApiPath,
  OPENAI_BASE_URL,
  DEFAULT_MODELS,
  OpenaiPath,
  Azure,
  REQUEST_TIMEOUT_MS,
  ServiceProvider,
} from "@/app/constant";
import {
  ChatMessageTool,
  useAccessStore,
  useAppConfig,
  usePluginStore,
} from "@/app/store";
import type { ModelConfig } from "@/app/store/config";
import { collectModelsWithDefaultModel } from "@/app/utils/model";
import {
  preProcessImageContent,
  uploadImage,
  base64Image2Blob,
  imageThumbnail,
  stream,
} from "@/app/utils/chat";
import { ImagePreparationError, imageCopy } from "@/app/utils/image-creation";
import { cloudflareAIGatewayUrl } from "@/app/utils/cloudflare";
import {
  shouldUseOpenAIResponses,
  getOpenAIWebSearchMode,
  supportsOpenAIResponsesFunctionTools,
  supportsOpenAIResponsesStreaming,
  supportsOpenAIResponsesWebSearch,
  getOpenAIResponsesReasoningContextError,
  isOpenAIResponsesAdvancedModelConfig,
} from "@/app/utils/openai-responses";
import {
  prepareOpenAIResponsesRequest,
  type OpenAIHistoryPlan,
  finishOpenAIContinuation,
  ResponsesRequestPayload,
} from "./openai-responses-builder";
import { serializeOpenAIResponsesBody } from "./openai-responses-body";
import {
  adaptPluginToolsForResponses,
  extractOpenAIResponsesText,
  presentOpenAIRequestError,
  getResponseContextTokens,
  runOpenAIResponsesToolLoop,
  sendOpenAIResponsesSseRound,
  type PluginFunctionExecutor,
  type ResponsesFunctionTool,
} from "./openai-responses-tools";

import {
  ChatOptions,
  OpenAIResponsesTraceMetadata,
  LLMApi,
  LLMModel,
  LLMUsage,
  MultimodalContent,
  SpeechOptions,
} from "../types";
import { getHeadersAsync } from "../header-loader";
import Locale from "../../locales";
import { getClientConfig } from "@/app/config/client";
import type { OpenAIImageOutputFormat } from "@/app/typing";
import {
  getMessageImages,
  getMessageTextContent,
  isVisionModel,
  getMessageTextContentWithoutThinking,
} from "@/app/utils";
import { fetch } from "@/app/utils/stream";
import {
  withAbortTimeout,
  withAbortTimeoutResponse,
} from "@/app/utils/request-timeout";
import {
  getAccessRestrictedPublicErrorMessage,
  getPublicUpstreamErrorMessage,
  hasUpstreamErrorPayload,
  isAccessRestrictedPublicError,
  readResponsePayload,
} from "@/app/utils/public-error";
import {
  assertOpenAIContextBudget,
  estimateOpenAIContextTokens,
  measureOpenAIReasoningTokens,
} from "@/app/utils/context-budget";
import { OPENAI_RESPONSE_ROUND_TIMEOUT_MS } from "@/app/utils/openai-transport";
import { mergeLLMRequestConfig } from "../request-config";
import {
  OPENAI_IMAGE_REQUEST_TIMEOUT_MS,
  abortOpenAIImageRequest,
  buildOpenAIImageEditFormData,
  buildOpenAIImageGenerationPayload,
  getOpenAIImageGenerationProgressContent,
  getOpenAIImageErrorMessage,
  getOpenAIImageOutputContentType,
  isGptImageGenerationModel,
  isGptImageFlare,
  isOpenAIImageGenerationModelConfig,
  parseOpenAIImageResponsePayload,
  type OpenAIImageGenerationRequestPayload,
} from "@/app/utils/openai-image";

const OPENAI_RESPONSES_TIMEOUT_MS = REQUEST_TIMEOUT_MS * 10;

export interface OpenAIListModelResponse {
  object: string;
  data: Array<{
    id: string;
    object: string;
    root: string;
  }>;
}

export type RequestPayload = Record<string, any>;

function dataUrlToBlob(dataUrl: string) {
  const match = dataUrl.match(/^data:([^;,]+);base64,(.*)$/);
  if (!match) {
    throw new Error("invalid image data url");
  }
  return base64Image2Blob(match[2], match[1]);
}

function getImageFilename(index: number, blob: Blob) {
  const extension =
    blob.type === "image/jpeg"
      ? "jpg"
      : blob.type === "image/webp"
      ? "webp"
      : "png";
  return `image-${index}.${extension}`;
}

function normalizeOpenAIImageOutputFormat(
  value: FormDataEntryValue | OpenAIImageOutputFormat | null | undefined,
): OpenAIImageOutputFormat | undefined {
  if (value === "png" || value === "jpeg" || value === "webp") {
    return value;
  }
  return undefined;
}

async function loadOpenAIImageInput(
  imageUrl: string,
  index: number,
  signal: AbortSignal,
) {
  try {
    if (signal.aborted)
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    const blob = imageUrl.startsWith("data:image/")
      ? dataUrlToBlob(imageUrl)
      : await fetch(imageUrl, {
          method: "GET",
          mode: "cors",
          credentials: "same-origin",
          signal,
        }).then((response) => {
          if (!response.ok) throw Error("Image unavailable");
          return response.blob();
        });
    if (
      !blob.size ||
      blob.size > 15 * 1024 * 1024 ||
      !/^image\/(jpeg|png|webp)$/i.test(blob.type)
    )
      throw Error("Invalid image");
    return { blob, filename: getImageFilename(index, blob) };
  } catch {
    if (signal.aborted)
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    throw new ImagePreparationError(
      imageCopy(
        "无法读取底图或参考图，请重新选择图片。",
        "Cannot load the base or reference. Choose the image again.",
      ),
    );
  }
}

export interface AzureChatRequestPayload {
  messages: {
    role: "system" | "user" | "assistant";
    content: string | MultimodalContent[];
  }[];
  stream?: boolean;
  model: string;
  temperature: number;
  presence_penalty: number;
  frequency_penalty: number;
  top_p: number;
}

export class ChatGPTApi implements LLMApi {
  private disableListModels = true;

  path(path: string): string {
    const accessStore = useAccessStore.getState();

    let baseUrl = "";

    const isAzure = path.includes("deployments");
    const openAIEndpointLocked =
      !isAzure &&
      (accessStore.hideUserApiKey ||
        accessStore.lockedFields?.includes("baseUrl"));
    if (accessStore.useCustomConfig && !openAIEndpointLocked) {
      if (isAzure && !accessStore.isValidAzure()) {
        throw Error(
          "incomplete azure config, please check it in your settings page",
        );
      }

      baseUrl = isAzure ? accessStore.azureUrl : accessStore.openaiUrl;
    }

    if (baseUrl.length === 0) {
      const isApp = !!getClientConfig()?.isApp;
      const apiPath = isAzure ? ApiPath.Azure : ApiPath.OpenAI;
      baseUrl = isApp ? OPENAI_BASE_URL : apiPath;
    }

    if (baseUrl.endsWith("/")) {
      baseUrl = baseUrl.slice(0, baseUrl.length - 1);
    }
    if (
      !baseUrl.startsWith("http") &&
      !isAzure &&
      !baseUrl.startsWith(ApiPath.OpenAI)
    ) {
      baseUrl = "https://" + baseUrl;
    }

    // try rebuild url, when using cloudflare ai gateway in client
    return cloudflareAIGatewayUrl([baseUrl, path].join("/"));
  }

  async extractMessage(
    res: any,
    options?: {
      imageContentType?: string;
      onThumbnail?: (src: string) => void;
    },
  ) {
    if (res.error) {
      if (isAccessRestrictedPublicError(res)) {
        return Locale.Error.AccessRestricted;
      }
      return getPublicUpstreamErrorMessage({
        fallback: Locale.Error.RequestFailed(),
        payload: res,
      });
    }
    const responsesText = extractOpenAIResponsesText(res);
    if (responsesText) {
      return responsesText;
    }
    // dalle3 model return url, using url create image message
    if (res.data) {
      let url = res.data?.at(0)?.url ?? "";
      const b64_json = res.data?.at(0)?.b64_json ?? "";
      if (!url && !b64_json) {
        throw new Error(Locale.Error.RequestFailed());
      }
      if (!url && b64_json) {
        const original = base64Image2Blob(
          b64_json,
          options?.imageContentType ?? "image/png",
        );
        url = await uploadImage(original);
        if (options?.onThumbnail) {
          try {
            const preview = await imageThumbnail(original);
            if (preview) options.onThumbnail(preview);
          } catch {
            console.warn("[Image] Preview unavailable, using original");
          }
        }
      }
      return [
        {
          type: "image_url",
          image_url: {
            url,
          },
        },
      ];
    }
    return res.choices?.at(0)?.message?.content ?? "";
  }

  async speech(options: SpeechOptions): Promise<ArrayBuffer> {
    const requestPayload = {
      model: options.model,
      input: options.input,
      voice: options.voice,
      response_format: options.response_format,
      speed: options.speed,
    };

    const controller = new AbortController();
    options.onController?.(controller);

    try {
      const speechPath = this.path(OpenaiPath.SpeechPath);
      const speechPayload = {
        method: "POST",
        body: JSON.stringify(requestPayload),
        signal: controller.signal,
        headers: await getHeadersAsync(),
      };

      const { body } = await withAbortTimeoutResponse({
        controller,
        timeoutMs: REQUEST_TIMEOUT_MS,
        operation: () => fetch(speechPath, speechPayload),
        consume: (response) => response.arrayBuffer(),
      });
      return body;
    } catch (e) {
      console.error("[OpenAI] speech request failed");
      throw e;
    }
  }

  async chat(options: ChatOptions) {
    const modelConfig = mergeLLMRequestConfig(
      useAppConfig.getState().modelConfig,
      useAppConfig.getState().modelConfig,
      options.config,
    ) as ModelConfig;
    const accessStore = useAccessStore.getState();
    const isImageGeneration = isOpenAIImageGenerationModelConfig({
      model: options.config.model,
      providerName: options.config.providerName,
    });
    const useResponses =
      !isImageGeneration &&
      shouldUseOpenAIResponses({
        model: modelConfig.model,
        providerName: modelConfig.providerName,
      });
    const effectiveStream =
      useResponses && !supportsOpenAIResponsesStreaming(modelConfig.model)
        ? false
        : options.config.stream;
    const storeResponses =
      modelConfig.store ??
      accessStore.serverConfigSnapshot?.defaults.store ??
      false;
    if (
      useResponses &&
      isOpenAIResponsesAdvancedModelConfig(modelConfig) &&
      getOpenAIResponsesReasoningContextError(
        modelConfig.model,
        modelConfig.reasoningContext,
      )
    ) {
      options.onError?.(
        new Error(
          Locale.Settings.GPT56Capabilities.ReasoningContext.Unverified,
        ),
      );
      return;
    }
    let responsesFunctionTools: ResponsesFunctionTool[] = [];
    let responsesFunctionExecutors: Record<string, PluginFunctionExecutor> = {};
    const allowTools =
      options.allowTools === true &&
      options.openaiPurpose !== "image-brief" &&
      options.openaiPurpose !== "summary" &&
      options.openaiPurpose !== "title" &&
      !options.openaiResponsesRecoveryPending;
    const supportsFunctionTools =
      useResponses &&
      supportsOpenAIResponsesFunctionTools({
        model: modelConfig.model,
        providerName: modelConfig.providerName,
      });
    if (
      supportsFunctionTools &&
      !effectiveStream &&
      options.openaiResponsesRecoveryPending
    ) {
      options.onError?.(new Error(Locale.Error.NonStreamingTools));
      return;
    }
    if (supportsFunctionTools && allowTools) {
      try {
        const [pluginTools, pluginExecutors] = usePluginStore
          .getState()
          .getAsTools(options.pluginIds ?? []);
        if (Array.isArray(pluginTools) && pluginTools.length > 0) {
          const adapted = adaptPluginToolsForResponses(
            pluginTools,
            pluginExecutors as Record<string, PluginFunctionExecutor>,
          );
          responsesFunctionTools = adapted.tools;
          responsesFunctionExecutors = adapted.executors;
        }
        if (!effectiveStream && responsesFunctionTools.length > 0) {
          throw new Error(Locale.Error.NonStreamingTools);
        }
      } catch (error) {
        options.onError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
        return;
      }
    }
    let preparedResponses: OpenAIHistoryPlan | undefined;
    let requestPayload:
      | AzureChatRequestPayload
      | ResponsesRequestPayload
      | OpenAIImageGenerationRequestPayload
      | FormData;

    const controller = new AbortController();
    if (isImageGeneration) {
      options.onController?.(controller);
      if (controller.signal.aborted)
        throw (
          controller.signal.reason ?? new DOMException("Aborted", "AbortError")
        );
      const latestMessage = options.messages.at(-1);
      const prompt =
        (options.imageRequest?.markup
          ? imageCopy(
              "仅修改标注区域，不保留标记。",
              "Edit only the marked area and omit the markings.",
            ) + "\n"
          : "") +
        (options.imageRequest?.prompt ??
          (latestMessage ? getMessageTextContent(latestMessage) : ""));
      const imageUrls =
        options.imageRequest?.images ??
        (latestMessage ? getMessageImages(latestMessage) : []);
      if (imageUrls.length && !isGptImageGenerationModel(modelConfig.model))
        throw new ImagePreparationError(
          imageCopy(
            "当前模型不支持图片编辑。",
            "This model does not support editing.",
          ),
        );
      if (
        imageUrls.length > 0 &&
        isGptImageGenerationModel(modelConfig.model)
      ) {
        const images = await withAbortTimeout({
          controller,
          timeoutMs: REQUEST_TIMEOUT_MS,
          operation: () =>
            Promise.all(
              imageUrls.map((url, index) =>
                loadOpenAIImageInput(url, index, controller.signal),
              ),
            ),
        });
        if (controller.signal.aborted)
          throw (
            controller.signal.reason ??
            new DOMException("Aborted", "AbortError")
          );
        requestPayload = buildOpenAIImageEditFormData({
          model: modelConfig.model,
          prompt,
          config: modelConfig,
          images,
        });
        if (options.imageRequest?.markup) {
          if (!isGptImageFlare(modelConfig.model))
            throw new ImagePreparationError(
              imageCopy(
                "此模型不支持区域标注。",
                "Markup unavailable for this model.",
              ),
            );
          const overlay = dataUrlToBlob(options.imageRequest.markup);
          if (overlay.type !== "image/png")
            throw new ImagePreparationError(
              imageCopy("标注图片格式不正确。", "Invalid markup format."),
            );
          requestPayload.append("markup", overlay, "markup.png");
        }
      } else {
        requestPayload = buildOpenAIImageGenerationPayload({
          model: modelConfig.model,
          prompt,
          config: modelConfig,
        });
      }
    } else {
      const visionModel = isVisionModel(options.config.model);
      const messages: ChatOptions["messages"] = await Promise.all(
        options.messages.map(async (v) => {
          let content = v.content;
          if (Array.isArray(content)) {
            // Responses resolves only the images retained in the final round.
            if (!useResponses) content = await preProcessImageContent(content);
          } else if (!visionModel) {
            content =
              v.role === "assistant"
                ? getMessageTextContentWithoutThinking(v)
                : getMessageTextContent(v);
          }
          return {
            role: v.role,
            model: v.model,
            content,
            ...(useResponses
              ? {
                  openaiInstructionScope: v.openaiInstructionScope,
                  openaiContinuation: v.openaiContinuation,
                  openaiResponseId: v.openaiResponseId,
                  openaiResponseStored: v.openaiResponseStored,
                  openaiResponsesOutput: v.openaiResponsesOutput,
                }
              : {}),
          };
        }),
      );

      if (useResponses) {
        const enableWebSearch =
          supportsOpenAIResponsesWebSearch({
            model: modelConfig.model,
            providerName: modelConfig.providerName || ServiceProvider.OpenAI,
          }) && allowTools;
        const latestUserText =
          options.openaiSearchInput ??
          messages.reduce<string | undefined>(
            (latest, message) =>
              message.role === "user"
                ? getMessageTextContent(message as any)
                : latest,
            undefined,
          ) ??
          "";
        const webSearchMode =
          enableWebSearch && !options.openaiResponsesRecoveryPending
            ? getOpenAIWebSearchMode(
                latestUserText,
                useAppConfig.getState().webSearchMode,
              )
            : undefined;
        const shouldEnableWebSearch = !!webSearchMode;
        if (webSearchMode === "required") {
          responsesFunctionTools = [];
          responsesFunctionExecutors = {};
        }

        preparedResponses = prepareOpenAIResponsesRequest({
          historyScope: options.openaiHistoryScope,
          disabledFeatures:
            accessStore.serverConfigSnapshot?.openaiDisabledFeatures,
          effortLocked: accessStore.lockedFields?.includes("reasoningEffort"),
          contextBudget: options.openaiContextBudget,
          messages,
          modelConfig: {
            ...modelConfig,
            providerName: (modelConfig.providerName ||
              ServiceProvider.OpenAI) as ServiceProvider,
            max_output_tokens:
              accessStore.openaiMaxOutputTokens ??
              modelConfig.max_output_tokens,
            textVerbosity:
              modelConfig.textVerbosity ??
              (accessStore.openaiTextVerbosity as any),
          },
          stream: effectiveStream,
          reasoningSummary: "auto",
          truncation: "disabled",
          store: storeResponses,
          enableWebSearch: shouldEnableWebSearch,
          webSearchMode,
          functionTools: responsesFunctionTools,
        });
        requestPayload = preparedResponses.payload;
      } else {
        requestPayload = {
          messages,
          stream: effectiveStream,
          model: modelConfig.model,
          temperature: modelConfig.temperature,
          presence_penalty: modelConfig.presence_penalty,
          frequency_penalty: modelConfig.frequency_penalty,
          top_p: modelConfig.top_p,
        };
      }
    }

    const shouldStream = !isImageGeneration && !!effectiveStream;
    if (!isImageGeneration) options.onController?.(controller);

    try {
      let chatPath = "";
      if (modelConfig.providerName === ServiceProvider.Azure) {
        // find model, and get displayName as deployName
        const { models: configModels, customModels: configCustomModels } =
          useAppConfig.getState();
        const {
          defaultModel,
          customModels: accessCustomModels,
          useCustomConfig,
        } = useAccessStore.getState();
        const models = collectModelsWithDefaultModel(
          configModels,
          [configCustomModels, accessCustomModels].join(","),
          defaultModel,
        );
        const model = models.find(
          (model) =>
            model.name === modelConfig.model &&
            model?.provider?.providerName === ServiceProvider.Azure,
        );
        chatPath = this.path(
          (isImageGeneration ? Azure.ImagePath : Azure.ChatPath)(
            (model?.displayName ?? model?.name) as string,
            useCustomConfig ? useAccessStore.getState().azureApiVersion : "",
          ),
        );
      } else {
        chatPath = this.path(
          isImageGeneration
            ? requestPayload instanceof FormData
              ? OpenaiPath.ImageEditPath
              : OpenaiPath.ImagePath
            : OpenaiPath.ResponsesPath,
        );
      }
      if (shouldStream) {
        if (useResponses) {
          const headers = await getHeadersAsync(
            false,
            modelConfig.providerName,
          );
          await runOpenAIResponsesToolLoop({
            initialPayload: requestPayload as ResponsesRequestPayload,
            continuation: preparedResponses?.continuation,
            priorInputTokens: preparedResponses?.priorInputTokens,
            reasoningTokenCounts: preparedResponses?.reasoningTokenCounts,
            contextBudget: options.openaiContextBudget,
            executors: responsesFunctionExecutors,
            controller,
            sendRound: (payload) =>
              sendOpenAIResponsesSseRound({
                url: chatPath,
                headers,
                payload,
                controller,
                timeoutMs: OPENAI_RESPONSE_ROUND_TIMEOUT_MS,
                onUpdate: options.onUpdate,
              }),
            callbacks: options,
            timeoutMs: OPENAI_RESPONSES_TIMEOUT_MS,
          });
          return;
        }

        let index = -1;
        let isInThinking = false;
        let hasResponsesOutput = false;
        // 获取所有插件工具
        const [allTools, funcs] =
          options.allowTools === true
            ? usePluginStore.getState().getAsTools(options.pluginIds ?? [])
            : [[], {}];

        const webAccessState = useResponses
          ? supportsOpenAIResponsesWebSearch({
              model: modelConfig.model,
              providerName: modelConfig.providerName || ServiceProvider.OpenAI,
            })
            ? "Auto"
            : "Unsupported"
          : options.pluginIds?.includes("googleSearch")
          ? "Enabled"
          : "Disabled";

        // 添加联网状态日志
        console.log("[Chat] Web Access:", webAccessState);

        // 特殊处理gemini模型的联网功能
        // 如果是gemini-2.0-flash-exp且用户选择了googleSearch，使用特定的tools
        // 否则使用常规插件tools
        const useGoogleSearch =
          options.allowTools === true &&
          options.pluginIds?.includes("googleSearch");
        const isGeminiFlash = modelConfig.model === "gemini-2.0-flash-exp";

        const tools = useResponses
          ? []
          : isGeminiFlash && useGoogleSearch
          ? [
              {
                type: "function",
                function: {
                  name: "googleSearch",
                },
              },
            ]
          : Array.isArray(allTools)
          ? allTools
          : [];

        stream(
          chatPath,
          {
            ...requestPayload,
            ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
          },
          await getHeadersAsync(false, modelConfig.providerName),
          Array.isArray(tools) ? tools : [],
          funcs,
          controller,
          // parseSSE
          (text: string, runTools: ChatMessageTool[]) => {
            // console.log("parseSSE", text, runTools);
            const json = JSON.parse(text);
            const choices = json.choices as Array<{
              delta: {
                content: string | undefined;
                tool_calls: ChatMessageTool[];
                reasoning_content: string | undefined;
              };
            }>;
            const tool_calls = choices[0]?.delta?.tool_calls;
            if (tool_calls?.length > 0) {
              const id = tool_calls[0]?.id;
              let args = tool_calls[0]?.function?.arguments;
              // @ts-ignore
              if (!(args.length > 0)) {
                args = "";
              }
              if (id) {
                index += 1;
                runTools.push({
                  id,
                  type: tool_calls[0]?.type,
                  function: {
                    name: tool_calls[0]?.function?.name as string,
                    arguments: args,
                  },
                });
              } else {
                // @ts-ignore
                runTools[index]["function"]["arguments"] += args;
              }
            }
            const reasoning = choices[0]?.delta?.reasoning_content;
            const content = choices[0]?.delta?.content;

            if (reasoning && reasoning.length > 0) {
              if (!isInThinking) {
                isInThinking = true;
                return "<think>\n" + reasoning;
              } else {
                return reasoning;
              }
            }

            if (content && content.length > 0) {
              if (isInThinking) {
                isInThinking = false;
                return "\n</think>\n\n" + content;
              } else {
                return content;
              }
            }
            return choices[0]?.delta?.content;
          },
          // processToolMessage, include tool_calls message and tool call results
          (
            requestPayload: AzureChatRequestPayload,
            toolCallMessage: any,
            toolCallResult: any[],
          ) => {
            // reset index value
            index = -1;
            // @ts-ignore
            requestPayload?.messages?.splice(
              // @ts-ignore
              requestPayload?.messages?.length,
              0,
              toolCallMessage,
              ...toolCallResult,
            );
          },
          options,
          REQUEST_TIMEOUT_MS,
        );
      } else {
        const multipartPayload =
          requestPayload instanceof FormData ? requestPayload : undefined;
        const isMultipartRequest = !!multipartPayload;
        const imageOutputFormat = normalizeOpenAIImageOutputFormat(
          multipartPayload
            ? multipartPayload.get("output_format")
            : "output_format" in requestPayload
            ? requestPayload.output_format
            : undefined,
        );
        const estimatedInput = preparedResponses
          ? assertOpenAIContextBudget(
              preparedResponses.payload,
              options.openaiContextBudget,
              preparedResponses.priorInputTokens,
              preparedResponses.reasoningTokenCounts,
            )
          : 0;
        const chatPayload: RequestInit = {
          method: "POST",
          body: preparedResponses
            ? await serializeOpenAIResponsesBody(
                preparedResponses.payload,
                controller,
                chatPath,
              )
            : multipartPayload ?? JSON.stringify(requestPayload),
          signal: controller.signal,
          headers: await getHeadersAsync(
            isMultipartRequest,
            modelConfig.providerName,
          ),
        };

        if (isImageGeneration) {
          options.onUpdate?.(
            getOpenAIImageGenerationProgressContent({
              model: modelConfig.model,
              phase: "generating",
              copy: Locale.Chat.ImageGeneration.Progress,
            }),
            "",
          );
        }

        const requestTimeoutMs = useResponses
          ? OPENAI_RESPONSE_ROUND_TIMEOUT_MS
          : isImageGeneration
          ? OPENAI_IMAGE_REQUEST_TIMEOUT_MS
          : REQUEST_TIMEOUT_MS;
        const { response: res, body: responseBody } =
          await withAbortTimeoutResponse({
            controller,
            timeoutMs: requestTimeoutMs,
            onTimeout: isImageGeneration
              ? () => abortOpenAIImageRequest(controller, requestTimeoutMs)
              : undefined,
            operation: () => {
              if (
                options.imageRequest?.isCurrent &&
                !options.imageRequest.isCurrent()
              ) {
                controller.abort();
                throw new DOMException("Cancelled", "AbortError");
              }
              return fetch(chatPath, chatPayload);
            },
            consume: async (response) =>
              isImageGeneration
                ? parseOpenAIImageResponsePayload({
                    status: response.status,
                    bodyText: await response.text(),
                  })
                : readResponsePayload(response),
          });
        const parsedResponseBody = responseBody as any;
        const resJson = isImageGeneration
          ? parsedResponseBody
          : parsedResponseBody.payload;
        if (isImageGeneration && res.status === 413)
          throw new Error(
            imageCopy(
              "图片大小超过服务限制。请缩小图片或减少参考图后重试。",
              "Images exceed the server limit. Resize them or use fewer references.",
            ),
          );
        if (isImageGeneration && (!res.ok || resJson?.error)) {
          throw new Error(
            getOpenAIImageErrorMessage({
              status: res.status,
              payload: resJson,
              accessRestrictedMessage: Locale.Error.AccessRestricted,
            }),
          );
        }
        if (
          isImageGeneration &&
          (!Array.isArray(resJson?.data) ||
            (!resJson.data[0]?.url && !resJson.data[0]?.b64_json))
        ) {
          throw new Error(Locale.Error.RequestFailed());
        }
        if (
          !isImageGeneration &&
          (!res.ok ||
            !parsedResponseBody.isJson ||
            hasUpstreamErrorPayload(resJson))
        ) {
          if (useResponses && resJson?.code === "upstream_timeout")
            throw new Error(Locale.Error.OpenAIResponseTimeout);
          if (useResponses && resJson?.code === "request_too_large")
            throw new Error(Locale.Error.OpenAIRequestTooLarge);
          const errorPayload = resJson ?? {
            message: parsedResponseBody.text as string,
          };
          const accessRestrictedMessage = getAccessRestrictedPublicErrorMessage(
            {
              response: res,
              payload: errorPayload,
              message: Locale.Error.AccessRestricted,
            },
          );
          throw new Error(
            accessRestrictedMessage ??
              getPublicUpstreamErrorMessage({
                fallback: Locale.Error.RequestFailed(
                  res.ok ? undefined : res.status,
                ),
                payload: errorPayload,
                headers: res.headers,
              }),
          );
        }
        if (
          useResponses &&
          ["incomplete", "failed", "cancelled"].includes(resJson?.status)
        ) {
          throw new Error(
            getPublicUpstreamErrorMessage({
              fallback: Locale.Error.RequestFailed(),
              detail: resJson?.incomplete_details?.reason,
              headers: res.headers,
            }),
          );
        }
        if (isImageGeneration) {
          options.onUpdate?.(
            getOpenAIImageGenerationProgressContent({
              model: modelConfig.model,
              phase: "saving",
              copy: Locale.Chat.ImageGeneration.Progress,
            }),
            "",
          );
        }
        let preview: string | undefined;
        const message = await this.extractMessage(resJson, {
          onThumbnail: isImageGeneration
            ? (src) => {
                preview = src;
              }
            : undefined,
          imageContentType:
            isImageGeneration && imageOutputFormat
              ? getOpenAIImageOutputContentType(imageOutputFormat)
              : undefined,
        });
        if (
          !isImageGeneration &&
          (typeof message !== "string" || !message.trim())
        ) {
          throw new Error(Locale.Error.RequestFailed());
        }
        if (isImageGeneration && controller.signal.aborted)
          throw (
            controller.signal.reason ??
            new DOMException("Aborted", "AbortError")
          );
        let metadata: OpenAIResponsesTraceMetadata | undefined = preview
          ? { imageThumbnail: preview }
          : undefined;
        if (useResponses) {
          metadata = {
            openaiResponseId:
              typeof resJson?.id === "string" ? resJson.id : undefined,
            openaiResponseStored: storeResponses,
            openaiResponsesOutput: Array.isArray(resJson?.output)
              ? resJson.output
              : undefined,
          };
          if (preparedResponses?.continuation) {
            const reasoningTokenCounts = measureOpenAIReasoningTokens(
              metadata.openaiResponsesOutput ?? [],
              resJson?.usage,
            );
            const contextTokens =
              getResponseContextTokens(resJson?.usage) ??
              (estimatedInput
                ? estimatedInput +
                  estimateOpenAIContextTokens(
                    resJson?.output ?? message,
                    reasoningTokenCounts,
                  )
                : undefined);
            metadata.openaiContinuation = finishOpenAIContinuation(
              preparedResponses.continuation,
              message,
              metadata,
              contextTokens,
              reasoningTokenCounts,
            );
          }
        }
        options.onFinish(message, res, metadata);
      }
    } catch (e) {
      console.error("[OpenAI] chat request failed");
      options.onError?.(presentOpenAIRequestError(e as Error));
    }
  }
  async usage() {
    const formatDate = (d: Date) =>
      `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, "0")}-${d
        .getDate()
        .toString()
        .padStart(2, "0")}`;
    const ONE_DAY = 1 * 24 * 60 * 60 * 1000;
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startDate = formatDate(startOfMonth);
    const endDate = formatDate(new Date(Date.now() + ONE_DAY));

    const [used, subs] = await Promise.all([
      fetch(
        this.path(
          `${OpenaiPath.UsagePath}?start_date=${startDate}&end_date=${endDate}`,
        ),
        {
          method: "GET",
          headers: await getHeadersAsync(),
        },
      ),
      fetch(this.path(OpenaiPath.SubsPath), {
        method: "GET",
        headers: await getHeadersAsync(),
      }),
    ]);

    if (used.status === 401) {
      throw new Error(Locale.Error.Unauthorized);
    }

    if (!used.ok || !subs.ok) {
      throw new Error("Failed to query usage from openai");
    }

    const response = (await used.json()) as {
      total_usage?: number;
      error?: {
        type: string;
        message: string;
      };
    };

    const total = (await subs.json()) as {
      hard_limit_usd?: number;
    };

    if (response.error && response.error.type) {
      throw Error(response.error.message);
    }

    if (response.total_usage) {
      response.total_usage = Math.round(response.total_usage) / 100;
    }

    if (total.hard_limit_usd) {
      total.hard_limit_usd = Math.round(total.hard_limit_usd * 100) / 100;
    }

    return {
      used: response.total_usage,
      total: total.hard_limit_usd,
    } as LLMUsage;
  }

  async models(): Promise<LLMModel[]> {
    if (this.disableListModels) {
      return DEFAULT_MODELS.slice();
    }

    const res = await fetch(this.path(OpenaiPath.ListModelPath), {
      method: "GET",
      headers: {
        ...(await getHeadersAsync()),
      },
    });

    const resJson = (await res.json()) as OpenAIListModelResponse;
    const chatModels = resJson.data?.filter(
      (m) => m.id.startsWith("gpt-") || m.id.startsWith("chatgpt-"),
    );
    if (!chatModels) {
      return [];
    }

    //由于目前 OpenAI 的 disableListModels 默认为 true，所以当前实际不会运行到这场
    let seq = 1000; //同 Constant.ts 中的排序保持一致
    return chatModels.map((m) => ({
      name: m.id,
      available: true,
      sorted: seq++,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
        sorted: 1,
      },
    }));
  }
}
