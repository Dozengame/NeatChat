import { useId, useState } from "react";
import { ServiceProvider } from "@/app/constant";
import {
  DEFAULT_CONFIG,
  ModalConfigValidator,
  useAppConfig,
  type ConfigSource,
  type ModelConfig,
  type ModelConfigMeta,
} from "../store/config";
import { MODEL_CONFIG_FIELDS, useAccessStore } from "../store/access";

import Locale from "../locales";
import { IconButton } from "./button";
import { InputRange } from "./input-range";
import { ListItem, Select } from "./ui-lib";
import { useAllModels } from "../utils/hooks";
import { groupBy } from "lodash-es";
import styles from "./model-config.module.scss";
import { getModelProvider } from "../utils/model";
import {
  applyOpenAIResponsesModelConstraints,
  applyOpenAIResponsesContextOnModelChange,
  applyConfiguredOpenAIResponsesReasoningEffortDefault,
  filterOpenAIResponsesReasoningEfforts,
  getMaxOutputTokensForReasoningEffort,
  getOpenAIResponsesMaxOutputTokensLimit,
  getOpenAIResponsesReasoningContexts,
  getOpenAIConfigAdjustments,
  resolveOpenAIConfig,
  includeCurrentOpenAIResponsesReasoningEffort,
  isOpenAIResponsesAdvancedModelConfig,
  isOpenAIGpt5OrNewerModelConfig,
  isOpenAIResponsesReasoningModelConfig,
  isOpenAIResponsesTextVerbosityModelConfig,
  OPENAI_RESPONSES_DEFAULT_TEXT_VERBOSITY,
  supportsOpenAIResponsesSampling,
} from "../utils/openai-responses";
import {
  applyOpenAIImageGenerationDefaults,
  DALLE3_IMAGE_STYLES,
  getOpenAIImageGenerationOptions,
  isDalle3,
  isOpenAIImageGenerationModelConfig,
  normalizeOpenAIImageQuality,
  normalizeOpenAIImageSize,
} from "../utils/openai-image";
import type {
  OpenAIChatReasoningEffort,
  OpenAIConfigAdjustment,
  OpenAIResponsesInputImageDetail,
  OpenAIResponsesPromptCacheMode,
  OpenAIResponsesReasoningContext,
  OpenAIResponsesReasoningMode,
  OpenAIResponsesTextVerbosity,
} from "../utils/openai-responses";
import { resolveSummaryRequestConfig } from "../utils/summary-request";
import { getLockedReasoningContext } from "../utils/public-app-config";
import {
  getSummaryTriggerTokens,
  getEffectiveOpenAIInputBudget,
  resolveOpenAIContextBudget,
} from "../utils/context-budget";

const SOURCE_LABELS: Record<ConfigSource, string> = {
  admin_forced: Locale.Settings.GPT56Capabilities.ConfigSource.AdminForced,
  server_default: Locale.Settings.GPT56Capabilities.ConfigSource.ServerDefault,
  user_override: Locale.Settings.GPT56Capabilities.ConfigSource.UserOverride,
  conversation_override:
    Locale.Settings.GPT56Capabilities.ConfigSource.ConversationOverride,
  fallback: Locale.Settings.GPT56Capabilities.ConfigSource.Fallback,
};

const REASONING_LABELS: Record<OpenAIChatReasoningEffort, string> = {
  none: Locale.Settings.ReasoningEffort.None,
  minimal: Locale.Settings.ReasoningEffort.Minimal,
  low: Locale.Settings.ReasoningEffort.Low,
  medium: Locale.Settings.ReasoningEffort.Medium,
  high: Locale.Settings.ReasoningEffort.High,
  xhigh: Locale.Settings.ReasoningEffort.XHigh,
  max: Locale.Settings.ReasoningEffort.Max,
};

const TEXT_VERBOSITY_LABELS: Record<OpenAIResponsesTextVerbosity, string> = {
  low: Locale.Settings.TextVerbosity.Low,
  medium: Locale.Settings.TextVerbosity.Medium,
  high: Locale.Settings.TextVerbosity.High,
};

const REASONING_MODE_LABELS: Record<OpenAIResponsesReasoningMode, string> = {
  standard: Locale.Settings.GPT56Capabilities.ReasoningMode.Standard,
  pro: Locale.Settings.GPT56Capabilities.ReasoningMode.Pro,
};

const REASONING_CONTEXT_LABELS: Record<
  OpenAIResponsesReasoningContext,
  string
> = {
  auto: Locale.Settings.GPT56Capabilities.ReasoningContext.Auto,
  current_turn: Locale.Settings.GPT56Capabilities.ReasoningContext.CurrentTurn,
  all_turns: Locale.Settings.GPT56Capabilities.ReasoningContext.AllTurns,
};

const INPUT_IMAGE_DETAIL_LABELS: Record<
  OpenAIResponsesInputImageDetail,
  string
> = {
  low: Locale.Settings.GPT56Capabilities.InputImageDetail.Low,
  high: Locale.Settings.GPT56Capabilities.InputImageDetail.High,
  original: Locale.Settings.GPT56Capabilities.InputImageDetail.Original,
  auto: Locale.Settings.GPT56Capabilities.InputImageDetail.Auto,
};

const PROMPT_CACHE_MODE_LABELS: Record<OpenAIResponsesPromptCacheMode, string> =
  {
    disabled: Locale.Settings.GPT56Capabilities.PromptCacheMode.Disabled,
    implicit: Locale.Settings.GPT56Capabilities.PromptCacheMode.Implicit,
    explicit: Locale.Settings.GPT56Capabilities.PromptCacheMode.Explicit,
  };

const ADJUSTMENT_VALUES: Record<
  OpenAIConfigAdjustment["field"],
  Record<string, string>
> = {
  reasoningEffort: REASONING_LABELS,
  reasoningMode: REASONING_MODE_LABELS,
  reasoningContext: REASONING_CONTEXT_LABELS,
  promptCacheMode: {
    ...PROMPT_CACHE_MODE_LABELS,
    omitted: Locale.Settings.ModelGroups.Omitted,
  },
  configuration_update: {
    enabled: Locale.Settings.ModelGroups.Enabled,
    disabled: Locale.Settings.ModelGroups.Disabled,
  },
};

function adjustmentValue(
  field: OpenAIConfigAdjustment["field"],
  value: string,
) {
  const labels = ADJUSTMENT_VALUES[field];
  return Object.prototype.hasOwnProperty.call(labels, value)
    ? labels[value]
    : value;
}

function ContextBudgetInput(props: {
  budget: number;
  onCommit: (budget: number) => void;
}) {
  const errorId = useId();
  const [invalid, setInvalid] = useState(false);
  return (
    <div className={styles["budget-field"]}>
      <input
        aria-label={Locale.Settings.ContextBudget.Title}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        defaultValue={props.budget}
        onChange={() => setInvalid(false)}
        onBlur={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (!Number.isSafeInteger(next) || next < 1) {
            setInvalid(true);
            return;
          }
          if (next !== props.budget) props.onCommit(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape" && invalid) {
            event.stopPropagation();
            event.currentTarget.value = String(props.budget);
            setInvalid(false);
          }
        }}
      />
      {invalid && (
        <span id={errorId} role="alert">
          {Locale.Settings.ContextBudget.Invalid}
        </span>
      )}
    </div>
  );
}

function LockIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2M8 10v2" />
    </svg>
  );
}

export function ModelConfigList(props: {
  modelConfig: ModelConfig;
  updateConfig: (updater: (config: ModelConfig) => void) => void;
  modelConfigMeta?: ModelConfigMeta;
  markOverride?: (fields: string[]) => void;
  clearOverride?: (fields: string[]) => void;
}) {
  return useModelConfigListView(props);
}

function useModelConfigListView(props: {
  modelConfig: ModelConfig;
  updateConfig: (updater: (config: ModelConfig) => void) => void;
  modelConfigMeta?: ModelConfigMeta;
  markOverride?: (fields: string[]) => void;
  clearOverride?: (fields: string[]) => void;
}) {
  const accessStore = useAccessStore();
  const appConfig = useAppConfig();
  const modelConfigMeta =
    props.modelConfigMeta ?? appConfig.modelConfigMeta ?? {};
  const lockedFields = new Set(accessStore.lockedFields ?? []);
  const serverConfigurableFields = new Set<string>(MODEL_CONFIG_FIELDS);
  const allowedModels = new Set(accessStore.allowedModels ?? []);
  const isLocked = (field: string) =>
    modelConfigMeta[field]?.locked ||
    (serverConfigurableFields.has(field) && lockedFields.has(field));
  const sourceText = (field: string) =>
    SOURCE_LABELS[
      isLocked(field)
        ? "admin_forced"
        : modelConfigMeta[field]?.source ?? "fallback"
    ];
  const updateUnlocked = (
    fields: string[],
    updater: (config: ModelConfig) => void,
  ) => {
    if (fields.some((field) => isLocked(field))) return;
    props.updateConfig(updater);
    props.markOverride?.(fields);
  };
  const allModels = useAllModels();
  const availableModels = allModels.filter(
    (v) =>
      v.available &&
      (allowedModels.size === 0 ||
        allowedModels.has(`${v.name}@${v.provider?.providerName}`)),
  );
  const groupModels = groupBy(availableModels, "provider.providerName");
  const value = `${props.modelConfig.model}@${props.modelConfig?.providerName}`;
  const persistedCompressModelValue =
    props.modelConfig.compressModel && props.modelConfig.compressProviderName
      ? `${props.modelConfig.compressModel}@${props.modelConfig.compressProviderName}`
      : "";
  const summarySelectionLocked = isLocked("model") || isLocked("providerName");
  const persistedSummaryModel = allModels.find(
    (model) =>
      `${model.name}@${model.provider?.providerName}` ===
      persistedCompressModelValue,
  );
  const persistedSummaryModelSelectable =
    !!persistedCompressModelValue &&
    !!persistedSummaryModel?.available &&
    !isOpenAIImageGenerationModelConfig({
      model: props.modelConfig.compressModel,
      providerName: props.modelConfig.compressProviderName,
    }) &&
    (allowedModels.size === 0 ||
      allowedModels.has(persistedCompressModelValue));
  const showUnavailableSummaryOverride =
    !summarySelectionLocked &&
    !!persistedCompressModelValue &&
    !persistedSummaryModelSelectable;
  const compressModelValue = summarySelectionLocked
    ? ""
    : persistedCompressModelValue;
  const summaryDefault = resolveSummaryRequestConfig({
    targetModelConfig: {
      ...props.modelConfig,
      compressModel: "",
      compressProviderName: "",
    },
    fallbackModelConfig: appConfig.modelConfig,
    publicConfig: appConfig.serverConfigSnapshot,
  });
  const [summaryDefaultModel, summaryDefaultProvider] = getModelProvider(
    summaryDefault.defaultModelRef,
  );
  const summaryDefaultDisplayModel =
    allModels.find(
      (model) =>
        model.name === summaryDefaultModel &&
        model.provider?.providerName === summaryDefaultProvider,
    )?.displayName ?? summaryDefaultModel;
  const summaryDefaultLabel = `${summaryDefaultDisplayModel}(${summaryDefaultProvider})`;
  const isOpenAIGpt5OrNewer = isOpenAIGpt5OrNewerModelConfig({
    model: props.modelConfig.model,
    providerName: props.modelConfig?.providerName,
  });
  const supportsReasoning = isOpenAIResponsesReasoningModelConfig({
    model: props.modelConfig.model,
    providerName: props.modelConfig?.providerName,
  });
  const supportsTextVerbosity = isOpenAIResponsesTextVerbosityModelConfig({
    model: props.modelConfig.model,
    providerName: props.modelConfig?.providerName,
  });
  const supportsAdvancedResponses = isOpenAIResponsesAdvancedModelConfig({
    model: props.modelConfig.model,
    providerName: props.modelConfig?.providerName,
  });
  const normalizedProviderName = props.modelConfig?.providerName
    ?.trim()
    .toLowerCase();
  const isOpenAIProvider =
    !normalizedProviderName ||
    normalizedProviderName === ServiceProvider.OpenAI.toLowerCase() ||
    normalizedProviderName === "chatgpt";
  const supportsSamplingControls =
    !isOpenAIProvider ||
    supportsOpenAIResponsesSampling(
      props.modelConfig.model,
      props.modelConfig.reasoningEffort,
    );
  const isOpenAIImageGeneration = isOpenAIImageGenerationModelConfig({
    model: props.modelConfig.model,
    providerName: props.modelConfig?.providerName,
  });
  const isDalle3Model = isDalle3(props.modelConfig.model);
  const imageOptions = getOpenAIImageGenerationOptions(props.modelConfig.model);
  const imageSizeOptions = imageOptions.sizes;
  const imageQualityOptions = imageOptions.qualities;
  const currentImageSize = normalizeOpenAIImageSize(
    props.modelConfig.model,
    props.modelConfig.size,
  );
  const currentImageQuality = normalizeOpenAIImageQuality(
    props.modelConfig.model,
    props.modelConfig.quality,
  );
  const reasoningEffortOptions = filterOpenAIResponsesReasoningEfforts(
    props.modelConfig.model,
    accessStore.serverConfigSnapshot?.reasoningEffortAllowlist,
  );
  const snapshot = accessStore.serverConfigSnapshot;
  const resolved = resolveOpenAIConfig(
    props.modelConfig,
    snapshot?.openaiDisabledFeatures,
  );
  const profile = resolved.caps;
  const reasoningEffort = resolved.effort;
  const visibleReasoningEffortOptions =
    includeCurrentOpenAIResponsesReasoningEffort(
      reasoningEffortOptions,
      reasoningEffort,
    );
  const getReasoningMaxOutputTokens = (effort: OpenAIChatReasoningEffort) =>
    accessStore.openaiMaxOutputTokens ??
    getMaxOutputTokensForReasoningEffort(effort);
  const forcedMaxOutputTokens =
    typeof accessStore.openaiMaxOutputTokens === "number";
  const maxOutputTokensValue =
    accessStore.openaiMaxOutputTokens ?? props.modelConfig.max_output_tokens;
  const maxOutputTokensLimit = getOpenAIResponsesMaxOutputTokensLimit(
    props.modelConfig.model,
  );
  const textVerbosity = (props.modelConfig.textVerbosity ||
    accessStore.openaiTextVerbosity ||
    OPENAI_RESPONSES_DEFAULT_TEXT_VERBOSITY) as OpenAIResponsesTextVerbosity;

  const reasoningMode = profile
    ? resolved.mode
    : ModalConfigValidator.reasoningMode(props.modelConfig.reasoningMode ?? "");
  const reasoningContext = profile
    ? resolved.context
    : props.modelConfig.reasoningContext ?? "auto";
  const deploymentBudget =
    accessStore.serverConfigSnapshot?.defaults.contextBudgetTokens;
  const contextBudget = isLocked("historyMessageCount")
    ? 0
    : resolveOpenAIContextBudget(
        { ...props.modelConfig, reasoningContext },
        modelConfigMeta,
        deploymentBudget,
      );
  const usesFullHistory =
    supportsAdvancedResponses && reasoningContext === "all_turns";
  const noHistory =
    contextBudget === 0 && props.modelConfig.historyMessageCount === 0;
  const reasoningContextOptions = getOpenAIResponsesReasoningContexts(
    props.modelConfig.model,
  );
  const inputImageDetail = ModalConfigValidator.inputImageDetail(
    props.modelConfig.inputImageDetail ?? "",
  );
  const promptCacheMode = ModalConfigValidator.promptCacheMode(
    props.modelConfig.promptCacheMode ?? "",
  );
  const promptCacheKey = ModalConfigValidator.promptCacheKey(
    props.modelConfig.promptCacheKey ?? "",
  );
  const groups = Locale.Settings.ModelGroups;
  const capabilities = Locale.Settings.GPT56Capabilities;
  const mode = Locale.Settings.HistoryMode;
  const onlyAuto = reasoningContextOptions.length === 1;
  const cacheDisabled = !resolved.cacheOptions;
  const adjustments = profile
    ? getOpenAIConfigAdjustments(props.modelConfig, snapshot)
    : [];
  const adjustmentLabels = {
    reasoningEffort: Locale.Settings.ReasoningEffort.Title,
    reasoningMode: capabilities.ReasoningMode.Title,
    reasoningContext: capabilities.ReasoningContext.Title,
    promptCacheMode: capabilities.PromptCacheMode.Title,
    configuration_update: groups.ConfigurationUpdate,
  };

  const modelSelector = (
    <Select
      aria-label={Locale.Settings.Model}
      value={value}
      align="left"
      disabled={isLocked("model") || isLocked("providerName")}
      onChange={(e) => {
        if (isLocked("model") || isLocked("providerName")) return;
        const [model, providerName] = getModelProvider(e.currentTarget.value);
        updateUnlocked(["model", "providerName"], (config) => {
          const { model: oldModel, providerName: oldProvider } = config;
          config.model = ModalConfigValidator.model(model);
          config.providerName = providerName as ServiceProvider;
          applyOpenAIResponsesContextOnModelChange(
            config,
            oldModel,
            oldProvider,
            getLockedReasoningContext(accessStore.serverConfigSnapshot),
          );
          applyConfiguredOpenAIResponsesReasoningEffortDefault({
            config,
            configMeta: modelConfigMeta,
            defaults: accessStore.serverConfigSnapshot?.reasoningEffortDefaults,
          });
          applyOpenAIResponsesModelConstraints(config);
          applyOpenAIImageGenerationDefaults(config);
        });
      }}
    >
      {Object.keys(groupModels).map((providerName) => (
        <optgroup label={providerName} key={providerName}>
          {groupModels[providerName].map((v) => (
            <option
              value={`${v.name}@${v.provider?.providerName}`}
              key={`${v.name}@${v.provider?.providerName}`}
            >
              {v.displayName}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
  if (isOpenAIImageGeneration) {
    return (
      <>
        <ListItem title={Locale.Settings.Model} subTitle={sourceText("model")}>
          {modelSelector}
        </ListItem>
        <ListItem
          title={Locale.Settings.ImageGeneration.Size}
          subTitle={sourceText("size")}
        >
          <Select
            aria-label={Locale.Settings.ImageGeneration.Size}
            disabled={isLocked("size")}
            value={currentImageSize}
            onChange={(e) => {
              updateUnlocked(["size"], (config) => {
                config.size = e.currentTarget.value as typeof config.size;
              });
            }}
          >
            {imageSizeOptions.map((size) => (
              <option value={size} key={size}>
                {Locale.Settings.ImageGeneration.SizeOption(size)}
              </option>
            ))}
          </Select>
        </ListItem>
        {imageQualityOptions.length > 0 && (
          <ListItem
            title={Locale.Settings.ImageGeneration.Quality}
            subTitle={sourceText("quality")}
          >
            <Select
              aria-label={Locale.Settings.ImageGeneration.Quality}
              disabled={isLocked("quality")}
              value={currentImageQuality}
              onChange={(e) => {
                updateUnlocked(["quality"], (config) => {
                  config.quality = e.currentTarget
                    .value as typeof config.quality;
                });
              }}
            >
              {imageQualityOptions.map((quality) => (
                <option value={quality} key={quality}>
                  {Locale.Settings.ImageGeneration.QualityOption(quality)}
                </option>
              ))}
            </Select>
          </ListItem>
        )}
        {isDalle3Model && (
          <ListItem
            title={Locale.SdPanel.ImageStyle}
            subTitle={sourceText("style")}
          >
            <Select
              aria-label={Locale.SdPanel.ImageStyle}
              disabled={isLocked("style")}
              value={props.modelConfig.style ?? "vivid"}
              onChange={(e) => {
                updateUnlocked(["style"], (config) => {
                  config.style = e.currentTarget.value as typeof config.style;
                });
              }}
            >
              {DALLE3_IMAGE_STYLES.map((style) => (
                <option value={style} key={style}>
                  {style}
                </option>
              ))}
            </Select>
          </ListItem>
        )}
      </>
    );
  }

  // Other providers keep their flat list. GPT-6 moves managed values into
  // their own section without constructing another set of controls.
  const rows = {
    answers: [] as JSX.Element[],
    memory: [] as JSX.Element[],
    advanced: [] as JSX.Element[],
    managed: [] as JSX.Element[],
  };
  function addSetting(
    group: "answers" | "memory" | "advanced",
    item: {
      field: keyof ModelConfig;
      title: string;
      description?: string;
      value: string | number;
      single?: boolean;
      locked?: boolean;
      className?: string;
      editor: JSX.Element;
    },
  ) {
    const locked = item.locked ?? isLocked(item.field);
    const readOnly = profile && (locked || item.single);
    const section = !profile ? "answers" : locked ? "managed" : group;
    const source = locked ? SOURCE_LABELS.admin_forced : sourceText(item.field);
    rows[section].push(
      <ListItem
        key={item.field}
        className={item.className}
        title={item.title}
        subTitle={
          <span className={styles["setting-description"]}>
            {item.description}
            <span className={styles["setting-source"]}>
              {locked && <LockIcon />}
              {source}
            </span>
          </span>
        }
      >
        {readOnly ? (
          <output
            className={styles["setting-value"]}
            aria-label={item.title}
            aria-live="off"
          >
            {item.value}
          </output>
        ) : (
          item.editor
        )}
      </ListItem>,
    );
  }

  addSetting("answers", {
    field: "model",
    title: Locale.Settings.Model,
    value:
      availableModels.find(
        (model) => `${model.name}@${model.provider?.providerName}` === value,
      )?.displayName ?? props.modelConfig.model,
    single:
      availableModels.length === 1 &&
      availableModels[0].name === props.modelConfig.model,
    locked: summarySelectionLocked,
    editor: modelSelector,
  });

  if (supportsReasoning && visibleReasoningEffortOptions.length > 0) {
    addSetting("answers", {
      field: "reasoningEffort",
      title: Locale.Settings.ReasoningEffort.Title,
      description: Locale.Settings.ReasoningEffort.SubTitle,
      value: REASONING_LABELS[reasoningEffort],
      single:
        visibleReasoningEffortOptions.length === 1 ||
        reasoningEffortOptions.length === 0,
      editor: (
        <Select
          aria-label={Locale.Settings.ReasoningEffort.Title}
          value={reasoningEffort}
          disabled={
            isLocked("reasoningEffort") || reasoningEffortOptions.length === 0
          }
          onChange={(e) => {
            updateUnlocked(["reasoningEffort"], (config) => {
              const effort = e.currentTarget.value as OpenAIChatReasoningEffort;
              config.reasoningEffort = effort;
              delete config.preferredReasoningEffort;
              if (
                !isLocked("max_output_tokens") &&
                (!profile ||
                  (modelConfigMeta.max_output_tokens?.source !==
                    "user_override" &&
                    modelConfigMeta.max_output_tokens?.source !==
                      "conversation_override"))
              ) {
                config.max_output_tokens = getReasoningMaxOutputTokens(effort);
              }
            });
          }}
        >
          {visibleReasoningEffortOptions.map((effort) => (
            <option
              value={effort}
              key={effort}
              disabled={
                !reasoningEffortOptions.some(
                  (allowedEffort) => allowedEffort === effort,
                )
              }
            >
              {REASONING_LABELS[effort]}
            </option>
          ))}
        </Select>
      ),
    });
  }
  if (supportsTextVerbosity) {
    addSetting("answers", {
      field: "textVerbosity",
      title: Locale.Settings.TextVerbosity.Title,
      description: Locale.Settings.TextVerbosity.SubTitle,
      value: TEXT_VERBOSITY_LABELS[textVerbosity],
      editor: (
        <Select
          aria-label={Locale.Settings.TextVerbosity.Title}
          value={textVerbosity}
          disabled={isLocked("textVerbosity")}
          onChange={(e) => {
            updateUnlocked(["textVerbosity"], (config) => {
              config.textVerbosity = ModalConfigValidator.textVerbosity(
                e.currentTarget.value,
              );
            });
          }}
        >
          {(["low", "medium", "high"] as const).map((verbosity) => (
            <option value={verbosity} key={verbosity}>
              {TEXT_VERBOSITY_LABELS[verbosity]}
            </option>
          ))}
        </Select>
      ),
    });
  }
  if (supportsAdvancedResponses) {
    addSetting("advanced", {
      field: "reasoningMode",
      title: capabilities.ReasoningMode.Title,
      description:
        profile?.supportsPro === false
          ? capabilities.ReasoningMode.StandardOnly
          : capabilities.ReasoningMode.SubTitle,
      value: REASONING_MODE_LABELS[reasoningMode],
      single: profile?.supportsPro === false,
      editor: (
        <Select
          className={styles["gpt56-capability-select"]}
          aria-label={Locale.Settings.GPT56Capabilities.ReasoningMode.Title}
          value={reasoningMode}
          disabled={isLocked("reasoningMode")}
          onChange={(e) => {
            updateUnlocked(["reasoningMode"], (config) => {
              delete config.preferredReasoningMode;
              config.reasoningMode = ModalConfigValidator.reasoningMode(
                e.currentTarget.value,
              );
            });
          }}
        >
          {(["standard", "pro"] as const).map((mode) => (
            <option value={mode} key={mode}>
              {REASONING_MODE_LABELS[mode]}
            </option>
          ))}
        </Select>
      ),
    });
    addSetting("advanced", {
      field: "reasoningContext",
      title: capabilities.ReasoningContext.Title,
      description: onlyAuto
        ? capabilities.ReasoningContext.AutoOnly
        : capabilities.ReasoningContext.SubTitle,
      value: REASONING_CONTEXT_LABELS[reasoningContext],
      single: onlyAuto,
      editor: (
        <Select
          className={styles["gpt56-capability-select"]}
          aria-label={Locale.Settings.GPT56Capabilities.ReasoningContext.Title}
          value={reasoningContext}
          disabled={isLocked("reasoningContext")}
          onChange={(e) => {
            updateUnlocked(["reasoningContext"], (config) => {
              delete config.preferredReasoningContext;
              config.reasoningContext = ModalConfigValidator.reasoningContext(
                e.currentTarget.value,
              );
            });
          }}
        >
          {reasoningContextOptions.map((context) => (
            <option value={context} key={context}>
              {REASONING_CONTEXT_LABELS[context]}
            </option>
          ))}
        </Select>
      ),
    });
    addSetting("advanced", {
      field: "inputImageDetail",
      title: capabilities.InputImageDetail.Title,
      description: capabilities.InputImageDetail.SubTitle,
      value: INPUT_IMAGE_DETAIL_LABELS[inputImageDetail],
      editor: (
        <Select
          className={styles["gpt56-capability-select"]}
          aria-label={Locale.Settings.GPT56Capabilities.InputImageDetail.Title}
          value={inputImageDetail}
          disabled={isLocked("inputImageDetail")}
          onChange={(e) => {
            updateUnlocked(["inputImageDetail"], (config) => {
              config.inputImageDetail = ModalConfigValidator.inputImageDetail(
                e.currentTarget.value,
              );
            });
          }}
        >
          {(["low", "high", "original", "auto"] as const).map((detail) => (
            <option value={detail} key={detail}>
              {INPUT_IMAGE_DETAIL_LABELS[detail]}
            </option>
          ))}
        </Select>
      ),
    });
    if (!cacheDisabled) {
      addSetting("advanced", {
        field: "promptCacheMode",
        title: capabilities.PromptCacheMode.Title,
        description: capabilities.PromptCacheMode.SubTitle,
        value: PROMPT_CACHE_MODE_LABELS[promptCacheMode],
        editor: (
          <Select
            className={styles["gpt56-capability-select"]}
            aria-label={Locale.Settings.GPT56Capabilities.PromptCacheMode.Title}
            value={promptCacheMode}
            disabled={isLocked("promptCacheMode")}
            onChange={(e) => {
              updateUnlocked(["promptCacheMode"], (config) => {
                config.promptCacheMode = ModalConfigValidator.promptCacheMode(
                  e.currentTarget.value,
                );
              });
            }}
          >
            {(["disabled", "implicit", "explicit"] as const).map((mode) => (
              <option value={mode} key={mode}>
                {PROMPT_CACHE_MODE_LABELS[mode]}
              </option>
            ))}
          </Select>
        ),
      });
      if (!profile || promptCacheMode !== "disabled") {
        addSetting("advanced", {
          field: "promptCacheKey",
          title: capabilities.PromptCacheKey.Title,
          description: capabilities.PromptCacheKey.SubTitle,
          value: promptCacheKey || groups.Empty,
          editor: (
            <input
              aria-label={
                Locale.Settings.GPT56Capabilities.PromptCacheKey.Title
              }
              type="text"
              value={promptCacheKey}
              disabled={
                isLocked("promptCacheKey") || promptCacheMode === "disabled"
              }
              onChange={(e) => {
                updateUnlocked(["promptCacheKey"], (config) => {
                  config.promptCacheKey = e.currentTarget.value;
                });
              }}
            />
          ),
        });
      }
    }
  }
  if (supportsSamplingControls) {
    addSetting("advanced", {
      field: "temperature",
      title: Locale.Settings.Temperature.Title,
      description: Locale.Settings.Temperature.SubTitle,
      value: props.modelConfig.temperature?.toFixed(1) ?? groups.Empty,
      editor: (
        <InputRange
          aria={Locale.Settings.Temperature.Title}
          value={props.modelConfig.temperature?.toFixed(1)}
          min="0"
          max="1"
          step="0.1"
          disabled={isLocked("temperature")}
          onChange={(e) => {
            updateUnlocked(["temperature"], (config) => {
              config.temperature = ModalConfigValidator.temperature(
                e.currentTarget.valueAsNumber,
              );
            });
          }}
        />
      ),
    });
    addSetting("advanced", {
      field: "top_p",
      title: Locale.Settings.TopP.Title,
      description: Locale.Settings.TopP.SubTitle,
      value: (props.modelConfig.top_p ?? 1).toFixed(1),
      editor: (
        <InputRange
          aria={Locale.Settings.TopP.Title}
          value={(props.modelConfig.top_p ?? 1).toFixed(1)}
          min="0"
          max="1"
          step="0.1"
          onChange={(e) => {
            updateUnlocked(["top_p"], (config) => {
              config.top_p = ModalConfigValidator.top_p(
                e.currentTarget.valueAsNumber,
              );
            });
          }}
        />
      ),
    });
  }
  addSetting("advanced", {
    field: "max_output_tokens",
    title: Locale.Settings.MaxTokens.Title,
    description: Locale.Settings.MaxTokens.SubTitle,
    value: Math.min(maxOutputTokensValue, maxOutputTokensLimit),
    locked: forcedMaxOutputTokens || isLocked("max_output_tokens"),
    editor: (
      <input
        aria-label={Locale.Settings.MaxTokens.Title}
        type="number"
        min={1024}
        max={maxOutputTokensLimit}
        value={Math.min(maxOutputTokensValue, maxOutputTokensLimit)}
        disabled={forcedMaxOutputTokens || isLocked("max_output_tokens")}
        onChange={(e) => {
          if (forcedMaxOutputTokens || isLocked("max_output_tokens")) return;
          updateUnlocked(["max_output_tokens"], (config) => {
            config.max_output_tokens = ModalConfigValidator.max_output_tokens(
              e.currentTarget.valueAsNumber,
              config.model,
            );
          });
        }}
      />
    ),
  });
  if (props.modelConfig?.providerName !== ServiceProvider.Google) {
    if (!isOpenAIGpt5OrNewer && !supportsReasoning) {
      addSetting("advanced", {
        field: "presence_penalty",
        title: Locale.Settings.PresencePenalty.Title,
        description: Locale.Settings.PresencePenalty.SubTitle,
        value: props.modelConfig.presence_penalty,
        editor: (
          <InputRange
            aria={Locale.Settings.PresencePenalty.Title}
            value={props.modelConfig.presence_penalty?.toFixed(1)}
            min="-2"
            max="2"
            step="0.1"
            onChange={(e) => {
              props.updateConfig((config) => {
                config.presence_penalty = ModalConfigValidator.presence_penalty(
                  e.currentTarget.valueAsNumber,
                );
              });
              props.markOverride?.(["presence_penalty"]);
            }}
          />
        ),
      });
      addSetting("advanced", {
        field: "frequency_penalty",
        title: Locale.Settings.FrequencyPenalty.Title,
        description: Locale.Settings.FrequencyPenalty.SubTitle,
        value: props.modelConfig.frequency_penalty,
        editor: (
          <InputRange
            aria={Locale.Settings.FrequencyPenalty.Title}
            value={props.modelConfig.frequency_penalty?.toFixed(1)}
            min="-2"
            max="2"
            step="0.1"
            onChange={(e) => {
              props.updateConfig((config) => {
                config.frequency_penalty =
                  ModalConfigValidator.frequency_penalty(
                    e.currentTarget.valueAsNumber,
                  );
              });
              props.markOverride?.(["frequency_penalty"]);
            }}
          />
        ),
      });
    }
    addSetting("advanced", {
      field: "enableInjectSystemPrompts",
      title: Locale.Settings.InjectSystemPrompts.Title,
      description: Locale.Settings.InjectSystemPrompts.SubTitle,
      value: props.modelConfig.enableInjectSystemPrompts
        ? groups.Enabled
        : groups.Disabled,
      editor: (
        <input
          aria-label={Locale.Settings.InjectSystemPrompts.Title}
          type="checkbox"
          checked={props.modelConfig.enableInjectSystemPrompts}
          disabled={isLocked("enableInjectSystemPrompts")}
          onChange={(e) => {
            updateUnlocked(["enableInjectSystemPrompts"], (config) => {
              config.enableInjectSystemPrompts = e.currentTarget.checked;
            });
          }}
        />
      ),
    });
    addSetting("advanced", {
      field: "template",
      title: Locale.Settings.InputTemplate.Title,
      description: Locale.Settings.InputTemplate.SubTitle,
      value: props.modelConfig.template || groups.Empty,
      editor: (
        <input
          aria-label={Locale.Settings.InputTemplate.Title}
          type="text"
          value={props.modelConfig.template}
          disabled={isLocked("template")}
          onChange={(e) => {
            updateUnlocked(["template"], (config) => {
              config.template = e.currentTarget.value;
            });
          }}
        />
      ),
    });
  }

  if (usesFullHistory && noHistory) {
    // all_turns treats every positive count alike. Only restoring history
    // changes the request here; a token budget or count slider would mislead.
    addSetting("memory", {
      field: "historyMessageCount",
      title: mode.Title,
      description: mode.OffHint,
      value: mode.Off,
      editor: (
        <IconButton
          text={mode.Restore}
          aria={mode.Restore}
          bordered
          disabled={isLocked("historyMessageCount")}
          onClick={() => {
            updateUnlocked(["historyMessageCount"], (config) => {
              config.historyMessageCount =
                DEFAULT_CONFIG.modelConfig.historyMessageCount;
            });
          }}
        />
      ),
    });
  } else if (profile) {
    const modeLocked =
      !usesFullHistory &&
      (deploymentBudget === 0 ||
        isLocked("historyMessageCount") ||
        isLocked("historyMode"));
    addSetting("memory", {
      field: "historyMode",
      title: mode.Title,
      description: usesFullHistory ? mode.FullHint : undefined,
      locked: modeLocked,
      single: usesFullHistory,
      value: usesFullHistory
        ? mode.Full
        : contextBudget > 0
        ? mode.Tokens
        : mode.Count,
      editor: (
        <Select
          aria-label={mode.Title}
          value={contextBudget > 0 ? "tokens" : "count"}
          onChange={(event) => {
            const next =
              event.currentTarget.value === "count" ? "count" : "tokens";
            updateUnlocked(["historyMode"], (config) => {
              config.historyMode = next;
            });
          }}
        >
          <option value="tokens">{mode.Tokens}</option>
          <option value="count">{mode.Count}</option>
        </Select>
      ),
    });
  }
  if (contextBudget > 0) {
    const effective = getEffectiveOpenAIInputBudget(
      props.modelConfig.model,
      maxOutputTokensValue,
      contextBudget,
    );
    addSetting("memory", {
      field: "contextBudgetTokens",
      title: Locale.Settings.ContextBudget.Title,
      description: Locale.Settings.ContextBudget.SubTitle(
        effective,
        getSummaryTriggerTokens(effective),
        props.modelConfig.sendMemory,
      ),
      className: styles["context-budget-item"],
      value: contextBudget,
      editor: (
        <ContextBudgetInput
          key={contextBudget}
          budget={contextBudget}
          onCommit={(budget) => {
            updateUnlocked(["contextBudgetTokens"], (config) => {
              config.contextBudgetTokens = budget;
            });
          }}
        />
      ),
    });
  } else if (!usesFullHistory) {
    addSetting("memory", {
      field: "historyMessageCount",
      title: Locale.Settings.HistoryCount.Title,
      description: Locale.Settings.HistoryCount.SubTitle,
      value: props.modelConfig.historyMessageCount,
      editor: (
        <InputRange
          aria={Locale.Settings.HistoryCount.Title}
          title={props.modelConfig.historyMessageCount.toString()}
          value={props.modelConfig.historyMessageCount}
          min="0"
          max="64"
          step="1"
          disabled={isLocked("historyMessageCount")}
          onChange={(e) => {
            updateUnlocked(["historyMessageCount"], (config) => {
              config.historyMessageCount = e.target.valueAsNumber;
            });
          }}
        />
      ),
    });
    if (!noHistory && (!profile || props.modelConfig.sendMemory)) {
      addSetting("memory", {
        field: "compressMessageLengthThreshold",
        title: Locale.Settings.CompressThreshold.Title,
        description: Locale.Settings.CompressThreshold.SubTitle,
        value: props.modelConfig.compressMessageLengthThreshold,
        editor: (
          <input
            aria-label={Locale.Settings.CompressThreshold.Title}
            type="number"
            min={500}
            max={4000}
            value={props.modelConfig.compressMessageLengthThreshold}
            disabled={isLocked("compressMessageLengthThreshold")}
            onChange={(e) => {
              updateUnlocked(["compressMessageLengthThreshold"], (config) => {
                config.compressMessageLengthThreshold =
                  ModalConfigValidator.compressMessageLengthThreshold(
                    e.currentTarget.valueAsNumber,
                  );
              });
            }}
          />
        ),
      });
    }
  }
  if (!noHistory && (!profile || !usesFullHistory)) {
    addSetting("memory", {
      field: "sendMemory",
      title: Locale.Memory.Title,
      description: Locale.Memory.Send,
      value: props.modelConfig.sendMemory ? groups.Enabled : groups.Disabled,
      editor: (
        <input
          aria-label={Locale.Memory.Title}
          type="checkbox"
          checked={props.modelConfig.sendMemory}
          disabled={isLocked("sendMemory")}
          onChange={(e) => {
            const checked = e.currentTarget.checked;
            updateUnlocked(["sendMemory"], (config) => {
              config.sendMemory = checked;
            });
          }}
        />
      ),
    });
  }

  addSetting("memory", {
    field: "compressModel",
    title: Locale.Settings.CompressModel.Title,
    description:
      noHistory ||
      (profile && (usesFullHistory || !props.modelConfig.sendMemory))
        ? Locale.Settings.CompressModel.TitlesOnly
        : Locale.Settings.CompressModel.SubTitle,
    className: styles["summary-model-item"],
    locked: summarySelectionLocked,
    value: Locale.Settings.CompressModel.FollowDefault(summaryDefaultLabel),
    editor: (
      <Select
        className={styles["select-compress-model"]}
        aria-label={Locale.Settings.CompressModel.Title}
        value={compressModelValue}
        disabled={summarySelectionLocked}
        onChange={(e) => {
          if (summarySelectionLocked) return;
          if (!e.currentTarget.value) {
            props.updateConfig((config) => {
              config.compressModel = "";
              config.compressProviderName = "";
            });
            props.clearOverride?.(["compressModel", "compressProviderName"]);
            return;
          }
          const [model, providerName] = getModelProvider(e.currentTarget.value);
          props.updateConfig((config) => {
            config.compressModel = ModalConfigValidator.model(model);
            config.compressProviderName = providerName as ServiceProvider;
          });
          props.markOverride?.(["compressModel", "compressProviderName"]);
        }}
      >
        <option value="">
          {Locale.Settings.CompressModel.FollowDefault(summaryDefaultLabel)}
        </option>
        {showUnavailableSummaryOverride && (
          <option value={persistedCompressModelValue} disabled>
            {Locale.Settings.CompressModel.Unavailable(
              `${
                persistedSummaryModel?.displayName ??
                props.modelConfig.compressModel
              }(${props.modelConfig.compressProviderName})`,
            )}
          </option>
        )}
        {allModels.flatMap((v) =>
          v.available &&
          !isOpenAIImageGenerationModelConfig({
            model: v.name,
            providerName: v.provider?.providerName,
          }) &&
          (allowedModels.size === 0 ||
            allowedModels.has(`${v.name}@${v.provider?.providerName}`))
            ? [
                <option
                  value={`${v.name}@${v.provider?.providerName}`}
                  key={`${v.name}@${v.provider?.providerName}`}
                >
                  {v.displayName}({v.provider?.providerName})
                </option>,
              ]
            : [],
        )}
      </Select>
    ),
  });

  if (!profile) return <>{rows.answers}</>;
  return (
    <div className={styles["model-groups"]}>
      {adjustments.length > 0 && (
        <div role="status" className={styles.adjustments}>
          {adjustments.map(({ field, requested, effective }) => (
            <p key={field}>
              {groups.Adjusted(
                adjustmentLabels[field],
                adjustmentValue(field, requested),
                adjustmentValue(field, effective),
              )}
            </p>
          ))}
        </div>
      )}
      {rows.answers.length > 0 && (
        <section>
          <h3>{groups.Answers}</h3>
          {rows.answers}
        </section>
      )}
      {rows.memory.length > 0 && (
        <section>
          <h3>{groups.Memory}</h3>
          {rows.memory}
        </section>
      )}
      {rows.advanced.length > 0 && (
        <details>
          <summary>{groups.Advanced}</summary>
          {rows.advanced}
        </details>
      )}
      {rows.managed.length > 0 && (
        <details>
          <summary>{groups.Managed}</summary>
          {rows.managed}
        </details>
      )}
    </div>
  );
}
