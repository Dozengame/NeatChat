import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  deliverPrompt,
  promptVariables,
} from "../app/components/prompt-library-actions";
import { EditPromptModal } from "../app/components/settings-edit-prompt-modal";
import { NEW_PROMPT_DRAFT, usePromptStore } from "../app/store/prompt";
import Locale from "../app/locales";

let mockId = 0;
jest.mock("nanoid", () => ({ nanoid: () => String(++mockId) }));
jest.mock("../app/icons/down.svg", () => ({
  __esModule: true,
  default: () => null,
}));
const copy = Locale.Settings.Prompt;

test("a prompt draft survives closing without publishing until saved", () => {
  const view = render(
    <EditPromptModal id={NEW_PROMPT_DRAFT} onClose={jest.fn()} />,
  );
  fireEvent.change(screen.getByLabelText(copy.Name), {
    target: { value: "Role" },
  });
  fireEvent.input(screen.getByLabelText(copy.Body), {
    target: { value: "Write about {{topic}}." },
  });
  expect(usePromptStore.getState().getUserPrompts()).toHaveLength(0);
  view.unmount();
  render(<EditPromptModal id={NEW_PROMPT_DRAFT} onClose={jest.fn()} />);
  expect(screen.getByLabelText(copy.Name)).toHaveValue("Role");
  fireEvent.click(screen.getByRole("button", { name: copy.Save }));
  expect(usePromptStore.getState().drafts).toEqual({});
  expect(usePromptStore.getState().search("Role")[0]).toMatchObject({
    title: "Role",
    content: "Write about {{topic}}.",
  });
});

test("a favorite stays at the top and can be restored after deletion", () => {
  const store = usePromptStore.getState();
  const id = store.add({ title: "A", content: "a" });
  store.add({ title: "B", content: "b" });
  store.toggleFavorite(id);
  const prompt = store.get(id)!;
  expect(store.search("")[0].id).toBe(id);
  store.remove(id);
  expect(store.get(id)).toBeUndefined();
  store.restore(prompt, true);
  expect(store.search("")[0].id).toBe(id);
});

test("previews variables once per field and inserts literal text without submitting", () => {
  const onInsert = jest.fn();
  deliverPrompt({ title: "Simple", content: "No fields" }, onInsert);
  expect(onInsert).toHaveBeenCalledWith("No fields");
  const content = "{{主题}} about {{ title }} and {{主题}}";
  expect(promptVariables(content)).toEqual(["主题", "title"]);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.dispatchEvent(new Event("close"));
  };
  act(() => deliverPrompt({ title: "Test", content }, onInsert));
  const insert = screen.getByRole("button", { name: copy.Insert });
  expect(insert).toBeDisabled();
  fireEvent.change(screen.getByLabelText("主题"), { target: { value: "$&" } });
  fireEvent.change(screen.getByLabelText("title"), {
    target: { value: "a book" },
  });
  fireEvent.click(insert);
  expect(onInsert).toHaveBeenLastCalledWith("$& about a book and $&");
  expect(onInsert).toHaveBeenCalledTimes(2);
});
