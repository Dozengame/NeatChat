import { useState } from "react";
import { createRoot } from "react-dom/client";
import Locale from "../locales";
import { type Prompt, type PromptDraft, usePromptStore } from "../store/prompt";
import styles from "./prompt-library-actions.module.scss";

const copy = Locale.Settings.Prompt;
const fieldPattern = /\{\{\s*([\p{L}\d_][\p{L}\d_ .-]{0,47}?)\s*\}\}/gu;
type Insert = (text: string) => void;

export function promptVariables(text: string) {
  return Array.from(
    new Set(Array.from(text.matchAll(fieldPattern), (m) => m[1])),
  );
}

function Preview({
  prompt,
  onInsert,
  onClose,
}: {
  prompt: PromptDraft;
  onInsert: Insert;
  onClose: () => void;
}) {
  const fields = promptVariables(prompt.content);
  const [values, setValues] = useState<Record<string, string>>({});
  const valueFor = (field: string) =>
    Object.prototype.hasOwnProperty.call(values, field)
      ? values[field].trim()
      : "";
  const content = prompt.content.replace(
    fieldPattern,
    (match, field) => valueFor(field) || match,
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (fields.some((field) => !valueFor(field))) return;
        onClose();
        onInsert(content);
      }}
    >
      <strong>{prompt.title}</strong>
      {fields.map((field) => (
        <label key={field}>
          {field}
          <input
            required
            autoComplete="off"
            onChange={(event) =>
              setValues({ ...values, [field]: event.target.value })
            }
          />
        </label>
      ))}
      <pre>{content}</pre>
      <footer>
        <button type="button" onClick={onClose}>
          {Locale.UI.Cancel}
        </button>
        <button
          type="submit"
          disabled={fields.some((field) => !valueFor(field))}
        >
          {copy.Insert}
        </button>
      </footer>
    </form>
  );
}

function openPreview(prompt: PromptDraft, onInsert: Insert) {
  const dialog = document.createElement("dialog");
  dialog.className = styles.preview;
  dialog.setAttribute("aria-label", copy.Preview);
  document.body.append(dialog);
  const root = createRoot(dialog);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  dialog.addEventListener(
    "close",
    () => {
      root.unmount();
      dialog.remove();
    },
    { once: true },
  );
  root.render(
    <Preview
      prompt={prompt}
      onInsert={onInsert}
      onClose={() => dialog.close()}
    />,
  );
  dialog.showModal();
  requestAnimationFrame(
    () => dialog.querySelector<HTMLInputElement>("input")?.focus(),
  );
}

export function deliverPrompt(prompt: PromptDraft, onInsert: Insert) {
  if (promptVariables(prompt.content).length) openPreview(prompt, onInsert);
  else onInsert(prompt.content);
}

export function PromptRecommendations({ onInsert }: { onInsert: Insert }) {
  return (
    <div className={styles.actions} role="group" aria-label={copy.Recommended}>
      <small>{copy.Recommended}</small>
      {copy.Scenarios().map((prompt) => (
        <button
          type="button"
          key={prompt.title}
          data-chat-action-menu-control="true"
          onClick={() => openPreview(prompt, onInsert)}
        >
          {prompt.title}
        </button>
      ))}
    </div>
  );
}

export function PromptLibraryActions({
  prompt,
  onInsert,
}: {
  prompt: Pick<Prompt, "id" | "title" | "content">;
  onInsert: Insert;
}) {
  const favorite = usePromptStore((state) =>
    state.favorites.includes(prompt.id),
  );
  const toggle = favorite ? copy.Unfavorite : copy.Favorite;
  return (
    <div className={styles.actions}>
      <button
        type="button"
        aria-label={toggle + " " + prompt.title}
        title={toggle}
        aria-pressed={favorite}
        data-chat-action-menu-control="true"
        onClick={() => usePromptStore.getState().toggleFavorite(prompt.id)}
      >
        <span aria-hidden="true">{favorite ? "★" : "☆"}</span>
      </button>
      <button
        type="button"
        aria-label={copy.Preview + " " + prompt.title}
        data-chat-action-menu-control="true"
        onClick={() => openPreview(prompt, onInsert)}
      >
        {Locale.Export.Steps.Preview}
      </button>
    </div>
  );
}
