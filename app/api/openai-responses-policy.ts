import {
  applyOpenAIResponsesPromptCachePolicy,
  assertOpenAIResponsesReasoningContext,
  getOpenAIResponsesReasoningContexts,
  getOpenAIResponsesDeploymentContext,
  clampOpenAIResponsesMaxOutputTokens,
  cloneOpenAIResponsesInput,
  isGpt6Model,
  resolveOpenAIConfig,
  withLockedEffortUpdate,
  isOpenAIResponsesReasoningEffortForModel,
  type OpenAIDisabledFeatures,
  getConfiguredOpenAIResponsesReasoningEffort,
  type OpenAIResponsesReasoningEffort,
  type OpenAIResponsesReasoningEffortDefaults,
  normalizeOpenAIResponsesReasoningEffort,
  supportsOpenAIResponsesAdvancedFeatures,
  supportsOpenAIResponsesSampling,
  visitOpenAIResponsesInputParts,
  type OpenAIResponsesInputImageDetail,
  type OpenAIResponsesPromptCacheMode,
  type OpenAIResponsesReasoningContext,
  type OpenAIResponsesReasoningMode,
  type OpenAIResponsesTextVerbosity,
} from "../utils/openai-responses";

export type OpenAIResponsesAdminPolicy = {
  lockedFields: readonly string[];
  disabledFeatures?: OpenAIDisabledFeatures;
  temperature?: number;
  reasoningEffort?: OpenAIResponsesReasoningEffort;
  reasoningEffortDefaults?: OpenAIResponsesReasoningEffortDefaults;
  textVerbosity: OpenAIResponsesTextVerbosity;
  maxOutputTokens?: number;
  reasoningMode: OpenAIResponsesReasoningMode;
  reasoningContext: OpenAIResponsesReasoningContext;
  inputImageDetail: OpenAIResponsesInputImageDetail;
  promptCacheMode: OpenAIResponsesPromptCacheMode;
  promptCacheKey?: string;
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export class OpenAIUnsupportedParameterError extends Error {
  constructor(field: string) {
    super("Unsupported Responses parameter for the selected model: " + field);
    this.name = "OpenAIUnsupportedParameterError";
  }
}

export class OpenAIConfigurationUpdateError extends Error {
  constructor() {
    super(
      "Configuration updates require standard single-agent mode with truncation disabled.",
    );
    this.name = "OpenAIConfigurationUpdateError";
  }
}

export function enforceLockedOpenAIResponsesPolicy<T extends JsonRecord>(
  body: T,
  policy: OpenAIResponsesAdminPolicy,
): JsonRecord {
  const model = typeof body.model === "string" ? body.model : undefined;
  if (!supportsOpenAIResponsesAdvancedFeatures(model)) return body;

  const lockedFields = new Set(policy.lockedFields);
  const requestMode =
    isRecord(body.reasoning) && body.reasoning.mode === "pro"
      ? "pro"
      : "standard";
  const effective = resolveOpenAIConfig(
    {
      model,
      reasoningEffort: policy.reasoningEffort,
      reasoningMode: lockedFields.has("reasoningMode")
        ? policy.reasoningMode
        : requestMode,
    },
    policy.disabledFeatures,
  );
  const caps = effective.caps;
  if (caps && !caps.supportsUltrafast && body.service_tier === "ultrafast")
    throw new OpenAIUnsupportedParameterError("service_tier");
  const checkEffort = (effort: unknown) => {
    if (
      caps &&
      effort !== undefined &&
      (typeof effort !== "string" ||
        !isOpenAIResponsesReasoningEffortForModel(effort, model))
    )
      throw new OpenAIUnsupportedParameterError("reasoning.effort");
  };
  if (caps && body.reasoning !== undefined && !isRecord(body.reasoning))
    throw new OpenAIUnsupportedParameterError("reasoning");
  // Reject explicit unverified settings even when the administrator locks auto.
  if (isRecord(body.reasoning)) {
    checkEffort(body.reasoning.effort);
    if (
      caps &&
      body.reasoning.mode !== undefined &&
      body.reasoning.mode !== "standard" &&
      !(body.reasoning.mode === "pro" && caps.supportsPro)
    )
      throw new OpenAIUnsupportedParameterError("reasoning.mode");
    if (caps && body.reasoning.experimental !== undefined)
      throw new OpenAIUnsupportedParameterError("reasoning.experimental");
    assertOpenAIResponsesReasoningContext(
      model,
      body.reasoning.context as string | undefined,
    );
  }
  let result: JsonRecord = { ...body };
  // GPT-6 resolves the lock per target. GPT-5.6 inherits the public default
  // projected onto its supported efforts, as in the summary request resolver.
  const lockedEffort = lockedFields.has("reasoningEffort")
    ? isGpt6Model(model)
      ? getConfiguredOpenAIResponsesReasoningEffort(
          model,
          policy.reasoningEffortDefaults,
        )
      : effective.effort
    : undefined;
  if (isGpt6Model(model)) {
    const reasoning = isRecord(body.reasoning) ? { ...body.reasoning } : {};
    reasoning.effort =
      lockedEffort ??
      normalizeOpenAIResponsesReasoningEffort(
        typeof reasoning.effort === "string" ? reasoning.effort : undefined,
        model,
      );
    result.reasoning = reasoning;
    if (!supportsOpenAIResponsesSampling(model, String(reasoning.effort))) {
      for (const field of [
        "temperature",
        "top_p",
        "logprobs",
        "top_logprobs",
      ]) {
        delete result[field];
      }
      if (Array.isArray(body.include)) {
        const include = body.include.filter(
          (field) =>
            typeof field !== "string" || !field.split(".").includes("logprobs"),
        );
        if (include.length > 0) result.include = include;
        else delete result.include;
      }
    }
    if (
      typeof result.max_output_tokens === "number" &&
      Number.isFinite(result.max_output_tokens)
    ) {
      result.max_output_tokens = clampOpenAIResponsesMaxOutputTokens(
        result.max_output_tokens,
        model,
      );
    }
  } else if (lockedEffort) {
    result.reasoning = {
      ...(isRecord(body.reasoning) ? body.reasoning : {}),
      effort: lockedEffort,
    };
  }

  if (lockedFields.has("temperature")) {
    if (
      supportsOpenAIResponsesSampling(
        model,
        isRecord(result.reasoning)
          ? String(result.reasoning.effort)
          : undefined,
      ) &&
      typeof policy.temperature === "number" &&
      Number.isFinite(policy.temperature)
    ) {
      result.temperature = policy.temperature;
    } else {
      delete result.temperature;
    }
  }

  if (lockedFields.has("textVerbosity")) {
    const text = isRecord(body.text) ? { ...body.text } : {};
    text.verbosity = policy.textVerbosity;
    result.text = text;
  }

  if (lockedFields.has("max_output_tokens")) {
    if (
      typeof policy.maxOutputTokens === "number" &&
      Number.isFinite(policy.maxOutputTokens)
    ) {
      result.max_output_tokens = clampOpenAIResponsesMaxOutputTokens(
        policy.maxOutputTokens,
        model,
      );
    } else {
      delete result.max_output_tokens;
    }
  }

  if (
    lockedFields.has("reasoningMode") ||
    lockedFields.has("reasoningContext")
  ) {
    const reasoning = isRecord(result.reasoning) ? { ...result.reasoning } : {};
    if (lockedFields.has("reasoningMode")) {
      reasoning.mode = effective.mode;
    }
    if (lockedFields.has("reasoningContext")) {
      reasoning.context = getOpenAIResponsesDeploymentContext(
        model,
        policy.reasoningContext,
      );
    }
    result.reasoning = reasoning;
  }

  if (lockedFields.has("inputImageDetail")) {
    result.input = cloneOpenAIResponsesInput(body.input);
    visitOpenAIResponsesInputParts(result.input, (part) => {
      if (part.type === "input_image") {
        part.detail = policy.inputImageDetail;
      }
    });
  }

  const cacheModeLocked = lockedFields.has("promptCacheMode");
  if (!effective.cacheOptions) {
    delete result.prompt_cache_options;
    delete result.prompt_cache_key;
    result.input = cloneOpenAIResponsesInput(result.input);
    visitOpenAIResponsesInputParts(result.input, (part) => {
      delete part.prompt_cache_breakpoint;
    });
  } else if (cacheModeLocked) {
    result = applyOpenAIResponsesPromptCachePolicy(result, {
      mode: policy.promptCacheMode,
      key:
        typeof result.prompt_cache_key === "string"
          ? result.prompt_cache_key
          : undefined,
    });
  }

  if (
    effective.cacheOptions &&
    lockedFields.has("promptCacheKey") &&
    !(cacheModeLocked && policy.promptCacheMode === "disabled")
  ) {
    const promptCacheKey = policy.promptCacheKey?.trim();
    if (promptCacheKey) {
      result.prompt_cache_key = promptCacheKey;
    } else {
      delete result.prompt_cache_key;
    }
  }

  if (
    effective.canUpdate &&
    lockedEffort &&
    result.previous_response_id &&
    typeof result.input === "string"
  ) {
    result.input = [{ role: "user", content: result.input }];
  }
  if ((caps || lockedEffort) && Array.isArray(result.input)) {
    const supportsUpdate = effective.canUpdate;
    const multiAgent =
      isRecord(result.multi_agent) && result.multi_agent.enabled === true;
    const items = result.input.map((item) => {
      if (!isRecord(item)) throw new OpenAIUnsupportedParameterError("input");
      if (item.type !== "configuration_update") return item;
      if (!supportsUpdate || multiAgent || result.truncation === "auto") {
        throw new OpenAIConfigurationUpdateError();
      }
      if (
        item.reasoning !== undefined &&
        (!isRecord(item.reasoning) ||
          Object.keys(item.reasoning).some((field) => field !== "effort"))
      )
        throw new OpenAIUnsupportedParameterError(
          "configuration_update.reasoning",
        );
      if (!isRecord(item.reasoning) || item.reasoning.effort === undefined)
        return item;
      checkEffort(item.reasoning.effort);
      return {
        ...item,
        reasoning: {
          ...item.reasoning,
          effort:
            lockedEffort ??
            normalizeOpenAIResponsesReasoningEffort(
              typeof item.reasoning.effort === "string"
                ? item.reasoning.effort
                : undefined,
              model,
            ),
        },
      };
    });
    result.input =
      supportsUpdate &&
      lockedEffort &&
      result.previous_response_id &&
      !multiAgent &&
      result.truncation !== "auto"
        ? withLockedEffortUpdate(items, lockedEffort)
        : items;
  }

  if (isRecord(result.reasoning)) {
    if (caps?.supportsPro === false) delete result.reasoning.mode;
    assertOpenAIResponsesReasoningContext(
      model,
      result.reasoning.context as string | undefined,
    );
    if (getOpenAIResponsesReasoningContexts(model).length === 1) {
      delete result.reasoning.context;
    }
  }
  if (
    (isGpt6Model(model) || lockedFields.has("max_output_tokens")) &&
    typeof result.max_output_tokens === "number" &&
    Number.isFinite(result.max_output_tokens)
  ) {
    result.max_output_tokens = clampOpenAIResponsesMaxOutputTokens(
      result.max_output_tokens,
      model,
    );
    if (result.max_output_tokens === 0) delete result.max_output_tokens;
  }

  return result;
}
