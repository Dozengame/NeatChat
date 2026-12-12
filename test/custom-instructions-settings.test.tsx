import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Settings } from "../app/components/settings";
import Locale from "../app/locales";
import { DEFAULT_CONFIG, useAppConfig } from "../app/store/config";
import { DEFAULT_CUSTOM_INSTRUCTIONS } from "../app/utils/custom-instructions.cjs";

jest.mock("../app/components/error", () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("../app/components/model-config", () => ({
  ModelConfigList: () => null,
}));
jest.mock("../app/components/settings-sync-items", () => ({
  SyncItems: () => null,
}));
jest.mock("../app/components/settings-danger-items", () => ({
  DangerItems: () => null,
}));
jest.mock("../app/components/settings-user-prompt-modal", () => ({
  UserPromptModal: () => null,
}));
jest.mock("../app/utils", () => ({ useMobileScreen: () => false }));
jest.mock("../app/store/prompt", () => ({
  SearchService: { count: { builtin: 0 } },
  usePromptStore: () => ({ getUserPrompts: () => [] }),
}));
jest.mock("../app/store/update", () => ({ useUpdateStore: () => ({}) }));
jest.mock("../app/store/access", () => ({
  useAccessStore: () => ({
    enabledAccessControl: () => false,
    isAuthorized: () => false,
    openaiUrl: "",
    hideUserApiKey: true,
  }),
}));
jest.mock("../app/icons/down.svg", () => ({
  __esModule: true,
  default: () => null,
}));

test("full-screen instructions update the count and restore personal text, including an explicit blank", () => {
  useAppConfig.setState({
    ...DEFAULT_CONFIG,
    customInstructionsOverride: "My style",
  });
  const labels = Locale.Settings.CustomInstructions.Content;
  render(
    <MemoryRouter>
      <Settings />
    </MemoryRouter>,
  );
  const open = screen.getByRole("button", { name: labels.Edit });
  open.focus();
  fireEvent.click(open);
  const dialog = within(screen.getByRole("dialog", { name: labels.Title }));
  const input = dialog.getByRole("textbox", { name: labels.Title });
  expect(input).toHaveFocus();
  expect(input).toHaveAccessibleDescription(labels.SubTitle(8, false));
  for (const value of ["Write briefly", ""]) {
    fireEvent.input(input, { target: { value } });
    expect(
      dialog.getByText(labels.SubTitle(value.length, false)),
    ).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: labels.Reset }));
    expect(input).toHaveValue(DEFAULT_CUSTOM_INSTRUCTIONS);
    expect(
      dialog.getByText(
        labels.SubTitle(DEFAULT_CUSTOM_INSTRUCTIONS.length, true),
      ),
    ).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: labels.UndoReset }));
    expect(input).toHaveValue(value);
    expect(useAppConfig.getState().customInstructionsOverride).toBe(value);
  }
  const done = dialog.getByRole("button", { name: labels.Done });
  done.focus();
  fireEvent.keyDown(done, { key: "Tab" });
  expect(dialog.getAllByRole("button")[0]).toHaveFocus();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(open).toHaveFocus();
  fireEvent.click(
    screen.getByLabelText(Locale.Settings.CustomInstructions.Enable.Title),
  );
  expect(screen.getByRole("button", { name: labels.Reset })).toBeDisabled();
});

test("category buttons align the section in the settings list without scrolling ancestors", async () => {
  useAppConfig.setState(DEFAULT_CONFIG);
  render(
    <MemoryRouter>
      <Settings />
    </MemoryRouter>,
  );
  const nav = within(
    screen.getByRole("navigation", { name: Locale.Settings.Navigate }),
  );
  const list = document.querySelector<HTMLElement>("[data-settings-scroll]")!;
  list.style.paddingTop = "10px";
  const rect = list.getBoundingClientRect();
  list.getBoundingClientRect = () => ({ ...rect, top: 158, height: 642 });
  const sections = Locale.Settings.Sections;
  for (const [id, title, offset] of [
    ["model", sections.Model.Title, 2400],
    ["general", sections.General.Title, 0],
    ["dialog", sections.Chat.Title, 630],
  ] as const) {
    const section = document.getElementById("settings-section-" + id)!;
    section.scrollIntoView = jest.fn();
    section.getBoundingClientRect = () => ({
      ...rect,
      top: 168 + offset - list.scrollTop,
      height: 1050,
    });
    fireEvent.click(nav.getByRole("button", { name: title }));
    await waitFor(() => expect(section).toHaveFocus());
    expect(section.scrollIntoView).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(offset);
  }
});

test("search jumps to visible settings without matching private text and preserves new preferences", async () => {
  useAppConfig.setState({
    ...DEFAULT_CONFIG,
    customInstructionsOverride: "PrivateNoteOnly",
  });
  render(
    <MemoryRouter>
      <Settings />
    </MemoryRouter>,
  );
  const nav = within(
    screen.getByRole("navigation", { name: Locale.Settings.Navigate }),
  );
  const search = nav.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "PrivateNoteOnly" } });
  expect(nav.getByRole("status")).toHaveTextContent(Locale.Settings.FindEmpty);
  fireEvent.change(search, {
    target: { value: Locale.Settings.ImagePromptOptimization },
  });
  fireEvent.click(
    nav.getByRole("button", { name: Locale.Settings.ImagePromptOptimization }),
  );
  const optimize = screen.getByRole("checkbox", {
    name: Locale.Settings.ImagePromptOptimization,
  });
  await waitFor(() => expect(optimize).toHaveFocus());
  expect(optimize).toBeChecked();
  fireEvent.click(optimize);
  fireEvent.change(screen.getByLabelText(Locale.Settings.WebSearch), {
    target: { value: "off" },
  });
  expect(useAppConfig.getState()).toMatchObject({
    webSearchMode: "off",
    imagePromptOptimization: false,
  });
  expect(
    screen.queryByLabelText(Locale.Settings.Prompt.Disable.Title),
  ).not.toBeInTheDocument();
});
