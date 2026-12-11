import { ATTACHMENT_WIRE_HEADER_PATTERN } from "./attachment-wire";

export const OPENAI_RESPONSES_DEFAULT_MODEL = "gpt-6-luna";
export const OPENAI_RESPONSES_DEFAULT_TEMPERATURE = 1;
export const OPENAI_RESPONSES_DEFAULT_REASONING_EFFORT = "low";
export const OPENAI_RESPONSES_DEFAULT_TEXT_VERBOSITY = "medium";
export const OPENAI_RESPONSES_DEFAULT_REASONING_MODE = "standard";
export const OPENAI_RESPONSES_DEFAULT_REASONING_CONTEXT = "auto";
export const OPENAI_RESPONSES_DEFAULT_INPUT_IMAGE_DETAIL = "high";
export const OPENAI_RESPONSES_DEFAULT_PROMPT_CACHE_MODE = "implicit";
export const OPENAI_RESPONSES_PROMPT_CACHE_TTL = "30m";
export const OPENAI_RESPONSES_DEFAULT_COMPRESS_MESSAGE_LENGTH_THRESHOLD = 1000;
export const OPENAI_GPT_56_MAX_OUTPUT_TOKENS = 128000;
const OPENAI_GPT_5_PRO_MAX_OUTPUT_TOKENS = 272000;
const OPENAI_GPT_5_CHAT_MAX_OUTPUT_TOKENS = 16384;
const OPENAI_GPT_4O_MAX_OUTPUT_TOKENS = 16384;
const OPENAI_GPT_41_MAX_OUTPUT_TOKENS = 32768;
const OPENAI_O_SERIES_MAX_OUTPUT_TOKENS = 100000;
const OPENAI_O1_MINI_MAX_OUTPUT_TOKENS = 65536;
const OPENAI_O1_PREVIEW_MAX_OUTPUT_TOKENS = 32768;
const OPENAI_RESPONSES_FALLBACK_MAX_OUTPUT_TOKENS = 512000;
const OPENAI_RESPONSES_REASONING_MAX_OUTPUT_TOKENS = {
  none: 10000,
  minimal: 10000,
  low: 10000,
  medium: 20000,
  high: 30000,
  xhigh: 30000,
  max: 30000,
} as const;

export const OPENAI_RESPONSES_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

const OPENAI_RESPONSES_GPT5_REASONING_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
] as const;

const OPENAI_RESPONSES_GPT51_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
] as const;

const OPENAI_RESPONSES_GPT52_PLUS_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

const OPENAI_RESPONSES_PRO_REASONING_EFFORTS = [
  "medium",
  "high",
  "xhigh",
] as const;

const OPENAI_RESPONSES_LEGACY_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
] as const;

export type OpenAIResponsesReasoningEffort =
  (typeof OPENAI_RESPONSES_REASONING_EFFORTS)[number];

export type OpenAIResponsesReasoningEffortAllowlist = {
  default?: OpenAIResponsesReasoningEffort[];
  models: Record<string, OpenAIResponsesReasoningEffort[]>;
};

export type OpenAIResponsesReasoningEffortDefaults = {
  default?: OpenAIResponsesReasoningEffort;
  models: Record<string, OpenAIResponsesReasoningEffort>;
};

export type OpenAIChatReasoningEffort = OpenAIResponsesReasoningEffort;

export type OpenAIResponsesTextVerbosity = "low" | "medium" | "high";
export type OpenAIResponsesWebSearchMode = "auto" | "required";
export type OpenAIResponsesReasoningMode = "standard" | "pro";
export type OpenAIResponsesReasoningContext =
  | "auto"
  | "current_turn"
  | "all_turns";
export type OpenAIResponsesInputImageDetail =
  | "low"
  | "high"
  | "original"
  | "auto";
export type OpenAIResponsesPromptCacheMode =
  | "disabled"
  | "implicit"
  | "explicit";

const REASONING_EFFORTS = new Set<string>(OPENAI_RESPONSES_REASONING_EFFORTS);

const TEXT_VERBOSITIES = new Set(["low", "medium", "high"]);
const REASONING_MODES = new Set(["standard", "pro"]);
const REASONING_CONTEXTS = new Set(["auto", "current_turn", "all_turns"]);
const INPUT_IMAGE_DETAILS = new Set(["low", "high", "original", "auto"]);
const PROMPT_CACHE_MODES = new Set(["disabled", "implicit", "explicit"]);

const OPENAI_PROVIDER_NAMES = new Set(["openai", "chatgpt"]);
const GPT_6_LIMITS = {
  contextWindowTokens: 1_050_000,
  maxInputTokens: 922_000,
  maxOutputTokens: 128_000,
} as const;
const GPT_6_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const GPT_6_EFFORTS_WITH_NONE = ["none", ...GPT_6_EFFORTS] as const;
const GPT_6_CONTEXTS = ["auto", "current_turn", "all_turns"] as const;
const GPT_6_BASE = {
  ...GPT_6_LIMITS,
  reasoningEfforts: GPT_6_EFFORTS,
  reasoningContexts: GPT_6_CONTEXTS,
  generation: "6",
} as const;
const GPT_62_BASE = {
  ...GPT_6_BASE,
  generation: "6.2",
  // Omit explicit persisted-context modes until a model contract confirms them.
  reasoningContexts: ["auto"],
} as const;

export const OPENAI_GPT_6_CAPABILITIES = {
  "gpt-6-luna": {
    ...GPT_6_BASE,
    reasoningEfforts: GPT_6_EFFORTS_WITH_NONE,
    knowledgeCutoff: "2026-05-18",
  },
  "gpt-6-sol": {
    ...GPT_6_BASE,
    reasoningEfforts: GPT_6_EFFORTS_WITH_NONE,
    knowledgeCutoff: "2026-04-20",
  },
  "gpt-6-astra": { ...GPT_6_BASE, knowledgeCutoff: "2026-04-30" },
  "gpt-6.1-sol": {
    ...GPT_6_BASE,
    generation: "6.1",
    knowledgeCutoff: "2026-04-30",
  },
  "gpt-6.1-terra": {
    ...GPT_6_BASE,
    generation: "6.1",
    reasoningEfforts: GPT_6_EFFORTS_WITH_NONE,
    reasoningContexts: ["auto"],
    knowledgeCutoff: "2026-06-01",
  },
  "gpt-6.2-sol": { ...GPT_62_BASE, knowledgeCutoff: "2026-06-01" },
  "gpt-6.2-astra": { ...GPT_62_BASE, knowledgeCutoff: "2026-05-18" },
} as const;
export const OPENAI_GPT_6_MODELS = Object.keys(
  OPENAI_GPT_6_CAPABILITIES,
) as (keyof typeof OPENAI_GPT_6_CAPABILITIES)[];
export const OPENAI_GPT_61_MODELS = OPENAI_GPT_6_MODELS.filter(
  (model) => OPENAI_GPT_6_CAPABILITIES[model].generation === "6.1",
);

const OPENAI_GPT_56_MODEL_FAMILIES = new Set([
  "gpt-5.6",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
]);
const OPENAI_GPT_6_MODEL_FAMILIES = new Set<string>(OPENAI_GPT_6_MODELS);
const OPENAI_GPT_5_STANDARD_MODEL_FAMILIES = new Set([
  "gpt-5",
  "gpt-5.1",
  "gpt-5.2",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.5",
  ...OPENAI_GPT_56_MODEL_FAMILIES,
]);
const OPENAI_GPT_5_PRO_MODEL_FAMILIES = new Set([
  "gpt-5-pro",
  "gpt-5.2-pro",
  "gpt-5.4-pro",
  "gpt-5.5-pro",
]);
const OPENAI_GPT_5_CHAT_MODEL_FAMILIES = new Set([
  "gpt-5-chat-latest",
  "gpt-5.1-chat-latest",
  "gpt-5.2-chat-latest",
]);
const OPENAI_O_SERIES_REASONING_MODEL_FAMILIES = new Set([
  "o1",
  "o1-pro",
  "o1-mini",
  "o1-preview",
  "o3",
  "o3-mini",
  "o3-pro",
  "o4-mini",
]);

function normalizeOpenAIModelName(model?: string) {
  return model?.trim().toLowerCase().split("@")[0] ?? "";
}

function getOpenAIModelFamily(model?: string) {
  return normalizeOpenAIModelName(model).replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

export function getOpenAIResponsesModelCapabilities(model?: string) {
  const family = getOpenAIModelFamily(model);
  return Object.prototype.hasOwnProperty.call(OPENAI_GPT_6_CAPABILITIES, family)
    ? OPENAI_GPT_6_CAPABILITIES[
        family as keyof typeof OPENAI_GPT_6_CAPABILITIES
      ]
    : undefined;
}

export function isGpt62Model(model?: string) {
  return getOpenAIResponsesModelCapabilities(model)?.generation === "6.2";
}

export function getOpenAIResponsesReasoningContexts(
  model?: string,
): readonly OpenAIResponsesReasoningContext[] {
  return (
    getOpenAIResponsesModelCapabilities(model)?.reasoningContexts ?? [
      "auto",
      "current_turn",
      "all_turns",
    ]
  );
}

export function isOpenAIResponsesReasoningContextSupported(
  model: string | undefined,
  context: string | undefined,
) {
  return getOpenAIResponsesReasoningContexts(model).some(
    (value) => value === (context ?? "auto"),
  );
}

/** Adapt deployment defaults to an actual target; explicit requests are checked separately. */
export function getOpenAIResponsesDeploymentContext(
  model: string | undefined,
  configuredContext: OpenAIResponsesReasoningContext,
): OpenAIResponsesReasoningContext {
  return isGpt62Model(model) &&
    !isOpenAIResponsesReasoningContextSupported(model, configuredContext)
    ? "auto"
    : configuredContext;
}

export function applyOpenAIResponsesContextOnModelChange(
  config: {
    model?: string;
    providerName?: string;
    reasoningContext?: OpenAIResponsesReasoningContext;
  },
  previousModel?: string,
  previousProviderName?: string,
  lockedContext?: OpenAIResponsesReasoningContext,
) {
  if (!isOpenAIResponsesAdvancedModelConfig(config)) return;
  const sameSelection =
    normalizeOpenAIModelName(config.model) ===
      normalizeOpenAIModelName(previousModel) &&
    (config.providerName ?? "OpenAI").toLowerCase() ===
      (previousProviderName ?? "OpenAI").toLowerCase();
  if (sameSelection) return;
  const inherited = lockedContext ?? config.reasoningContext;
  if (inherited !== undefined) {
    config.reasoningContext = getOpenAIResponsesDeploymentContext(
      config.model,
      inherited,
    );
  }
}

export class OpenAIResponsesUnsupportedContextError extends Error {
  constructor() {
    super(
      "This model's reasoning context has not been verified in this version. Select auto.",
    );
    this.name = "OpenAIResponsesUnsupportedContextError";
  }
}

export function getOpenAIResponsesReasoningContextError(
  model: string | undefined,
  context: string | undefined,
) {
  const profile = getOpenAIResponsesModelCapabilities(model);
  return profile &&
    profile.generation !== "6" &&
    !isOpenAIResponsesReasoningContextSupported(model, context)
    ? new OpenAIResponsesUnsupportedContextError().message
    : undefined;
}

export function assertOpenAIResponsesReasoningContext(
  model: string | undefined,
  context: string | undefined,
) {
  if (getOpenAIResponsesReasoningContextError(model, context)) {
    throw new OpenAIResponsesUnsupportedContextError();
  }
}

function isKnownOpenAIGpt5Model(model?: string) {
  const family = getOpenAIModelFamily(model);
  return (
    OPENAI_GPT_5_STANDARD_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_5_PRO_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_5_CHAT_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_6_MODEL_FAMILIES.has(family)
  );
}

export function isGpt56Model(model?: string) {
  return OPENAI_GPT_56_MODEL_FAMILIES.has(getOpenAIModelFamily(model));
}

export function isGpt6Model(model?: string) {
  return OPENAI_GPT_6_MODEL_FAMILIES.has(getOpenAIModelFamily(model));
}

export function supportsOpenAIResponsesAdvancedFeatures(model?: string) {
  return isGpt56Model(model) || isGpt6Model(model);
}

export function isOpenAIResponsesAdvancedModelConfig(params: {
  model?: string;
  providerName?: string;
}) {
  const providerName = params.providerName?.trim().toLowerCase();
  return (
    (!providerName || OPENAI_PROVIDER_NAMES.has(providerName)) &&
    supportsOpenAIResponsesAdvancedFeatures(params.model)
  );
}

export function supportsOpenAIResponsesFunctionTools(params: {
  model?: string;
  providerName?: string;
}) {
  return isOpenAIResponsesAdvancedModelConfig(params);
}

export function canReuseOpenAIResponsesHistory(
  previousModel: string | undefined,
  model: string | undefined,
) {
  // Legacy messages did not persist their originating model with the trace.
  return (
    !previousModel ||
    getOpenAIModelFamily(previousModel) === getOpenAIModelFamily(model)
  );
}

export function getOpenAIResponsesMaxOutputTokensLimit(model?: string) {
  const capabilities = getOpenAIResponsesModelCapabilities(model);
  if (capabilities) return capabilities.maxOutputTokens;
  const normalized = normalizeOpenAIModelName(model);
  const family = getOpenAIModelFamily(normalized);
  if (/^o1-preview(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
    return OPENAI_O1_PREVIEW_MAX_OUTPUT_TOKENS;
  }
  if (/^o1-mini(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
    return OPENAI_O1_MINI_MAX_OUTPUT_TOKENS;
  }
  if (
    /^(?:o1(?:-pro)?|o3(?:-(?:mini|pro))?|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/.test(
      normalized,
    )
  ) {
    return OPENAI_O_SERIES_MAX_OUTPUT_TOKENS;
  }
  if (OPENAI_GPT_5_CHAT_MODEL_FAMILIES.has(family)) {
    return OPENAI_GPT_5_CHAT_MAX_OUTPUT_TOKENS;
  }
  if (family === "gpt-5-pro") {
    return OPENAI_GPT_5_PRO_MAX_OUTPUT_TOKENS;
  }
  if (
    OPENAI_GPT_5_STANDARD_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_5_PRO_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_6_MODEL_FAMILIES.has(family)
  ) {
    return OPENAI_GPT_56_MAX_OUTPUT_TOKENS;
  }
  if (
    /^gpt-4o(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized) ||
    normalized === "chatgpt-4o-latest"
  ) {
    return OPENAI_GPT_4O_MAX_OUTPUT_TOKENS;
  }
  if (/^gpt-4\.1(?:-(?:mini|nano))?(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
    return OPENAI_GPT_41_MAX_OUTPUT_TOKENS;
  }
  return OPENAI_RESPONSES_FALLBACK_MAX_OUTPUT_TOKENS;
}

export function clampOpenAIResponsesMaxOutputTokens(
  value: number,
  model?: string,
) {
  const limit = getOpenAIResponsesMaxOutputTokensLimit(model);
  return Math.floor(Math.min(limit, Math.max(0, value)));
}

export function parseOpenAIMaxOutputTokens(value?: string, model?: string) {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }

  const maxOutputTokens = Number(normalized);
  if (!Number.isFinite(maxOutputTokens)) {
    return undefined;
  }

  return clampOpenAIResponsesMaxOutputTokens(maxOutputTokens, model);
}

export function isOpenAIResponsesReasoningEffort(
  value?: string,
): value is OpenAIResponsesReasoningEffort {
  return !!value && REASONING_EFFORTS.has(value);
}

export function getOpenAIResponsesReasoningEfforts(model?: string) {
  const capabilities = getOpenAIResponsesModelCapabilities(model);
  if (capabilities) return capabilities.reasoningEfforts;
  const family = getOpenAIModelFamily(model);
  if (OPENAI_GPT_56_MODEL_FAMILIES.has(family)) {
    return OPENAI_RESPONSES_REASONING_EFFORTS.filter(
      (effort) => effort !== "minimal",
    );
  }
  if (
    family === "gpt-5.2-pro" ||
    family === "gpt-5.4-pro" ||
    family === "gpt-5.5-pro"
  ) {
    return OPENAI_RESPONSES_PRO_REASONING_EFFORTS;
  }
  if (
    family === "gpt-5.2" ||
    family === "gpt-5.4" ||
    family === "gpt-5.4-mini" ||
    family === "gpt-5.4-nano" ||
    family === "gpt-5.5"
  ) {
    return OPENAI_RESPONSES_GPT52_PLUS_REASONING_EFFORTS;
  }
  if (family === "gpt-5.1") {
    return OPENAI_RESPONSES_GPT51_REASONING_EFFORTS;
  }
  if (family === "gpt-5-pro") {
    return ["high"] as const;
  }
  if (family === "gpt-5") {
    return OPENAI_RESPONSES_GPT5_REASONING_EFFORTS;
  }
  return OPENAI_RESPONSES_LEGACY_REASONING_EFFORTS;
}

function getOpenAIResponsesReasoningEffortFallback(model?: string) {
  if (isGpt62Model(model)) return "medium";
  const supportedEfforts = getOpenAIResponsesReasoningEfforts(model);
  return supportedEfforts.some(
    (effort) => effort === OPENAI_RESPONSES_DEFAULT_REASONING_EFFORT,
  )
    ? OPENAI_RESPONSES_DEFAULT_REASONING_EFFORT
    : supportedEfforts[0];
}

function parseOpenAIResponsesReasoningEffortList(value: string) {
  const requestedEfforts = new Set(
    value
      .split(",")
      .map((effort) => effort.trim().toLowerCase())
      .filter(isOpenAIResponsesReasoningEffort),
  );
  const allowedEfforts = OPENAI_RESPONSES_REASONING_EFFORTS.filter((effort) =>
    requestedEfforts.has(effort),
  );

  return allowedEfforts;
}

export function normalizeReasoningEffortModelKey(model?: string) {
  const normalized = model?.trim().toLowerCase().split("@")[0];
  if (isGpt6Model(normalized)) return getOpenAIModelFamily(normalized);
  return normalized === "gpt-5.6" ? "gpt-5.6-sol" : normalized;
}

export function parseOpenAIResponsesReasoningEffortAllowlist(
  value?: string,
): OpenAIResponsesReasoningEffortAllowlist | undefined {
  const normalized = value?.trim();
  if (!normalized) {
    return undefined;
  }

  if (!normalized.includes("=")) {
    return {
      default: parseOpenAIResponsesReasoningEffortList(normalized),
      models: {},
    };
  }

  const allowlist: OpenAIResponsesReasoningEffortAllowlist = { models: {} };
  let parsedClause = false;

  for (const clause of normalized.split(";")) {
    const separatorIndex = clause.indexOf("=");
    if (separatorIndex <= 0) continue;

    const rawModel = clause.slice(0, separatorIndex).trim().toLowerCase();
    const efforts = parseOpenAIResponsesReasoningEffortList(
      clause.slice(separatorIndex + 1),
    );
    if (rawModel === "*" || rawModel === "default") {
      allowlist.default = efforts;
      parsedClause = true;
      continue;
    }

    const model = normalizeReasoningEffortModelKey(rawModel);
    if (!model) continue;
    allowlist.models[model] = efforts;
    parsedClause = true;
  }

  return parsedClause ? allowlist : { default: [], models: {} };
}

export function parseOpenAIResponsesReasoningEffortDefaults(
  value?: string,
): OpenAIResponsesReasoningEffortDefaults | undefined {
  const normalized = value?.trim();
  if (!normalized) return undefined;

  if (!normalized.includes("=")) {
    const effort = normalized.toLowerCase();
    return isOpenAIResponsesReasoningEffort(effort)
      ? { default: effort, models: {} }
      : undefined;
  }

  const defaults: OpenAIResponsesReasoningEffortDefaults = { models: {} };
  let parsedClause = false;

  for (const clause of normalized.split(";")) {
    const separatorIndex = clause.indexOf("=");
    if (separatorIndex <= 0) continue;

    const rawModel = clause.slice(0, separatorIndex).trim().toLowerCase();
    const effort = clause
      .slice(separatorIndex + 1)
      .trim()
      .toLowerCase();
    if (!isOpenAIResponsesReasoningEffort(effort)) continue;

    if (rawModel === "*" || rawModel === "default") {
      defaults.default = effort;
      parsedClause = true;
      continue;
    }

    const model = normalizeReasoningEffortModelKey(rawModel);
    if (!model) continue;
    defaults.models[model] = effort;
    parsedClause = true;
  }

  return parsedClause ? defaults : undefined;
}

export function getConfiguredOpenAIResponsesReasoningEffort(
  model: string | undefined,
  defaults?: OpenAIResponsesReasoningEffortDefaults,
) {
  const modelKey = normalizeReasoningEffortModelKey(model);
  const configuredModelEffort =
    modelKey &&
    defaults &&
    Object.prototype.hasOwnProperty.call(defaults.models, modelKey)
      ? defaults?.models[modelKey]
      : undefined;
  if (
    isGpt6Model(model) &&
    isOpenAIResponsesReasoningEffort(configuredModelEffort)
  ) {
    return normalizeOpenAIResponsesReasoningEffort(
      configuredModelEffort,
      model,
    );
  }
  if (isOpenAIResponsesReasoningEffortForModel(configuredModelEffort, model)) {
    return configuredModelEffort;
  }

  return normalizeOpenAIResponsesReasoningEffort(defaults?.default, model);
}

export function resolveOpenAIResponsesReasoningEffortDefault(params: {
  model?: string;
  providerName?: string;
  defaults?: OpenAIResponsesReasoningEffortDefaults;
}) {
  if (!params.defaults || !isOpenAIResponsesReasoningModelConfig(params)) {
    return undefined;
  }

  return getConfiguredOpenAIResponsesReasoningEffort(
    params.model,
    params.defaults,
  );
}

type ReasoningDefaultConfigSource =
  | "server_default"
  | "user_override"
  | "conversation_override"
  | "admin_forced"
  | "fallback";

type ReasoningDefaultFieldMeta = {
  source?: ReasoningDefaultConfigSource;
  locked?: boolean;
};

export function applyConfiguredOpenAIResponsesReasoningEffortDefault(params: {
  config: {
    model?: string;
    providerName?: string;
    reasoningEffort?: OpenAIResponsesReasoningEffort;
    max_output_tokens?: number;
  };
  configMeta?: Record<string, ReasoningDefaultFieldMeta | undefined>;
  defaults?: OpenAIResponsesReasoningEffortDefaults;
}) {
  if (!isOpenAIResponsesReasoningModelConfig(params.config)) {
    return { reasoningEffortChanged: false, maxOutputTokensChanged: false };
  }

  const configuredReasoningEffort =
    resolveOpenAIResponsesReasoningEffortDefault({
      ...params.config,
      defaults: params.defaults,
    });
  const reasoningMeta = params.configMeta?.reasoningEffort;
  const reasoningSource = reasoningMeta?.source;
  const currentReasoningEffort = params.config.reasoningEffort;
  const currentEffortIsSupported = isOpenAIResponsesReasoningEffortForModel(
    currentReasoningEffort,
    params.config.model,
  );
  if (reasoningMeta?.locked || reasoningSource === "admin_forced") {
    // GPT-6 proxy policy resolves a locked effort for the actual request model.
    // A model switch must not keep the default model's previously forced value.
    if (isGpt6Model(params.config.model) && configuredReasoningEffort) {
      params.config.reasoningEffort = configuredReasoningEffort;
      return {
        reasoningEffortChanged:
          currentReasoningEffort !== configuredReasoningEffort,
        maxOutputTokensChanged: false,
      };
    }
    return { reasoningEffortChanged: false, maxOutputTokensChanged: false };
  }
  if (
    (reasoningSource === "user_override" ||
      reasoningSource === "conversation_override") &&
    currentEffortIsSupported
  ) {
    return { reasoningEffortChanged: false, maxOutputTokensChanged: false };
  }

  // These known legacy choices have a fixed migration, not a server-default
  // replacement. Preserve the user's budget and provenance when correcting it.
  if (
    ["6.1", "6.2"].includes(
      getOpenAIResponsesModelCapabilities(params.config.model)?.generation ??
        "",
    ) &&
    !currentEffortIsSupported &&
    (currentReasoningEffort === "none" || currentReasoningEffort === "minimal")
  ) {
    params.config.reasoningEffort = "low";
    return { reasoningEffortChanged: true, maxOutputTokensChanged: false };
  }

  const reasoningEffort =
    configuredReasoningEffort ??
    (currentEffortIsSupported && !isGpt62Model(params.config.model)
      ? currentReasoningEffort
      : getOpenAIResponsesReasoningEffortFallback(params.config.model));
  if (!reasoningEffort) {
    return { reasoningEffortChanged: false, maxOutputTokensChanged: false };
  }

  const reasoningEffortChanged =
    params.config.reasoningEffort !== reasoningEffort;
  params.config.reasoningEffort = reasoningEffort;
  const invalidOverrideWasReset =
    !currentEffortIsSupported &&
    (reasoningSource === "user_override" ||
      reasoningSource === "conversation_override");
  if (invalidOverrideWasReset && params.configMeta) {
    params.configMeta.reasoningEffort = {
      ...reasoningMeta,
      source: configuredReasoningEffort ? "server_default" : "fallback",
      locked: false,
    };
  }

  const maxOutputMeta = params.configMeta?.max_output_tokens;
  const maxOutputSource = maxOutputMeta?.source;
  const maxOutputWasDerivedFromInvalidEffort =
    invalidOverrideWasReset &&
    (maxOutputSource === "user_override" ||
      maxOutputSource === "conversation_override") &&
    params.config.max_output_tokens ===
      getMaxOutputTokensForReasoningEffort(currentReasoningEffort);
  const canUpdateMaxOutputTokens =
    !maxOutputMeta?.locked &&
    maxOutputSource !== "admin_forced" &&
    (maxOutputSource !== "user_override" ||
      maxOutputWasDerivedFromInvalidEffort) &&
    (maxOutputSource !== "conversation_override" ||
      maxOutputWasDerivedFromInvalidEffort);
  if (!canUpdateMaxOutputTokens) {
    return { reasoningEffortChanged, maxOutputTokensChanged: false };
  }

  const maxOutputTokens = getMaxOutputTokensForReasoningEffort(reasoningEffort);
  const maxOutputTokensChanged =
    params.config.max_output_tokens !== maxOutputTokens;
  params.config.max_output_tokens = maxOutputTokens;
  if (maxOutputWasDerivedFromInvalidEffort && params.configMeta) {
    params.configMeta.max_output_tokens = {
      ...maxOutputMeta,
      source: configuredReasoningEffort ? "server_default" : "fallback",
      locked: false,
    };
  }
  return { reasoningEffortChanged, maxOutputTokensChanged };
}

export function getConfiguredOpenAIResponsesReasoningEfforts(
  model: string | undefined,
  allowlist?: OpenAIResponsesReasoningEffortAllowlist,
) {
  if (!allowlist) return undefined;

  const modelKey = normalizeReasoningEffortModelKey(model);
  return modelKey &&
    Object.prototype.hasOwnProperty.call(allowlist.models, modelKey)
    ? allowlist.models[modelKey]
    : allowlist.default;
}

export function filterOpenAIResponsesReasoningEfforts(
  model: string | undefined,
  allowlist?:
    | OpenAIResponsesReasoningEffortAllowlist
    | readonly OpenAIResponsesReasoningEffort[],
) {
  const supportedEfforts = getOpenAIResponsesReasoningEfforts(model);
  const allowedEfforts = !allowlist
    ? undefined
    : "models" in allowlist
    ? getConfiguredOpenAIResponsesReasoningEfforts(model, allowlist)
    : allowlist;
  if (!allowedEfforts) {
    return supportedEfforts;
  }

  return supportedEfforts.filter((effort) =>
    allowedEfforts.some((allowedEffort) => allowedEffort === effort),
  );
}

export function includeCurrentOpenAIResponsesReasoningEffort(
  allowedEfforts: readonly OpenAIResponsesReasoningEffort[],
  currentEffort: OpenAIResponsesReasoningEffort,
) {
  return allowedEfforts.some((effort) => effort === currentEffort)
    ? allowedEfforts
    : [currentEffort, ...allowedEfforts];
}

export function isOpenAIResponsesReasoningEffortForModel(
  value: string | undefined,
  model?: string,
): value is OpenAIResponsesReasoningEffort {
  return (
    isOpenAIResponsesReasoningEffort(value) &&
    getOpenAIResponsesReasoningEfforts(model).some(
      (supportedEffort) => supportedEffort === value,
    )
  );
}

export function normalizeOpenAIResponsesReasoningEffort(
  value: string | undefined,
  model?: string,
) {
  if (isGpt6Model(model) && value === "minimal") return "low";
  if (isGpt62Model(model) && value === "none") return "low";
  return isOpenAIResponsesReasoningEffortForModel(value, model)
    ? value
    : getOpenAIResponsesReasoningEffortFallback(model);
}

export function parseOpenAIResponsesReasoningEffort(
  value?: string,
  model?: string,
) {
  const normalized = value?.trim().toLowerCase();
  if (
    model
      ? isOpenAIResponsesReasoningEffortForModel(normalized, model)
      : isOpenAIResponsesReasoningEffort(normalized)
  ) {
    return normalized as OpenAIResponsesReasoningEffort;
  }

  return getOpenAIResponsesReasoningEffortFallback(model);
}

export function parseOpenAIResponsesTextVerbosity(value?: string) {
  const normalized = value?.trim().toLowerCase();
  if (normalized && TEXT_VERBOSITIES.has(normalized)) {
    return normalized as OpenAIResponsesTextVerbosity;
  }

  return OPENAI_RESPONSES_DEFAULT_TEXT_VERBOSITY;
}

export function parseOpenAIResponsesReasoningMode(value?: string) {
  const normalized = value?.trim().toLowerCase();
  return REASONING_MODES.has(normalized ?? "")
    ? (normalized as OpenAIResponsesReasoningMode)
    : OPENAI_RESPONSES_DEFAULT_REASONING_MODE;
}

export function parseOpenAIResponsesReasoningContext(value?: string) {
  const normalized = value?.trim().toLowerCase();
  return REASONING_CONTEXTS.has(normalized ?? "")
    ? (normalized as OpenAIResponsesReasoningContext)
    : OPENAI_RESPONSES_DEFAULT_REASONING_CONTEXT;
}

export function parseOpenAIResponsesInputImageDetail(value?: string) {
  const normalized = value?.trim().toLowerCase();
  return INPUT_IMAGE_DETAILS.has(normalized ?? "")
    ? (normalized as OpenAIResponsesInputImageDetail)
    : OPENAI_RESPONSES_DEFAULT_INPUT_IMAGE_DETAIL;
}

export function parseOpenAIResponsesPromptCacheMode(value?: string) {
  const normalized = value?.trim().toLowerCase();
  return PROMPT_CACHE_MODES.has(normalized ?? "")
    ? (normalized as OpenAIResponsesPromptCacheMode)
    : OPENAI_RESPONSES_DEFAULT_PROMPT_CACHE_MODE;
}

export function parseOpenAIResponsesPromptCacheKey(value?: string) {
  const normalized = value?.trim();
  return normalized || undefined;
}

type OpenAIResponsesInputPart = Record<string, unknown>;

function isOpenAIResponsesInputPart(
  value: unknown,
): value is OpenAIResponsesInputPart {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function cloneOpenAIResponsesInput(input: unknown): unknown {
  if (!Array.isArray(input)) return input;
  return input.map((item) => {
    if (!isOpenAIResponsesInputPart(item)) return item;
    return {
      ...item,
      ...(Array.isArray(item.content)
        ? {
            content: item.content.map((part) =>
              isOpenAIResponsesInputPart(part) ? { ...part } : part,
            ),
          }
        : {}),
    };
  });
}

export function visitOpenAIResponsesInputParts(
  input: unknown,
  callback: (part: OpenAIResponsesInputPart) => void,
) {
  if (!Array.isArray(input)) return;
  for (const item of input) {
    if (!isOpenAIResponsesInputPart(item)) continue;
    callback(item);
    if (!Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (isOpenAIResponsesInputPart(part)) callback(part);
    }
  }
}

/** Rebuild cache boundaries on a copy, retaining the two latest user turns. */
export function applyOpenAIResponsesPromptCachePolicy<
  T extends {
    input?: unknown;
    previous_response_id?: unknown;
    prompt_cache_options?: unknown;
    prompt_cache_key?: unknown;
  },
>(
  payload: T,
  options: { mode: OpenAIResponsesPromptCacheMode; key?: string },
): T {
  const result: Record<string, unknown> = { ...payload };
  result.input = cloneOpenAIResponsesInput(payload.input);
  visitOpenAIResponsesInputParts(result.input, (part) => {
    delete part.prompt_cache_breakpoint;
  });

  let breakpointCount = 0;
  if (options.mode === "explicit" && Array.isArray(result.input)) {
    for (
      let index = result.input.length - 1;
      index >= 0 && breakpointCount < 2;
      index -= 1
    ) {
      const item = result.input[index];
      if (
        !isOpenAIResponsesInputPart(item) ||
        item.role !== "user" ||
        !Array.isArray(item.content)
      )
        continue;
      for (
        let partIndex = item.content.length - 1;
        partIndex >= 0;
        partIndex -= 1
      ) {
        const part = item.content[partIndex];
        if (
          !isOpenAIResponsesInputPart(part) ||
          (part.type !== "input_text" && part.type !== "input_image")
        )
          continue;
        part.prompt_cache_breakpoint = { mode: "explicit" };
        breakpointCount += 1;
        break;
      }
    }
  }
  const storedContinuation =
    typeof result.previous_response_id === "string" &&
    !!result.previous_response_id.trim();
  result.prompt_cache_options = {
    mode:
      options.mode === "disabled" ||
      (options.mode === "explicit" &&
        (breakpointCount > 0 || storedContinuation))
        ? "explicit"
        : "implicit",
    ttl: OPENAI_RESPONSES_PROMPT_CACHE_TTL,
  };
  const key = parseOpenAIResponsesPromptCacheKey(options.key);
  if (options.mode !== "disabled" && key) result.prompt_cache_key = key;
  else delete result.prompt_cache_key;
  return result as T;
}

export function parseOpenAICompressMessageLengthThreshold(value?: string) {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }

  const threshold = Number(normalized);
  if (!Number.isFinite(threshold)) {
    return undefined;
  }

  return Math.floor(Math.min(4000, Math.max(500, threshold)));
}

export function getMaxOutputTokensForReasoningEffort(
  effort?: OpenAIResponsesReasoningEffort,
) {
  return (
    OPENAI_RESPONSES_REASONING_MAX_OUTPUT_TOKENS[
      effort ?? OPENAI_RESPONSES_DEFAULT_REASONING_EFFORT
    ] ?? OPENAI_RESPONSES_REASONING_MAX_OUTPUT_TOKENS.low
  );
}

export function isGpt5OrNewerModel(model?: string) {
  const match = model
    ?.trim()
    .toLowerCase()
    .match(/^gpt-(\d+)(?:[.-]|$)/);
  if (!match) {
    return false;
  }

  return Number(match[1]) >= 5;
}

export function isOpenAIGpt5OrNewerModelConfig(params: {
  model?: string;
  providerName?: string;
}) {
  const providerName = params.providerName?.trim().toLowerCase();
  return (
    (!providerName || OPENAI_PROVIDER_NAMES.has(providerName)) &&
    isKnownOpenAIGpt5Model(params.model)
  );
}

export function supportsOpenAIResponsesReasoning(model?: string) {
  const family = getOpenAIModelFamily(model);
  return (
    OPENAI_GPT_5_STANDARD_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_5_PRO_MODEL_FAMILIES.has(family) ||
    OPENAI_O_SERIES_REASONING_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_6_MODEL_FAMILIES.has(family)
  );
}

export function supportsOpenAIResponsesTextVerbosity(model?: string) {
  const family = getOpenAIModelFamily(model);
  return (
    OPENAI_GPT_5_STANDARD_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_5_PRO_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_6_MODEL_FAMILIES.has(family)
  );
}

export function supportsOpenAIResponsesStreaming(model?: string) {
  const normalized = model?.trim().toLowerCase().split("@")[0] ?? "";
  return !/^o(?:1|3)-pro(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized);
}

export function isOpenAIResponsesReasoningModelConfig(params: {
  model?: string;
  providerName?: string;
}) {
  const providerName = params.providerName?.trim().toLowerCase();
  return (
    (!providerName || OPENAI_PROVIDER_NAMES.has(providerName)) &&
    supportsOpenAIResponsesReasoning(params.model)
  );
}

export function isOpenAIResponsesTextVerbosityModelConfig(params: {
  model?: string;
  providerName?: string;
}) {
  const providerName = params.providerName?.trim().toLowerCase();
  return (
    (!providerName || OPENAI_PROVIDER_NAMES.has(providerName)) &&
    supportsOpenAIResponsesTextVerbosity(params.model)
  );
}

export function isOpenAIGpt56ModelConfig(params: {
  model?: string;
  providerName?: string;
}) {
  const providerName = params.providerName?.trim().toLowerCase();
  return (
    (!providerName || OPENAI_PROVIDER_NAMES.has(providerName)) &&
    isGpt56Model(params.model)
  );
}

export function applyOpenAIResponsesModelConstraints(config: {
  model?: string;
  providerName?: string;
  reasoningEffort?: OpenAIResponsesReasoningEffort;
  max_output_tokens?: number;
  reasoningMode?: OpenAIResponsesReasoningMode;
  reasoningContext?: OpenAIResponsesReasoningContext;
  inputImageDetail?: OpenAIResponsesInputImageDetail;
  promptCacheMode?: OpenAIResponsesPromptCacheMode;
  promptCacheKey?: string;
}) {
  if (typeof config.max_output_tokens === "number") {
    config.max_output_tokens = clampOpenAIResponsesMaxOutputTokens(
      config.max_output_tokens,
      config.model,
    );
  }

  if (isOpenAIResponsesReasoningModelConfig(config)) {
    config.reasoningEffort = normalizeOpenAIResponsesReasoningEffort(
      config.reasoningEffort,
      config.model,
    );
  }

  if (isOpenAIResponsesAdvancedModelConfig(config)) {
    config.reasoningMode = parseOpenAIResponsesReasoningMode(
      config.reasoningMode,
    );
    // Keep an unsupported explicit context visible so the user can correct it.
    const profile = getOpenAIResponsesModelCapabilities(config.model);
    if (!profile || profile.generation === "6") {
      config.reasoningContext = parseOpenAIResponsesReasoningContext(
        config.reasoningContext,
      );
    } else {
      config.reasoningContext ??= OPENAI_RESPONSES_DEFAULT_REASONING_CONTEXT;
    }
    config.inputImageDetail = parseOpenAIResponsesInputImageDetail(
      config.inputImageDetail,
    );
    config.promptCacheMode = parseOpenAIResponsesPromptCacheMode(
      config.promptCacheMode,
    );
    config.promptCacheKey = parseOpenAIResponsesPromptCacheKey(
      config.promptCacheKey,
    );
  }
}

export function shouldUseOpenAIResponses(params: {
  enabled?: boolean;
  model?: string;
  providerName?: string;
}) {
  return params.providerName !== "Azure";
}

export function supportsOpenAIResponsesSampling(
  model?: string,
  reasoningEffort?: string,
) {
  const capabilities = getOpenAIResponsesModelCapabilities(model);
  if (capabilities) {
    return (
      capabilities.reasoningEfforts.some((effort) => effort === "none") &&
      normalizeOpenAIResponsesReasoningEffort(reasoningEffort, model) === "none"
    );
  }
  const normalized = normalizeOpenAIModelName(model);
  const family = getOpenAIModelFamily(normalized);

  if (OPENAI_O_SERIES_REASONING_MODEL_FAMILIES.has(family)) {
    return false;
  }

  if (OPENAI_GPT_5_CHAT_MODEL_FAMILIES.has(family)) {
    return false;
  }

  if (
    (OPENAI_GPT_5_STANDARD_MODEL_FAMILIES.has(family) ||
      OPENAI_GPT_5_PRO_MODEL_FAMILIES.has(family)) &&
    !family.startsWith("gpt-5.4") &&
    !family.startsWith("gpt-5.5")
  ) {
    return false;
  }

  return true;
}

export function supportsOpenAIResponsesWebSearch(params: {
  model?: string;
  providerName?: string;
}) {
  const providerName = params.providerName?.trim().toLowerCase();
  const family = getOpenAIModelFamily(params.model);
  const supportsModel =
    family === "gpt-5.4" ||
    family === "gpt-5.4-mini" ||
    family === "gpt-5.4-nano" ||
    family === "gpt-5.4-pro" ||
    family === "gpt-5.5" ||
    family === "gpt-5.5-pro" ||
    OPENAI_GPT_56_MODEL_FAMILIES.has(family) ||
    OPENAI_GPT_6_MODEL_FAMILIES.has(family) ||
    family === "gpt-4.1" ||
    family === "gpt-4.1-mini" ||
    family === "gpt-4.1-nano";

  return (
    (!providerName || OPENAI_PROVIDER_NAMES.has(providerName)) && supportsModel
  );
}

function getSearchIntentText(input?: string) {
  const text = input?.trim();
  if (!text) {
    return "";
  }

  const attachmentStart = text.search(ATTACHMENT_WIRE_HEADER_PATTERN);

  if (attachmentStart < 0) {
    return text;
  }

  return text.slice(0, attachmentStart).trim();
}

export function shouldRequireOpenAIResponsesWebSearch(input?: string) {
  const normalized = getSearchIntentText(input).toLowerCase();
  if (!normalized) {
    return false;
  }

  return /(?:今天|今日|昨天|昨晚|明天|本周|本月|今年|现在|当前|实时|最新|最近|刚刚|新闻|大新闻|热搜|热点|发生了什么|价格|股价|汇率|天气|赛程|比分|结果|发布|更新|today|yesterday|tomorrow|this\s+(?:week|month|year)|latest|recent|current|currently|right\s+now|real[-\s]?time|live|news|headline|price|stock|exchange\s+rate|weather|schedule|score|release|released|update|updated)/i.test(
    normalized,
  );
}

export function shouldEnableOpenAIResponsesWebSearch(input?: string) {
  return shouldRequireOpenAIResponsesWebSearch(input);
}
