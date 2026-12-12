import { getServerSideConfig } from "./server";
import { DEFAULT_INPUT_TEMPLATE, ServiceProvider } from "../constant";
import {
  clampOpenAIResponsesMaxOutputTokens,
  getConfiguredOpenAIResponsesReasoningEffort,
  getConfiguredOpenAIResponsesReasoningEfforts,
  resolveOpenAIConfig,
  getMaxOutputTokensForReasoningEffort,
  normalizeOpenAIResponsesReasoningEffort,
  normalizeReasoningEffortModelKey,
  OPENAI_RESPONSES_REASONING_EFFORTS,
  OPENAI_RESPONSES_DEFAULT_MODEL,
  parseOpenAIResponsesReasoningEffortAllowlist,
  resolveOpenAIResponsesReasoningEffortDefault,
  type OpenAIResponsesReasoningEffort,
} from "../utils/openai-responses";
import {
  deriveAllowedModels,
  hashPublicConfig,
  PUBLIC_APP_CONFIG_SCHEMA_VERSION,
  resolveAllowedModelRef,
  resolveLockedFields,
  splitModelRef,
  type PublicAppConfig,
} from "../utils/public-app-config";
import { parseUpdateAnnouncementJson } from "../utils/update-announcement";

export function publicConfigHeaders() {
  return {
    "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
    Pragma: "no-cache",
    Expires: "0",
  };
}

// The allowed catalogue can replace DEFAULT_MODEL. Both the UI and the
// GPT-5.6 proxy need the scalar effort of that effective default model.
export function resolvePublicModelDefaults(
  serverConfig: ReturnType<typeof getServerSideConfig>,
) {
  const allowedModels = deriveAllowedModels({
    webuiAllowedModels: serverConfig.webuiAllowedModels,
    customModels: serverConfig.customModels || process.env.CUSTOM_MODELS || "",
  });
  const [requestedModel, requestedProviderName] = splitModelRef(
    serverConfig.defaultModel || `${OPENAI_RESPONSES_DEFAULT_MODEL}@OpenAI`,
  );
  const forcedModelRef = resolveAllowedModelRef({
    model: requestedModel,
    providerName: requestedProviderName || ServiceProvider.OpenAI,
    allowedModels,
    fallbackModelRef: `${OPENAI_RESPONSES_DEFAULT_MODEL}@OpenAI`,
  });
  const [model, providerName] = splitModelRef(forcedModelRef);
  // The server scalar already includes the requested model's fallback.
  // Explicit scalar and per-model choices are both in the defaults map.
  const sameTarget =
    model === requestedModel && providerName === requestedProviderName;
  const reasoningEffort: OpenAIResponsesReasoningEffort =
    resolveOpenAIResponsesReasoningEffortDefault({
      model,
      providerName,
      defaults: serverConfig.openaiReasoningEffortDefaults,
    }) ??
    normalizeOpenAIResponsesReasoningEffort(
      sameTarget ? serverConfig.openaiReasoningEffort : undefined,
      model,
    );
  return {
    allowedModels,
    model,
    providerName,
    reasoningEffort,
    legacyDefaultModel:
      sameTarget && serverConfig.defaultModel
        ? serverConfig.defaultModel
        : forcedModelRef,
  };
}

export function buildPublicAppConfig(now = new Date()): PublicAppConfig {
  const serverConfig = getServerSideConfig();
  const updateAnnouncementInput = parseUpdateAnnouncementJson(
    process.env.WEBUI_ANNOUNCEMENT_JSON,
    now,
  );
  const updateAnnouncement = updateAnnouncementInput
    ? {
        ...updateAnnouncementInput,
        hash: hashPublicConfig(updateAnnouncementInput),
      }
    : undefined;
  const {
    allowedModels,
    model,
    providerName,
    reasoningEffort,
    legacyDefaultModel,
  } = resolvePublicModelDefaults(serverConfig);
  // Report disagreements without exposing private model aliases or URLs.
  if (
    serverConfig.webuiAllowedModels?.trim() &&
    serverConfig.customModels?.trim()
  ) {
    const catalogue = deriveAllowedModels({
      customModels: serverConfig.customModels,
    });
    const unavailable = allowedModels.filter((ref) => !catalogue.includes(ref));
    const hidden = catalogue.filter((ref) => !allowedModels.includes(ref));
    if (unavailable.length || hidden.length)
      console.warn("[Config] WEBUI_ALLOWED_MODELS and CUSTOM_MODELS differ", {
        unavailable: unavailable.length,
        hidden: hidden.length,
      });
  }
  const lockedFields = resolveLockedFields({
    webuiLockedFields: serverConfig.webuiLockedFields,
    hasForcedMaxOutputTokens:
      typeof serverConfig.openaiMaxOutputTokens === "number",
  });
  const configuredReasoningContext = serverConfig.openaiReasoningContext;
  const configuredReasoningMode = serverConfig.openaiReasoningMode;
  const { context: reasoningContext, mode: reasoningMode } =
    resolveOpenAIConfig({
      model,
      providerName,
      reasoningMode: configuredReasoningMode,
      reasoningContext: configuredReasoningContext,
    });
  const configuredReasoningEfforts =
    parseOpenAIResponsesReasoningEffortAllowlist(
      serverConfig.webuiAllowedReasoningEfforts,
    );
  const configuredDefaultModelEfforts =
    getConfiguredOpenAIResponsesReasoningEfforts(
      model,
      configuredReasoningEfforts,
    );
  if (
    configuredReasoningEfforts &&
    configuredDefaultModelEfforts &&
    !configuredDefaultModelEfforts.some((effort) => effort === reasoningEffort)
  ) {
    const defaultModelKey = normalizeReasoningEffortModelKey(model);
    const mergedEfforts = OPENAI_RESPONSES_REASONING_EFFORTS.filter(
      (effort) =>
        effort === reasoningEffort ||
        configuredDefaultModelEfforts.some(
          (configuredEffort) => configuredEffort === effort,
        ),
    );
    if (defaultModelKey) {
      configuredReasoningEfforts.models[defaultModelKey] = mergedEfforts;
    }
  }
  if (
    configuredReasoningEfforts &&
    serverConfig.openaiReasoningEffortDefaults
  ) {
    const configuredDefault =
      serverConfig.openaiReasoningEffortDefaults.default;
    if (configuredDefault && configuredReasoningEfforts.default) {
      configuredReasoningEfforts.default =
        OPENAI_RESPONSES_REASONING_EFFORTS.filter(
          (effort) =>
            effort === configuredDefault ||
            configuredReasoningEfforts.default?.includes(effort),
        );
    }

    for (const modelKey of Object.keys(
      serverConfig.openaiReasoningEffortDefaults.models,
    )) {
      const hasExplicitModelAllowlist = Object.prototype.hasOwnProperty.call(
        configuredReasoningEfforts.models,
        modelKey,
      );
      if (!hasExplicitModelAllowlist && !configuredReasoningEfforts.default) {
        continue;
      }
      const modelDefault = getConfiguredOpenAIResponsesReasoningEffort(
        modelKey,
        serverConfig.openaiReasoningEffortDefaults,
      );
      const configuredModelEfforts =
        getConfiguredOpenAIResponsesReasoningEfforts(
          modelKey,
          configuredReasoningEfforts,
        )!;
      configuredReasoningEfforts.models[modelKey] =
        OPENAI_RESPONSES_REASONING_EFFORTS.filter(
          (effort) =>
            effort === modelDefault || configuredModelEfforts.includes(effort),
        );
    }
  }
  const effectiveMaxOutputTokens =
    typeof serverConfig.openaiMaxOutputTokens === "number"
      ? clampOpenAIResponsesMaxOutputTokens(
          serverConfig.openaiMaxOutputTokens,
          model,
        )
      : undefined;
  const defaultMaxOutputTokens =
    typeof effectiveMaxOutputTokens === "number"
      ? effectiveMaxOutputTokens
      : getMaxOutputTokensForReasoningEffort(reasoningEffort);

  const hashInput = {
    schemaVersion: PUBLIC_APP_CONFIG_SCHEMA_VERSION,
    defaults: {
      model,
      providerName,
      temperature: serverConfig.defaultTemperature,
      max_output_tokens: defaultMaxOutputTokens,
      reasoningEffort,
      reasoningMode,
      reasoningContext,
      inputImageDetail: serverConfig.openaiInputImageDetail,
      promptCacheMode: serverConfig.openaiPromptCacheMode,
      promptCacheKey: serverConfig.openaiPromptCacheKey ?? "",
      reasoningSummary: "auto" as const,
      textVerbosity: serverConfig.openaiTextVerbosity,
      truncation: "disabled" as const,
      store: serverConfig.openaiStoreResponses,
      stream: true,
      historyMessageCount: 4,
      contextBudgetTokens: serverConfig.openaiContextBudgetTokens,
      customInstructions: serverConfig.defaultCustomInstructions,
      compressMessageLengthThreshold:
        serverConfig.openaiCompressMessageLengthThreshold,
      sendMemory: true,
      enableInjectSystemPrompts: true,
      template: process.env.DEFAULT_INPUT_TEMPLATE || DEFAULT_INPUT_TEMPLATE,
    },
    forced: {
      model,
      providerName,
      baseUrlLocked: lockedFields.includes("baseUrl"),
      apiKeyLocked: lockedFields.includes("apiKey"),
      temperature: serverConfig.defaultTemperature,
      ...(lockedFields.includes("reasoningEffort") ? { reasoningEffort } : {}),
      ...(lockedFields.includes("reasoningMode") ? { reasoningMode } : {}),
      ...(lockedFields.includes("reasoningContext")
        ? { reasoningContext }
        : {}),
      ...(lockedFields.includes("inputImageDetail")
        ? { inputImageDetail: serverConfig.openaiInputImageDetail }
        : {}),
      ...(lockedFields.includes("promptCacheMode")
        ? { promptCacheMode: serverConfig.openaiPromptCacheMode }
        : {}),
      ...(lockedFields.includes("promptCacheKey")
        ? { promptCacheKey: serverConfig.openaiPromptCacheKey ?? "" }
        : {}),
      textVerbosity: serverConfig.openaiTextVerbosity,
      ...(typeof effectiveMaxOutputTokens === "number"
        ? { max_output_tokens: effectiveMaxOutputTokens }
        : {}),
    },
    allowedModels,
    reasoningEffortAllowlist: configuredReasoningEfforts,
    reasoningEffortDefaults: serverConfig.openaiReasoningEffortDefaults,
    configuredReasoningContext,
    configuredReasoningMode,
    openaiDisabledFeatures: serverConfig.openaiDisabledFeatures,
    lockedFields,
    serverFlags: {
      enableMcp: serverConfig.enableMcp,
      needCode: serverConfig.needCode,
      hideUserApiKey: serverConfig.hideUserApiKey,
      hideBalanceQuery: serverConfig.hideBalanceQuery,
      disableFastLink: serverConfig.disableFastLink,
      disableGPT4: serverConfig.disableGPT4,
      apiKeyConfigured: !!process.env.OPENAI_API_KEY,
      accessCodeRequired: serverConfig.needCode,
    },
    legacy: {
      customModels:
        serverConfig.customModels || process.env.CUSTOM_MODELS || "",
      defaultModel: legacyDefaultModel,
      defaultTemperature: serverConfig.defaultTemperature,
      openaiReasoningEffort: reasoningEffort,
      openaiMaxOutputTokens: effectiveMaxOutputTokens,
      openaiTextVerbosity: serverConfig.openaiTextVerbosity,
      compressMessageLengthThreshold:
        serverConfig.openaiCompressMessageLengthThreshold,
    },
  };
  const configHash = hashPublicConfig(hashInput);

  return {
    configVersion: serverConfig.webuiConfigVersion || configHash,
    configHash,
    updateAnnouncement,
    deploymentId:
      process.env.VERCEL_DEPLOYMENT_ID ||
      process.env.VERCEL_URL ||
      process.env.VERCEL_GIT_COMMIT_SHA,
    updatedAt: now.toISOString(),
    ...hashInput,
  };
}
