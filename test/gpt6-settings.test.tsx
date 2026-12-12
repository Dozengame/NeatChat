import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";

import { ModelConfigList } from "../app/components/model-config";
import { ServiceProvider } from "../app/constant";
import Locale from "../app/locales";
import { useAccessStore } from "../app/store/access";
import {
  DEFAULT_CONFIG,
  type ModelConfig,
  useAppConfig,
} from "../app/store/config";
import { parseOpenAIResponsesReasoningEffortAllowlist } from "../app/utils/openai-responses";
import type { PublicAppConfig } from "../app/utils/public-app-config";

jest.mock("lodash-es", () => ({
  groupBy: (items: any[], key: string) =>
    items.reduce<Record<string, any[]>>((groups, item) => {
      const value = key
        .split(".")
        .reduce((current, part) => current?.[part], item);
      groups[value] = [...(groups[value] ?? []), item];
      return groups;
    }, {}),
}));
jest.mock("../app/icons/down.svg", () => ({
  __esModule: true,
  default: (props: React.SVGProps<SVGSVGElement>) => <svg {...props} />,
}));
jest.mock("../app/utils/hooks", () => ({
  useAllModels: () =>
    [
      "gpt-6-astra",
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-6.1-sol",
      "gpt-6.1-terra",
      "gpt-6.2-sol",
      "gpt-6.2-astra",
      "gpt-6.3-astra",
      "gpt-image-2.5-flare",
    ].map((name) => ({
      name,
      displayName: name,
      available: true,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    })),
}));

const allowedModels = ["gpt-6-luna@OpenAI", "gpt-image-2.5-flare@OpenAI"];
const lockedFields = [
  "customModels",
  "baseUrl",
  "apiKey",
  "temperature",
  "textVerbosity",
  "reasoningMode",
  "reasoningContext",
  "inputImageDetail",
  "promptCacheMode",
  "promptCacheKey",
];

function publicConfig(): PublicAppConfig {
  return {
    schemaVersion: 1,
    configVersion: "gpt6-ui",
    configHash: "gpt6-ui-hash",
    updatedAt: "2026-09-23T00:00:00.000Z",
    defaults: {
      model: "gpt-6-luna",
      providerName: ServiceProvider.OpenAI,
      reasoningEffort: "xhigh",
    },
    forced: {},
    allowedModels,
    lockedFields,
    reasoningEffortAllowlist: parseOpenAIResponsesReasoningEffortAllowlist(
      "*=low,medium;gpt-6-sol=low,medium,high;gpt-6-luna=low,medium,high,xhigh,max",
    ),
    reasoningEffortDefaults: {
      default: "medium",
      models: { "gpt-6-luna": "xhigh" },
    },
    serverFlags: {
      needCode: false,
      hideUserApiKey: true,
      hideBalanceQuery: true,
      disableFastLink: false,
      disableGPT4: false,
    },
    legacy: {
      customModels: "-all,gpt-6-luna@openai,gpt-image-2.5-flare@openai",
      defaultModel: "gpt-6-luna",
    },
  };
}

function Harness({
  initialConfig,
  onUpdate,
}: {
  initialConfig?: Partial<ModelConfig>;
  onUpdate?: (config: ModelConfig) => void;
}) {
  const [modelConfig, setModelConfig] = useState<ModelConfig>({
    ...DEFAULT_CONFIG.modelConfig,
    model: "gpt-6-luna" as any,
    providerName: ServiceProvider.OpenAI,
    reasoningEffort: "xhigh",
    ...initialConfig,
  });
  return (
    <ModelConfigList
      modelConfig={modelConfig}
      updateConfig={(updater) => {
        // Zustand's production update applies the callback during the event.
        const next = { ...modelConfig };
        updater(next);
        onUpdate?.(next);
        setModelConfig(next);
      }}
    />
  );
}

function options(label: string) {
  const select = screen.getByRole("combobox", {
    name: label,
  }) as HTMLSelectElement;
  return Array.from(select.options).map((option) => option.value);
}

describe("GPT-6 settings", () => {
  beforeEach(() => {
    const config = publicConfig();
    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-6-luna" as any,
        reasoningEffort: "xhigh",
      },
      modelConfigMeta: {},
      serverConfigSnapshot: config,
    });
    useAccessStore.setState({
      allowedModels,
      lockedFields,
      serverConfigSnapshot: config,
      openaiMaxOutputTokens: undefined,
    });
  });

  test("shows only Luna and Flare with the five allowed Luna efforts", () => {
    render(<Harness />);
    const models = screen.getByRole("combobox", {
      name: Locale.Settings.Model,
    });
    expect(models).not.toBeDisabled();
    expect(options(Locale.Settings.Model)).toEqual(allowedModels);
    expect(options(Locale.Settings.CompressModel.Title)).toEqual([
      "",
      "gpt-6-luna@OpenAI",
    ]);
    expect(options(Locale.Settings.ReasoningEffort.Title)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(
      screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
    ).toHaveValue("xhigh");
    fireEvent.change(
      screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
      {
        target: { value: "max" },
      },
    );
    expect(
      screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
    ).toHaveValue("max");
  });

  test.each([
    "gpt-6-astra",
    "gpt-6.1-sol",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.3-astra",
  ])("%s never offers none, even without an environment allowlist", (model) => {
    useAccessStore.setState({
      allowedModels: [`${model}@OpenAI`],
      serverConfigSnapshot: {
        ...publicConfig(),
        reasoningEffortAllowlist: undefined,
      },
    });
    render(
      <Harness
        initialConfig={{ model: model as any, reasoningEffort: "none" }}
      />,
    );
    expect(options(Locale.Settings.ReasoningEffort.Title)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(
      screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
    ).toHaveValue("low");
    expect(
      screen.queryByLabelText(Locale.Settings.Temperature.Title),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(Locale.Settings.TopP.Title),
    ).not.toBeInTheDocument();
  });

  test.each(["gpt-6-sol", "gpt-6-luna", "gpt-6.1-terra"])(
    "%s shows sampling controls only while none is selected",
    (model) => {
      useAccessStore.setState({
        allowedModels: [`${model}@OpenAI`],
        lockedFields: [],
        serverConfigSnapshot: {
          ...publicConfig(),
          reasoningEffortAllowlist: undefined,
        },
      });
      render(
        <Harness
          initialConfig={{ model: model as any, reasoningEffort: "none" }}
        />,
      );
      expect(
        screen.getByLabelText(Locale.Settings.Temperature.Title),
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText(Locale.Settings.TopP.Title),
      ).toBeInTheDocument();
      fireEvent.change(
        screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
        {
          target: { value: "low" },
        },
      );
      expect(
        screen.queryByLabelText(Locale.Settings.Temperature.Title),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByLabelText(Locale.Settings.TopP.Title),
      ).not.toBeInTheDocument();
      fireEvent.change(
        screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
        {
          target: { value: "none" },
        },
      );
      expect(
        screen.getByLabelText(Locale.Settings.Temperature.Title),
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText(Locale.Settings.TopP.Title),
      ).toBeInTheDocument();
    },
  );

  test("switching Terra none to Sol corrects to low without changing the budget", () => {
    useAppConfig.setState({
      modelConfigMeta: {
        reasoningEffort: { source: "user_override", updatedAt: 1 },
        max_output_tokens: { source: "user_override", updatedAt: 1 },
      },
    });
    useAccessStore.setState({
      allowedModels: ["gpt-6.1-sol@OpenAI", "gpt-6.1-terra@OpenAI"],
      lockedFields: [],
      serverConfigSnapshot: {
        ...publicConfig(),
        reasoningEffortAllowlist: undefined,
        reasoningEffortDefaults: {
          default: "medium",
          models: { "gpt-6.1-sol": "medium" },
        },
      },
    });
    const onUpdate = jest.fn();
    render(
      <Harness
        initialConfig={{
          model: "gpt-6.1-terra",
          reasoningEffort: "none",
          max_output_tokens: 64000,
        }}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.change(screen.getByLabelText(Locale.Settings.Model), {
      target: { value: "gpt-6.1-sol@OpenAI" },
    });
    expect(
      screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
    ).toHaveValue("low");
    expect(onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: "gpt-6.1-sol",
        reasoningEffort: "low",
        preferredReasoningEffort: "none",
        max_output_tokens: 64000,
      }),
    );
    fireEvent.change(
      screen.getByLabelText(Locale.Settings.ReasoningEffort.Title),
      { target: { value: "medium" } },
    );
    expect(onUpdate.mock.calls.at(-1)?.[0]).not.toHaveProperty(
      "preferredReasoningEffort",
    );
    expect(onUpdate.mock.calls.at(-1)?.[0].max_output_tokens).toBe(64000);
  });

  test("switching a zero-count chat to all-turns Sol keeps history off until explicitly restored", () => {
    const config = publicConfig();
    config.configuredReasoningContext = "all_turns";
    useAccessStore.setState({
      allowedModels: ["gpt-6-luna@OpenAI", "gpt-6.1-sol@OpenAI"],
      serverConfigSnapshot: config,
    });
    const onUpdate = jest.fn();
    render(
      <Harness
        initialConfig={{ historyMessageCount: 0, historyMode: "count" }}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.change(screen.getByLabelText(Locale.Settings.Model), {
      target: { value: "gpt-6.1-sol@OpenAI" },
    });
    const mode = Locale.Settings.HistoryMode;
    expect(screen.getByText(mode.OffHint)).toBeInTheDocument();
    expect(screen.queryByText(mode.FullHint)).toBeNull();
    expect(screen.queryByRole("combobox", { name: mode.Title })).toBeNull();
    expect(
      screen.queryByLabelText(Locale.Settings.ContextBudget.Title),
    ).toBeNull();
    expect(
      screen.queryByLabelText(Locale.Settings.CompressThreshold.Title),
    ).toBeNull();
    expect(screen.queryByLabelText(Locale.Memory.Title)).toBeNull();
    expect(
      screen.getByText(Locale.Settings.CompressModel.TitlesOnly),
    ).toBeInTheDocument();
    expect(onUpdate.mock.calls.at(-1)?.[0]).toMatchObject({
      reasoningContext: "all_turns",
      historyMessageCount: 0,
    });
    fireEvent.click(screen.getByRole("button", { name: mode.Restore }));
    expect(onUpdate.mock.calls.at(-1)?.[0]).toMatchObject({
      historyMode: "count",
      historyMessageCount: DEFAULT_CONFIG.modelConfig.historyMessageCount,
      reasoningContext: "all_turns",
    });
    expect(screen.getByLabelText(mode.Title)).toHaveTextContent(mode.Full);
    expect(screen.getByText(mode.FullHint)).toBeInTheDocument();
    expect(screen.queryByLabelText(Locale.Memory.Title)).toBeNull();
    expect(screen.queryByRole("button", { name: mode.Restore })).toBeNull();
  });

  test("all-turns Sol cannot override an administrator's zero message count", () => {
    useAccessStore.setState({
      allowedModels: ["gpt-6.1-sol@OpenAI"],
      lockedFields: ["historyMessageCount", "reasoningContext"],
    });
    render(
      <Harness
        initialConfig={{
          model: "gpt-6.1-sol",
          reasoningContext: "all_turns",
          historyMessageCount: 0,
          historyMode: "tokens",
        }}
      />,
    );
    const mode = Locale.Settings.HistoryMode;
    fireEvent.click(screen.getByText(Locale.Settings.ModelGroups.Managed));
    expect(screen.getByLabelText(mode.Title)).toHaveTextContent(mode.Off);
    expect(screen.queryByRole("button", { name: mode.Restore })).toBeNull();
    expect(screen.queryByLabelText(Locale.Memory.Title)).toBeNull();
    expect(
      screen.queryByLabelText(Locale.Settings.ContextBudget.Title),
    ).toBeNull();
    expect(
      screen.queryByLabelText(Locale.Settings.CompressThreshold.Title),
    ).toBeNull();
  });

  test("Sol shows the locked values as read-only details and explains the absence of summaries", () => {
    const onUpdate = jest.fn();
    useAccessStore.setState({
      allowedModels: ["gpt-6.1-sol@OpenAI"],
      lockedFields: ["reasoningEffort", "reasoningContext"],
      serverConfigSnapshot: {
        ...publicConfig(),
        reasoningEffortAllowlist: undefined,
      },
    });
    render(
      <Harness
        initialConfig={{
          model: "gpt-6.1-sol" as any,
          reasoningEffort: "high",
          reasoningContext: "all_turns",
        }}
        onUpdate={onUpdate}
      />,
    );
    const managed = screen.getByText(Locale.Settings.ModelGroups.Managed);
    expect(managed.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(managed);
    expect(managed.closest("details")).toHaveAttribute("open");
    const effort = screen.getByLabelText(Locale.Settings.ReasoningEffort.Title);
    expect(effort.tagName).toBe("OUTPUT");
    expect(effort).toHaveTextContent(Locale.Settings.ReasoningEffort.High);
    expect(managed.closest("details")).toContainElement(effort);
    expect(
      screen.getByLabelText(
        Locale.Settings.GPT56Capabilities.ReasoningContext.Title,
      ),
    ).toHaveTextContent(
      Locale.Settings.GPT56Capabilities.ReasoningContext.AllTurns,
    );
    expect(
      screen.getAllByText(
        Locale.Settings.GPT56Capabilities.ConfigSource.AdminForced,
      ),
    ).toHaveLength(2);
    expect(
      screen.queryByText(Locale.Settings.GPT56Capabilities.ConfigSource.Locked),
    ).toBeNull();
    expect(screen.queryByLabelText(Locale.Memory.Title)).toBeNull();
    expect(
      screen.getByText(Locale.Settings.HistoryMode.FullHint),
    ).toBeInTheDocument();
    expect(
      screen.getByText(Locale.Settings.CompressModel.TitlesOnly),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  test.each([
    "current_turn",
    "all_turns",
    "future_context",
    "__proto__",
    "constructor",
    "",
  ] as const)(
    "Terra shows the effective automatic context for imported value %s without editing stored preferences",
    (context) => {
      const onUpdate = jest.fn();
      useAccessStore.setState({
        allowedModels: ["gpt-6.1-terra@OpenAI"],
        lockedFields: [],
        serverConfigSnapshot: {
          ...publicConfig(),
          reasoningEffortAllowlist: undefined,
        },
      });
      render(
        <Harness
          initialConfig={{
            model: "gpt-6.1-terra" as any,
            reasoningEffort: "max",
            reasoningContext: context as any,
          }}
          onUpdate={onUpdate}
        />,
      );
      const value = screen.getByLabelText(
        Locale.Settings.GPT56Capabilities.ReasoningContext.Title,
      );
      expect(value.tagName).toBe("OUTPUT");
      expect(value).toHaveTextContent(
        Locale.Settings.GPT56Capabilities.ReasoningContext.Auto,
      );
      expect(
        screen.getByText(
          Locale.Settings.GPT56Capabilities.ReasoningContext.AutoOnly,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByLabelText(Locale.Settings.ContextBudget.Title),
      ).toHaveValue(16384);
      expect(onUpdate).not.toHaveBeenCalled();
    },
  );

  test("Astra 6.3 groups history separately, explains compatibility changes and omits disabled cache settings", () => {
    const config = publicConfig();
    config.openaiDisabledFeatures = {
      "gpt-6.3-astra": ["prompt_cache_options", "configuration_update"],
    };
    config.reasoningEffortAllowlist = undefined;
    useAccessStore.setState({
      allowedModels: ["gpt-6.3-astra@OpenAI"],
      lockedFields: [],
      serverConfigSnapshot: config,
    });
    render(
      <Harness
        initialConfig={{
          model: "gpt-6.3-astra",
          reasoningMode: "pro",
          reasoningContext: "current_turn",
          reasoningEffort: "none",
        }}
      />,
    );
    const labels = Locale.Settings.GPT56Capabilities;
    const groups = Locale.Settings.ModelGroups;
    expect(
      screen.getByText(groups.Answers).closest("section"),
    ).toContainElement(screen.getByLabelText(Locale.Settings.Model));
    expect(screen.getByLabelText(Locale.Settings.Model).tagName).toBe("OUTPUT");
    expect(screen.getByText(groups.Memory).closest("section")).toContainElement(
      screen.getByLabelText(Locale.Settings.HistoryMode.Title),
    );
    expect(
      screen.getByText(groups.Advanced).closest("details"),
    ).not.toHaveAttribute("open");
    expect(screen.getByLabelText(labels.ReasoningMode.Title)).toHaveTextContent(
      labels.ReasoningMode.Standard,
    );
    expect(
      screen.getByText(
        groups.Adjusted(
          labels.ReasoningMode.Title,
          labels.ReasoningMode.Pro,
          labels.ReasoningMode.Standard,
        ),
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        groups.Adjusted(
          groups.ConfigurationUpdate,
          groups.Enabled,
          groups.Disabled,
        ),
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        groups.Adjusted(
          labels.PromptCacheMode.Title,
          labels.PromptCacheMode.Implicit,
          groups.Omitted,
        ),
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(labels.PromptCacheMode.Title)).toBeNull();
    expect(screen.queryByLabelText(labels.PromptCacheKey.Title)).toBeNull();
  });

  test("the wildcard allows only low and medium while an empty feature list keeps cache settings available", () => {
    const config = publicConfig();
    config.openaiDisabledFeatures = {};
    useAccessStore.setState({
      allowedModels: ["gpt-6.3-astra@OpenAI"],
      lockedFields: [],
      serverConfigSnapshot: config,
    });
    render(
      <Harness
        initialConfig={{ model: "gpt-6.3-astra", reasoningEffort: "medium" }}
      />,
    );
    expect(options(Locale.Settings.ReasoningEffort.Title)).toEqual([
      "low",
      "medium",
    ]);
    fireEvent.click(screen.getByText(Locale.Settings.ModelGroups.Advanced));
    expect(
      options(Locale.Settings.GPT56Capabilities.PromptCacheMode.Title),
    ).toEqual(["disabled", "implicit", "explicit"]);
    expect(
      screen.getByLabelText(
        Locale.Settings.GPT56Capabilities.PromptCacheKey.Title,
      ),
    ).toBeEnabled();
  });

  test("an inherited effort outside the allowlist is visible but cannot be reselected", () => {
    useAccessStore.setState({ allowedModels: ["gpt-6.3-astra@OpenAI"] });
    render(
      <Harness
        initialConfig={{ model: "gpt-6.3-astra", reasoningEffort: "high" }}
      />,
    );
    const select = screen.getByLabelText(
      Locale.Settings.ReasoningEffort.Title,
    ) as HTMLSelectElement;
    expect(select.selectedOptions[0]).toBeDisabled();
    expect(
      Array.from(select.options)
        .filter((option) => !option.disabled)
        .map((option) => option.value),
    ).toEqual(["low", "medium"]);
    fireEvent.change(select, { target: { value: "medium" } });
    expect(options(Locale.Settings.ReasoningEffort.Title)).toEqual([
      "low",
      "medium",
    ]);
  });

  test.each([ServiceProvider.Azure, ServiceProvider.Google])(
    "a same-name %s model keeps the flat provider settings",
    (providerName) => {
      useAccessStore.setState({ allowedModels: [], lockedFields: [] });
      render(
        <Harness initialConfig={{ model: "gpt-6.3-astra", providerName }} />,
      );
      expect(
        screen.queryByText(Locale.Settings.ModelGroups.Advanced),
      ).toBeNull();
      expect(
        screen.queryByLabelText(Locale.Settings.ContextBudget.Title),
      ).toBeNull();
      expect(
        screen.queryByLabelText(Locale.Settings.ReasoningEffort.Title),
      ).toBeNull();
      expect(
        screen.queryByLabelText(
          Locale.Settings.GPT56Capabilities.PromptCacheMode.Title,
        ),
      ).toBeNull();
      expect(
        screen.getByLabelText(Locale.Settings.Temperature.Title),
      ).toBeEnabled();
      expect(
        screen.getByLabelText(Locale.Settings.HistoryCount.Title),
      ).toBeEnabled();
      expect(screen.getByLabelText(Locale.Settings.TopP.Title)).toBeEnabled();
      const template = screen.queryByLabelText(
        Locale.Settings.InputTemplate.Title,
      );
      if (providerName === ServiceProvider.Google) expect(template).toBeNull();
      else expect(template).toBeEnabled();
    },
  );

  test("unlocked Sol can still select each supported context and update a retained preference", () => {
    useAccessStore.setState({
      allowedModels: ["gpt-6.1-sol@OpenAI"],
      lockedFields: [],
      serverConfigSnapshot: undefined,
    });
    const onUpdate = jest.fn();
    render(
      <Harness
        initialConfig={{
          model: "gpt-6.1-sol",
          preferredReasoningContext: "current_turn",
          preferredReasoningMode: "standard",
        }}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.click(screen.getByText(Locale.Settings.ModelGroups.Advanced));
    const { ReasoningMode, ReasoningContext } =
      Locale.Settings.GPT56Capabilities;
    expect(options(ReasoningContext.Title)).toEqual([
      "auto",
      "current_turn",
      "all_turns",
    ]);
    fireEvent.change(screen.getByLabelText(ReasoningMode.Title), {
      target: { value: "pro" },
    });
    fireEvent.change(screen.getByLabelText(ReasoningContext.Title), {
      target: { value: "all_turns" },
    });
    const updated = onUpdate.mock.calls.at(-1)?.[0];
    expect(updated).not.toHaveProperty("preferredReasoningContext");
    expect(updated).not.toHaveProperty("preferredReasoningMode");
    expect(updated).toMatchObject({
      reasoningContext: "all_turns",
      reasoningMode: "pro",
    });
    expect(screen.queryByLabelText(Locale.Memory.Title)).toBeNull();
  });

  test("switches to Flare with six qualities and 2K/4K sizes", () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText(Locale.Settings.Model), {
      target: { value: "gpt-image-2.5-flare@OpenAI" },
    });
    expect(options(Locale.Settings.ImageGeneration.Quality)).toEqual([
      "auto",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(options(Locale.Settings.ImageGeneration.Size)).toEqual(
      expect.arrayContaining([
        "2048x2048",
        "2048x1152",
        "3840x2160",
        "2160x3840",
      ]),
    );
    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Size),
    ).toHaveValue("auto");
    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Quality),
    ).toHaveValue("auto");
    fireEvent.change(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Quality),
      {
        target: { value: "max" },
      },
    );
    fireEvent.change(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Size),
      {
        target: { value: "3840x2160" },
      },
    );
    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Quality),
    ).toHaveValue("max");
    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Size),
    ).toHaveValue("3840x2160");
    expect(
      screen.queryByLabelText(Locale.Settings.ReasoningEffort.Title),
    ).not.toBeInTheDocument();
  });
});
