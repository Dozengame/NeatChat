import { DEFAULT_MODELS, ServiceProvider } from "../constant";
import { isGpt6Model } from "./openai-responses";
import { LLMModel } from "../client/types";

const CustomSeq = {
  val: -1000, //To ensure the custom model located at front, start from -1000, refer to constant.ts
  cache: new Map<string, number>(),
  next: (id: string) => {
    if (CustomSeq.cache.has(id)) {
      return CustomSeq.cache.get(id) as number;
    } else {
      let seq = CustomSeq.val++;
      CustomSeq.cache.set(id, seq);
      return seq;
    }
  },
};

const ProviderNames = new Map(
  Object.values(ServiceProvider).map((name) => [name.toLowerCase(), name]),
);

const normalizeKnownProviderName = (providerName: string) =>
  ProviderNames.get(providerName.toLowerCase()) ?? providerName;

const customProvider = (providerName: string) => {
  const normalizedProviderName = normalizeKnownProviderName(providerName);
  return {
    id: normalizedProviderName.toLowerCase(),
    providerName: normalizedProviderName,
    providerType: "custom",
    sorted: CustomSeq.next(normalizedProviderName),
  };
};

/**
 * Sorts an array of models based on specified rules.
 *
 * First, sorted by provider; if the same, sorted by model
 */
const sortModelTable = (models: ReturnType<typeof collectModels>) =>
  models.sort((a, b) => {
    if (a.provider && b.provider) {
      let cmp = a.provider.sorted - b.provider.sorted;
      return cmp === 0 ? a.sorted - b.sorted : cmp;
    } else {
      return a.sorted - b.sorted;
    }
  });

/**
 * get model name and provider from a formatted string,
 * e.g. `gpt-4@OpenAi` or `claude-3-5-sonnet@20240620@Google`
 * @param modelWithProvider model name with provider separated by last `@` char,
 * @returns [model, provider] tuple, if no `@` char found, provider is undefined
 */
export function getModelProvider(modelWithProvider: string): [string, string?] {
  const [model, provider] = modelWithProvider.split(/@(?!.*@)/);
  return [model, provider];
}

export function collectModelTable(
  models: readonly LLMModel[],
  customModels: string,
) {
  const modelTable: Record<
    string,
    {
      available: boolean;
      name: string;
      displayName: string;
      sorted: number;
      provider?: LLMModel["provider"]; // Marked as optional
      isDefault?: boolean;
    }
  > = {};

  // default models
  models.forEach((m) => {
    // using <modelName>@<providerId> as fullName
    modelTable[`${m.name}@${m?.provider?.id}`] = {
      ...m,
      displayName: m.name, // 'provider' is copied over if it exists
    };
  });

  // server custom models
  customModels
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .forEach((m) => {
      const available = !m.startsWith("-");
      const nameConfig =
        m.startsWith("+") || m.startsWith("-") ? m.slice(1) : m;
      let [name, displayName] = nameConfig.split("=");

      // enable or disable all models
      if (name === "all") {
        Object.values(modelTable).forEach(
          (model) => (model.available = available),
        );
      } else {
        // 1. find model by name, and set available value
        const [customModelName, customProviderName] = getModelProvider(name);
        const normalizedCustomProviderName = customProviderName?.toLowerCase();
        let count = 0;
        for (const fullName in modelTable) {
          const [modelName, providerName] = getModelProvider(fullName);
          const normalizedProviderName = providerName?.toLowerCase();
          if (
            customModelName == modelName &&
            (customProviderName === undefined ||
              normalizedCustomProviderName === normalizedProviderName)
          ) {
            count += 1;
            modelTable[fullName]["available"] = available;
            // swap name and displayName for bytedance
            if (providerName === "bytedance") {
              [name, displayName] = [displayName, modelName];
              modelTable[fullName]["name"] = name;
            }
            if (displayName) {
              modelTable[fullName]["displayName"] = displayName;
            }
          }
        }
        // 2. if model not exists, create new model with available value
        if (count === 0) {
          let [customModelName, customProviderName] = getModelProvider(name);
          const provider = customProvider(
            customProviderName ||
              (isGpt6Model(customModelName)
                ? ServiceProvider.OpenAI
                : customModelName),
          );
          // swap name and displayName for bytedance
          if (displayName && provider.providerName == "ByteDance") {
            [customModelName, displayName] = [displayName, customModelName];
          }
          modelTable[`${customModelName}@${provider?.id}`] = {
            name: customModelName,
            displayName: displayName || customModelName,
            available,
            provider, // Use optional chaining
            sorted: CustomSeq.next(`${customModelName}@${provider?.id}`),
          };
        }
      }
    });

  return modelTable;
}

function collectModelTableWithDefaultModel(
  models: readonly LLMModel[],
  customModels: string,
  defaultModel: string,
) {
  let modelTable = collectModelTable(models, customModels);
  if (defaultModel && defaultModel !== "") {
    if (defaultModel.includes("@")) {
      const [name, provider] = getModelProvider(defaultModel);
      const key = name + "@" + provider?.toLowerCase();
      if (modelTable[key]?.available) {
        modelTable[key].isDefault = true;
      }
    } else {
      for (const key of Object.keys(modelTable)) {
        if (
          modelTable[key].available &&
          getModelProvider(key)[0] == defaultModel
        ) {
          modelTable[key].isDefault = true;
          break;
        }
      }
    }
  }
  return modelTable;
}

/**
 * Generate full model table.
 */
export function collectModels(
  models: readonly LLMModel[],
  customModels: string,
) {
  const modelTable = collectModelTable(models, customModels);
  let allModels = Object.values(modelTable);

  allModels = sortModelTable(allModels);

  return allModels;
}

export function collectModelsWithDefaultModel(
  models: readonly LLMModel[],
  customModels: string,
  defaultModel: string,
) {
  const modelTable = collectModelTableWithDefaultModel(
    models,
    customModels,
    defaultModel,
  );
  let allModels = Object.values(modelTable);

  allModels = sortModelTable(allModels);

  return allModels;
}

export function collectModelsWithDefaultModelAndPolicy(
  models: readonly LLMModel[],
  customModels: string,
  defaultModel: string,
  allowedModels: readonly string[] = [],
) {
  const collectedModels = collectModelsWithDefaultModel(
    models,
    customModels,
    defaultModel,
  );
  const allowedModelRefs = new Set(allowedModels);

  if (allowedModelRefs.size === 0) {
    return collectedModels;
  }

  return collectedModels.map((model) => ({
    ...model,
    available:
      model.available &&
      allowedModelRefs.has(`${model.name}@${model.provider?.providerName}`),
  }));
}

export function isModelAvailableInServer(
  customModels: string,
  modelName: string,
  providerName: string,
) {
  const modelTable = collectModelTable(DEFAULT_MODELS, customModels);
  const normalizedProviderName = providerName.toLowerCase();
  const matchingModels = Object.values(modelTable).filter(
    (model) =>
      model.name === modelName &&
      (model.provider?.providerName?.toLowerCase() === normalizedProviderName ||
        model.provider?.id?.toLowerCase() === normalizedProviderName),
  );

  if (matchingModels.some((model) => model.available)) {
    return false;
  }

  if (matchingModels.some((model) => model.available === false)) {
    return true;
  }

  let modelsAvailableByDefault = true;
  for (const customModel of customModels.split(",")) {
    if (customModel === "all" || customModel === "+all") {
      modelsAvailableByDefault = true;
    } else if (customModel === "-all") {
      modelsAvailableByDefault = false;
    }
  }

  return !modelsAvailableByDefault;
}
