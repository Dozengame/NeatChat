import { ServiceProvider } from "../constant";
import type { ModelConfig } from "../store/config";
import { isOpenAIImageGenerationModelConfig } from "./openai-image";
import {
  resolveOpenAIConfig,
  isGpt6Model,
  isOpenAIResponsesReasoningModelConfig,
  OPENAI_RESPONSES_DEFAULT_MODEL,
  resolveOpenAIResponsesReasoningEffortDefault,
} from "./openai-responses";
import {
  normalizeModelRef,
  resolveAllowedModelRef,
  splitModelRef,
  type PublicAppConfig,
} from "./public-app-config";

export type SummaryRequestConfig = {
  model: string;
  providerName: string;
  reasoningEffort: ModelConfig["reasoningEffort"] | undefined;
  max_output_tokens: number | undefined;
  reasoningMode?: ModelConfig["reasoningMode"];
  reasoningContext?: ModelConfig["reasoningContext"];
  source: "summary_override" | "server_default" | "fallback";
  followsDefault: boolean;
  defaultModelRef: string;
};

type SummaryResolverModelConfig = Pick<
  ModelConfig,
  | "model"
  | "providerName"
  | "compressModel"
  | "compressProviderName"
  | "reasoningMode"
  | "reasoningContext"
  | "reasoningEffort"
  | "max_output_tokens"
>;

function modelRef(model?: string, providerName?: string) {
  if (!model?.trim()) return undefined;
  const ref = normalizeModelRef(
    providerName ? `${model}@${providerName}` : model,
  );
  const [resolvedModel, resolvedProviderName] = splitModelRef(ref);
  return isOpenAIImageGenerationModelConfig({
    model: resolvedModel,
    providerName: resolvedProviderName,
  })
    ? undefined
    : ref;
}

export function resolveSummaryRequestConfig(params: {
  targetModelConfig: SummaryResolverModelConfig;
  fallbackModelConfig: SummaryResolverModelConfig;
  publicConfig?: PublicAppConfig;
  availableModelRefs?: ReadonlySet<string> | readonly string[];
}): SummaryRequestConfig {
  const {
    targetModelConfig,
    fallbackModelConfig,
    publicConfig,
    availableModelRefs,
  } = params;
  const allowedModels = (publicConfig?.allowedModels ?? []).filter(
    (ref) => modelRef(ref) !== undefined,
  );
  const availableModels =
    availableModelRefs === undefined
      ? undefined
      : availableModelRefs instanceof Set
      ? availableModelRefs
      : new Set(availableModelRefs);
  const fallbackRef =
    resolveAllowedModelRef({
      model: modelRef(
        fallbackModelConfig.model,
        fallbackModelConfig.providerName,
      ),
      allowedModels,
    }) ??
    modelRef(fallbackModelConfig.model, fallbackModelConfig.providerName) ??
    `${OPENAI_RESPONSES_DEFAULT_MODEL}@OpenAI`;
  const configuredDefaultRef = resolveAllowedModelRef({
    model: modelRef(
      publicConfig?.forced.model ?? publicConfig?.defaults.model,
      publicConfig?.forced.providerName ?? publicConfig?.defaults.providerName,
    ),
    allowedModels,
    fallbackModelRef: fallbackRef,
  });
  const defaultModelRef = configuredDefaultRef ?? fallbackRef;
  const modelSelectionLocked =
    publicConfig?.lockedFields.includes("model") ||
    publicConfig?.lockedFields.includes("providerName");
  const hasSummaryOverride =
    !modelSelectionLocked &&
    !!targetModelConfig.compressModel?.trim() &&
    !!targetModelConfig.compressProviderName?.trim();
  const summaryOverrideRef = hasSummaryOverride
    ? modelRef(
        targetModelConfig.compressModel,
        targetModelConfig.compressProviderName,
      )
    : undefined;
  const summaryOverrideAvailable =
    !!summaryOverrideRef &&
    (availableModels === undefined || availableModels.has(summaryOverrideRef));
  const requestedRef = summaryOverrideAvailable
    ? summaryOverrideRef
    : defaultModelRef;
  const effectiveRef =
    resolveAllowedModelRef({
      model: requestedRef,
      allowedModels,
      fallbackModelRef: defaultModelRef,
    }) ?? defaultModelRef;
  const [resolvedModel, resolvedProviderName] = splitModelRef(effectiveRef);
  const model = resolvedModel ?? OPENAI_RESPONSES_DEFAULT_MODEL;
  const providerName =
    resolvedProviderName ??
    fallbackModelConfig.providerName ??
    ServiceProvider.OpenAI;
  const overrideWasApplied =
    hasSummaryOverride &&
    summaryOverrideAvailable &&
    requestedRef === effectiveRef;
  const supportsReasoning = isOpenAIResponsesReasoningModelConfig({
    model,
    providerName,
  });

  let reasoningEffort: ModelConfig["reasoningEffort"] | undefined;
  let reasoningMode = targetModelConfig.reasoningMode;
  let reasoningContext = targetModelConfig.reasoningContext;
  let maxOutputTokens = publicConfig?.forced.max_output_tokens;
  if (supportsReasoning) {
    const configuredEffort = resolveOpenAIResponsesReasoningEffortDefault({
      model,
      providerName,
      defaults: publicConfig?.reasoningEffortDefaults,
    });
    const lockedEffort = publicConfig?.lockedFields.includes("reasoningEffort")
      ? publicConfig.forced.reasoningEffort
      : undefined;
    const isEffectiveDefault = effectiveRef === defaultModelRef;
    const scalarDefault = isEffectiveDefault
      ? publicConfig?.forced.reasoningEffort ??
        publicConfig?.defaults.reasoningEffort
      : undefined;
    const resolved = resolveOpenAIConfig({
      model,
      providerName,
      reasoningEffort: isGpt6Model(model)
        ? configuredEffort ?? scalarDefault
        : lockedEffort ?? configuredEffort ?? scalarDefault,
      max_output_tokens: maxOutputTokens,
      reasoningContext:
        publicConfig?.configuredReasoningContext ??
        publicConfig?.forced.reasoningContext ??
        reasoningContext,
      reasoningMode:
        publicConfig?.configuredReasoningMode ??
        publicConfig?.forced.reasoningMode ??
        reasoningMode,
    });
    reasoningEffort = resolved.effort;
    maxOutputTokens = resolved.maxOutputTokens;
    if (resolved.caps) {
      reasoningContext = resolved.context;
      reasoningMode = resolved.mode;
    }
  } else if (typeof maxOutputTokens !== "number") {
    maxOutputTokens = overrideWasApplied
      ? targetModelConfig.max_output_tokens
      : fallbackModelConfig.max_output_tokens;
  }

  return {
    model,
    providerName,
    reasoningEffort,
    reasoningMode,
    reasoningContext,
    max_output_tokens: maxOutputTokens,
    source: overrideWasApplied
      ? "summary_override"
      : publicConfig
      ? "server_default"
      : "fallback",
    followsDefault: !overrideWasApplied,
    defaultModelRef,
  };
}
