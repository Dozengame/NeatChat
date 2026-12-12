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
  useAllModels: () => [
    {
      name: "gpt-5.6-luna",
      displayName: "gpt-5.6-luna",
      available: true,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    },
    {
      name: "gpt-5.6-terra",
      displayName: "gpt-5.6-terra",
      available: true,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    },
    {
      name: "gpt-5.6-sol",
      displayName: "gpt-5.6-sol",
      available: false,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    },
    {
      name: "gpt-5.2-chat-latest",
      displayName: "gpt-5.2-chat-latest",
      available: true,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    },
    {
      name: "gpt-4o",
      displayName: "gpt-4o",
      available: true,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    },
    {
      name: "gpt-image-2",
      displayName: "gpt-image-2",
      available: true,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    },
    {
      name: "dall-e-3",
      displayName: "dall-e-3",
      available: true,
      provider: {
        id: "openai",
        providerName: "OpenAI",
        providerType: "openai",
      },
    },
  ],
}));

function Harness(props: {
  clearOverride: jest.Mock;
  markOverride: jest.Mock;
  initialConfig?: Partial<ModelConfig>;
}) {
  const [modelConfig, setModelConfig] = useState<ModelConfig>({
    ...DEFAULT_CONFIG.modelConfig,
    model: "gpt-5.6-terra" as any,
    providerName: ServiceProvider.OpenAI,
    compressModel: "",
    compressProviderName: "",
    ...props.initialConfig,
  });

  return (
    <ModelConfigList
      modelConfig={modelConfig}
      clearOverride={props.clearOverride}
      markOverride={props.markOverride}
      updateConfig={(updater) => {
        setModelConfig((current) => {
          const next = { ...current };
          updater(next);
          return next;
        });
      }}
    />
  );
}

describe("Summary Model settings", () => {
  test("ordinary GPT-6 chat exposes the token budget and keeps the summary model selectable", () => {
    const markOverride = jest.fn();
    render(
      <Harness
        markOverride={markOverride}
        clearOverride={jest.fn()}
        initialConfig={{ model: "gpt-6-luna" }}
      />,
    );
    const budget = screen.getByLabelText(Locale.Settings.ContextBudget.Title);
    expect(budget).toHaveValue(16384);
    expect(
      screen.queryByLabelText(Locale.Settings.HistoryCount.Title),
    ).toBeNull();
    expect(
      screen.queryByLabelText(Locale.Settings.CompressThreshold.Title),
    ).toBeNull();
    expect(
      screen.getByLabelText(Locale.Settings.CompressModel.Title),
    ).toBeInTheDocument();
    fireEvent.change(budget, { target: { value: "24000" } });
    fireEvent.blur(budget);
    expect(markOverride).toHaveBeenCalledWith(["contextBudgetTokens"]);
    expect(
      screen.getByLabelText(Locale.Settings.ContextBudget.Title),
    ).toHaveValue(24000);
  });

  test("a saved zero history count is retained and offers an explicit switch", () => {
    const markOverride = jest.fn();
    render(
      <Harness
        markOverride={markOverride}
        clearOverride={jest.fn()}
        initialConfig={{ model: "gpt-6-luna", historyMessageCount: 0 }}
      />,
    );
    expect(screen.queryByLabelText(Locale.Memory.Title)).toBeNull();
    expect(
      screen.queryByLabelText(Locale.Settings.CompressThreshold.Title),
    ).toBeNull();
    expect(
      screen.getByLabelText(Locale.Settings.HistoryCount.Title),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(Locale.Settings.ContextBudget.Title),
    ).toBeNull();
    const mode = screen.getByLabelText(Locale.Settings.HistoryMode.Title);
    expect(mode).toHaveValue("count");
    fireEvent.change(mode, { target: { value: "tokens" } });
    expect(markOverride).toHaveBeenCalledWith(["historyMode"]);
    expect(
      screen.getByLabelText(Locale.Settings.ContextBudget.Title),
    ).toHaveValue(16384);
    fireEvent.change(mode, { target: { value: "count" } });
    expect(
      screen.getByLabelText(Locale.Settings.HistoryCount.Title),
    ).toHaveValue("0");
    expect(
      screen.queryByLabelText(Locale.Settings.ContextBudget.Title),
    ).toBeNull();
  });

  test("invalid budgets stay visible with an error, then use the effective budget and summary threshold", () => {
    const markOverride = jest.fn();
    render(
      <Harness
        markOverride={markOverride}
        clearOverride={jest.fn()}
        initialConfig={{ model: "gpt-6-luna" }}
      />,
    );
    const budget = screen.getByLabelText(Locale.Settings.ContextBudget.Title);
    expect(
      screen.getByText(
        Locale.Settings.ContextBudget.SubTitle(16384, 12288, true),
      ),
    ).toBeInTheDocument();
    for (const value of ["0", "", "1.2", "-5"]) {
      fireEvent.change(budget, { target: { value } });
      fireEvent.blur(budget);
      expect(budget).toHaveAttribute("aria-invalid", "true");
      expect(budget).toHaveAccessibleDescription(
        Locale.Settings.ContextBudget.Invalid,
      );
    }
    expect(markOverride).not.toHaveBeenCalled();
    fireEvent.change(budget, { target: { value: "1000000" } });
    fireEvent.blur(budget);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByText(
        Locale.Settings.ContextBudget.SubTitle(858000, 643500, true),
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(Locale.Memory.Title));
    expect(
      screen.getByText(
        Locale.Settings.ContextBudget.SubTitle(858000, 643500, false),
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(Locale.Settings.CompressModel.TitlesOnly),
    ).toBeInTheDocument();
  });

  test("locking the budget value still allows count mode, locking the count does not", () => {
    useAccessStore.setState({ lockedFields: ["contextBudgetTokens"] });
    const { unmount } = render(
      <Harness
        markOverride={jest.fn()}
        clearOverride={jest.fn()}
        initialConfig={{ model: "gpt-6-luna" }}
      />,
    );
    const mode = screen.getByLabelText(Locale.Settings.HistoryMode.Title);
    expect(
      screen.getByLabelText(Locale.Settings.ContextBudget.Title).tagName,
    ).toBe("OUTPUT");
    fireEvent.change(mode, { target: { value: "count" } });
    expect(
      screen.getByLabelText(Locale.Settings.HistoryCount.Title),
    ).toHaveValue("4");
    unmount();
    useAccessStore.setState({ lockedFields: ["historyMessageCount"] });
    render(
      <Harness
        markOverride={jest.fn()}
        clearOverride={jest.fn()}
        initialConfig={{ model: "gpt-6-luna", historyMode: "tokens" }}
      />,
    );
    expect(
      screen.getByLabelText(Locale.Settings.HistoryMode.Title),
    ).toHaveTextContent(Locale.Settings.HistoryMode.Count);
    expect(
      screen.getByLabelText(Locale.Settings.HistoryCount.Title).tagName,
    ).toBe("OUTPUT");
    expect(
      screen.queryByLabelText(Locale.Settings.ContextBudget.Title),
    ).toBeNull();
  });

  beforeEach(() => {
    useAppConfig.setState({
      modelConfig: {
        ...DEFAULT_CONFIG.modelConfig,
        model: "gpt-5.6-luna" as any,
        providerName: ServiceProvider.OpenAI,
      },
      serverConfigSnapshot: {
        schemaVersion: 1,
        configVersion: "summary-ui",
        configHash: "summary-ui-hash",
        updatedAt: "2026-07-13T00:00:00.000Z",
        defaults: {
          model: "gpt-5.6-luna",
          providerName: ServiceProvider.OpenAI,
          reasoningEffort: "xhigh",
        },
        forced: {
          model: "gpt-5.6-luna",
          providerName: ServiceProvider.OpenAI,
        },
        allowedModels: ["gpt-5.6-luna@OpenAI", "gpt-5.6-terra@OpenAI"],
        reasoningEffortDefaults: {
          default: "medium",
          models: { "gpt-5.6-luna": "xhigh", "gpt-5.6-terra": "high" },
        },
        lockedFields: [],
        serverFlags: {
          needCode: false,
          hideUserApiKey: false,
          hideBalanceQuery: false,
          disableFastLink: false,
          disableGPT4: false,
        },
        legacy: { customModels: "", defaultModel: "gpt-5.6-luna" },
      },
    });
    useAccessStore.setState({
      allowedModels: ["gpt-5.6-luna@OpenAI", "gpt-5.6-terra@OpenAI"],
      lockedFields: [],
      serverConfigSnapshot: useAppConfig.getState().serverConfigSnapshot,
    });
  });

  test("renders an explicit follow-default sentinel and can restore it", () => {
    const clearOverride = jest.fn();
    const markOverride = jest.fn();
    render(
      <Harness clearOverride={clearOverride} markOverride={markOverride} />,
    );

    const select = screen.getByRole("combobox", {
      name: /Summary Model|对话摘要模型/,
    }) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.options[0].textContent).toMatch(/gpt-5\.6-luna\(OpenAI\)/);
    expect(
      Array.from(select.options).some(
        (option) => option.value === "gpt-5.6-sol@OpenAI",
      ),
    ).toBe(false);

    fireEvent.change(select, { target: { value: "gpt-5.6-terra@OpenAI" } });
    expect(select.value).toBe("gpt-5.6-terra@OpenAI");
    expect(markOverride).toHaveBeenCalledWith([
      "compressModel",
      "compressProviderName",
    ]);

    fireEvent.change(select, { target: { value: "" } });
    expect(select.value).toBe("");
    expect(clearOverride).toHaveBeenCalledWith([
      "compressModel",
      "compressProviderName",
    ]);
  });

  test("disables Summary selection when model policy is locked", () => {
    useAccessStore.setState({
      lockedFields: ["model", "providerName"],
    });

    render(
      <Harness
        clearOverride={jest.fn()}
        markOverride={jest.fn()}
        initialConfig={{
          compressModel: "gpt-5.6-terra",
          compressProviderName: ServiceProvider.OpenAI,
        }}
      />,
    );

    const select = screen.getByRole("combobox", {
      name: /Summary Model|对话摘要模型/,
    }) as HTMLSelectElement;
    expect(select).toBeDisabled();
    expect(select.value).toBe("");
    expect(select.selectedOptions[0].textContent).toMatch(/gpt-5\.6-luna/);
  });

  test("disables every additive server-backed locked model field", () => {
    const lockedFields = [
      "enableInjectSystemPrompts",
      "template",
      "historyMessageCount",
      "sendMemory",
    ];
    useAccessStore.setState({ lockedFields });
    const markOverride = jest.fn();

    render(
      <Harness
        clearOverride={jest.fn()}
        markOverride={markOverride}
        initialConfig={{ model: "gpt-4o" as any }}
      />,
    );

    for (const label of [
      Locale.Settings.InjectSystemPrompts.Title,
      Locale.Settings.InputTemplate.Title,
      Locale.Settings.HistoryCount.Title,
      Locale.Memory.Title,
    ]) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }

    fireEvent.change(
      screen.getByLabelText(Locale.Settings.InputTemplate.Title),
      {
        target: { value: "locked" },
      },
    );
    expect(markOverride).not.toHaveBeenCalled();
  });

  test("disables image controls when their effective metadata is locked", () => {
    render(
      <ModelConfigList
        modelConfig={{
          ...DEFAULT_CONFIG.modelConfig,
          model: "gpt-image-2" as ModelConfig["model"],
        }}
        modelConfigMeta={{
          size: { source: "admin_forced", updatedAt: 1, locked: true },
          quality: { source: "admin_forced", updatedAt: 1, locked: true },
        }}
        updateConfig={jest.fn()}
      />,
    );
    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Size),
    ).toBeDisabled();
    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Quality),
    ).toBeDisabled();
  });

  test("does not claim unsupported WEBUI_LOCKED_FIELDS are enforced", () => {
    useAccessStore.setState({
      lockedFields: [
        "top_p",
        "presence_penalty",
        "frequency_penalty",
        "size",
        "quality",
        "style",
      ],
    });

    render(
      <Harness
        clearOverride={jest.fn()}
        markOverride={jest.fn()}
        initialConfig={{ model: "gpt-image-2" as any }}
      />,
    );

    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Size),
    ).not.toBeDisabled();
    expect(
      screen.getByLabelText(Locale.Settings.ImageGeneration.Quality),
    ).not.toBeDisabled();
  });

  test("keeps an unavailable persisted override visible until it is cleared", () => {
    const clearOverride = jest.fn();
    useAccessStore.setState({
      allowedModels: ["gpt-5.6-luna@OpenAI"],
      lockedFields: [],
    });

    render(
      <Harness
        clearOverride={clearOverride}
        markOverride={jest.fn()}
        initialConfig={{
          compressModel: "gpt-5.6-terra",
          compressProviderName: ServiceProvider.OpenAI,
        }}
      />,
    );

    const select = screen.getByRole("combobox", {
      name: /Summary Model|对话摘要模型/,
    }) as HTMLSelectElement;
    expect(select.value).toBe("gpt-5.6-terra@OpenAI");
    expect(select.selectedOptions[0]).toBeDisabled();
    expect(select.selectedOptions[0].textContent).toMatch(
      /unavailable|不可用/i,
    );

    fireEvent.change(select, { target: { value: "" } });
    expect(select.value).toBe("");
    expect(clearOverride).toHaveBeenCalledWith([
      "compressModel",
      "compressProviderName",
    ]);
  });

  test("marks a persisted model unavailable when discovery reports available=false", () => {
    useAccessStore.setState({
      allowedModels: ["gpt-5.6-luna@OpenAI", "gpt-5.6-sol@OpenAI"],
      lockedFields: [],
    });

    render(
      <Harness
        clearOverride={jest.fn()}
        markOverride={jest.fn()}
        initialConfig={{
          compressModel: "gpt-5.6-sol",
          compressProviderName: ServiceProvider.OpenAI,
        }}
      />,
    );

    const select = screen.getByRole("combobox", {
      name: /Summary Model|对话摘要模型/,
    }) as HTMLSelectElement;
    expect(select.value).toBe("gpt-5.6-sol@OpenAI");
    expect(select.selectedOptions[0]).toBeDisabled();
    expect(select.selectedOptions[0].textContent).toMatch(
      /unavailable|不可用/i,
    );
  });

  test("hides unsupported Responses controls for GPT chat-latest models", () => {
    useAccessStore.setState({
      allowedModels: ["gpt-5.2-chat-latest@OpenAI"],
      lockedFields: [],
    });

    render(
      <Harness
        clearOverride={jest.fn()}
        markOverride={jest.fn()}
        initialConfig={{
          model: "gpt-5.2-chat-latest" as any,
          providerName: ServiceProvider.OpenAI,
        }}
      />,
    );

    expect(
      screen.queryByRole("combobox", { name: /Reasoning Effort|思考深度/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", {
        name: /Response Detail|回答详细程度/,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("slider", { name: /Temperature|随机性/ }),
    ).not.toBeInTheDocument();
  });
});
