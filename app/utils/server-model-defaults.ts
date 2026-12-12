import type { ModelConfig } from "../store/config";
import { DEFAULT_CONTEXT_BUDGET_TOKENS } from "./context-budget";
import {
  resolveAllowedModelRef,
  splitModelRef,
  type PublicAppConfig,
  type ModelConfigMeta,
} from "./public-app-config";
import { DEFAULT_MODELS, ServiceProvider } from "../constant";
import { getModelProvider } from "./model";
import {
  applyConfiguredOpenAIResponsesReasoningEffortDefault,
  applyOpenAIResponsesModelConstraints,
  isOpenAIResponsesAdvancedModelConfig,
  getMaxOutputTokensForReasoningEffort,
  isOpenAIResponsesReasoningEffort,
  isOpenAIResponsesReasoningModelConfig,
  normalizeOpenAIResponsesReasoningEffort,
  OpenAIChatReasoningEffort,
  OPENAI_RESPONSES_DEFAULT_MODEL,
  resolveOpenAIResponsesReasoningEffortDefault,
} from "./openai-responses";

export type ServerModelDefaults = {
  defaultModel?: string;
  defaultTemperature?: number;
  openaiReasoningEffort?: string;
  openaiMaxOutputTokens?: number;
};

function limitTemperature(value: number) {
  if (Number.isNaN(value)) {
    return undefined;
  }

  return Math.min(2, Math.max(0, value));
}

export function resolveServerModelConfig(config: ServerModelDefaults) {
  const modelConfig: {
    model?: string;
    providerName?: ServiceProvider;
    temperature?: number;
    reasoningEffort?: OpenAIChatReasoningEffort;
    max_output_tokens?: number;
  } = {};

  if (config.defaultModel) {
    const [model, providerName] = getModelProvider(config.defaultModel);
    const modelProvider =
      providerName ??
      DEFAULT_MODELS.find((item) => item.name === model)?.provider
        ?.providerName ??
      ServiceProvider.OpenAI;

    modelConfig.model = model;
    modelConfig.providerName = modelProvider as ServiceProvider;
  }

  if (typeof config.defaultTemperature === "number") {
    modelConfig.temperature = limitTemperature(config.defaultTemperature);
  }

  const reasoningEffort = config.openaiReasoningEffort as
    | OpenAIChatReasoningEffort
    | undefined;

  if (
    isOpenAIResponsesReasoningEffort(reasoningEffort) &&
    isOpenAIResponsesReasoningModelConfig({
      model: modelConfig.model,
      providerName: modelConfig.providerName,
    })
  ) {
    const normalizedReasoningEffort = normalizeOpenAIResponsesReasoningEffort(
      reasoningEffort,
      modelConfig.model,
    );
    modelConfig.reasoningEffort = normalizedReasoningEffort;
    modelConfig.max_output_tokens =
      typeof config.openaiMaxOutputTokens === "number"
        ? config.openaiMaxOutputTokens
        : getMaxOutputTokensForReasoningEffort(normalizedReasoningEffort);
  }

  return modelConfig;
}

export const MODEL_CONFIG_FIELDS = [
  "model",
  "providerName",
  "temperature",
  "max_output_tokens",
  "reasoningEffort",
  "reasoningMode",
  "reasoningContext",
  "inputImageDetail",
  "promptCacheMode",
  "promptCacheKey",
  "textVerbosity",
  "compressMessageLengthThreshold",
  "historyMode",
  "historyMessageCount",
  "contextBudgetTokens",
  "sendMemory",
  "enableInjectSystemPrompts",
  "template",
  "store",
] as const;

export function getServerModelConfig(publicConfig: PublicAppConfig) {
  const modelRef = resolveAllowedModelRef({
    model: publicConfig.forced.model ?? publicConfig.defaults.model,
    providerName:
      publicConfig.forced.providerName ?? publicConfig.defaults.providerName,
    allowedModels: publicConfig.allowedModels,
    fallbackModelRef: `${OPENAI_RESPONSES_DEFAULT_MODEL}@OpenAI`,
  });
  const [model, providerName] = splitModelRef(modelRef);
  const configuredReasoningEffort =
    resolveOpenAIResponsesReasoningEffortDefault({
      model,
      providerName,
      defaults: publicConfig.reasoningEffortDefaults,
    }) ??
    publicConfig.forced.reasoningEffort ??
    publicConfig.defaults.reasoningEffort;
  const configuredMaxOutputTokens =
    publicConfig.forced.max_output_tokens ??
    (publicConfig.reasoningEffortDefaults && configuredReasoningEffort
      ? getMaxOutputTokensForReasoningEffort(configuredReasoningEffort)
      : publicConfig.defaults.max_output_tokens);

  return {
    model,
    providerName,
    temperature:
      publicConfig.forced.temperature ?? publicConfig.defaults.temperature,
    max_output_tokens: configuredMaxOutputTokens,
    reasoningEffort: configuredReasoningEffort,
    reasoningMode:
      publicConfig.forced.reasoningMode ?? publicConfig.defaults.reasoningMode,
    reasoningContext:
      publicConfig.forced.reasoningContext ??
      publicConfig.defaults.reasoningContext,
    inputImageDetail:
      publicConfig.forced.inputImageDetail ??
      publicConfig.defaults.inputImageDetail,
    promptCacheMode:
      publicConfig.forced.promptCacheMode ??
      publicConfig.defaults.promptCacheMode,
    promptCacheKey:
      publicConfig.forced.promptCacheKey ??
      publicConfig.defaults.promptCacheKey,
    textVerbosity:
      publicConfig.forced.textVerbosity ?? publicConfig.defaults.textVerbosity,
    compressMessageLengthThreshold:
      publicConfig.defaults.compressMessageLengthThreshold,
    historyMessageCount: publicConfig.defaults.historyMessageCount ?? 4,
    contextBudgetTokens:
      publicConfig.defaults.contextBudgetTokens ??
      DEFAULT_CONTEXT_BUDGET_TOKENS,
    sendMemory: publicConfig.defaults.sendMemory,
    enableInjectSystemPrompts: publicConfig.defaults.enableInjectSystemPrompts,
    template: publicConfig.defaults.template,
    store: publicConfig.defaults.store ?? false,
  } as Partial<ModelConfig>;
}

export function reconcileModelConfig(
  config: ModelConfig,
  meta: ModelConfigMeta,
  deployment: PublicAppConfig,
) {
  if (isOpenAIResponsesAdvancedModelConfig(config)) {
    // Re-evaluate raw deployment settings for this session, even if the
    // default model already projected them to a narrower set of choices.
    const inherited = (field: string) =>
      !["user_override", "conversation_override"].includes(
        meta[field]?.source ?? "",
      );
    if (inherited("reasoningMode")) {
      delete config.preferredReasoningMode;
      config.reasoningMode =
        deployment.configuredReasoningMode ?? config.reasoningMode;
    }
    if (inherited("reasoningContext")) {
      delete config.preferredReasoningContext;
      config.reasoningContext =
        deployment.configuredReasoningContext ?? config.reasoningContext;
    }
  }
  applyConfiguredOpenAIResponsesReasoningEffortDefault({
    config,
    configMeta: meta,
    defaults: deployment.reasoningEffortDefaults,
  });
  applyOpenAIResponsesModelConstraints(config);
}
