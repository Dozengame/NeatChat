import styles from "./settings.module.scss";
import Locale from "../locales";
import { NEW_PROMPT_DRAFT, usePromptStore } from "../store/prompt";
import { IconButton } from "./button";
import { Input, Modal } from "./ui-lib";

export function EditPromptModal(props: { id: string; onClose: () => void }) {
  const promptStore = usePromptStore();
  const isNew = props.id === NEW_PROMPT_DRAFT;
  const prompt = isNew
    ? { isUser: true, title: "", content: "" }
    : promptStore.get(props.id);
  if (!prompt) return null;
  const copy = Locale.Settings.Prompt;
  const { title, content } = promptStore.drafts[props.id] ?? prompt;
  const heading = isNew
    ? copy.Modal.Add
    : prompt.isUser
    ? copy.EditModal.Title
    : copy.Preview;
  const discard = () => {
    promptStore.setDraft(props.id);
    props.onClose();
  };
  const save = () => {
    if (!title.trim() || !content.trim()) return;
    const values = { title: title.trim(), content };
    if (isNew) promptStore.add(values);
    else
      promptStore.updatePrompt(props.id, (item) => Object.assign(item, values));
    discard();
  };
  return (
    <div
      className="modal-mask"
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          props.onClose();
        }
      }}
    >
      <Modal
        title={heading}
        onClose={props.onClose}
        actions={
          prompt.isUser
            ? [
                <IconButton
                  key="discard"
                  onClick={discard}
                  text={copy.Discard}
                  disabled={!promptStore.drafts[props.id]}
                />,
                <IconButton
                  key="save"
                  onClick={save}
                  type="primary"
                  text={copy.Save}
                  disabled={!title.trim() || !content.trim()}
                />,
              ]
            : [
                <IconButton
                  key="close"
                  onClick={props.onClose}
                  text={Locale.UI.Close}
                  bordered
                />,
              ]
        }
      >
        <div className={styles["edit-prompt-modal"]}>
          <input
            type="text"
            autoFocus
            aria-label={copy.Name}
            placeholder={copy.Name}
            value={title}
            readOnly={!prompt.isUser}
            className={styles["edit-prompt-title"]}
            onChange={(e) =>
              promptStore.setDraft(props.id, {
                title: e.currentTarget.value,
                content,
              })
            }
          />
          <Input
            aria-label={copy.Body}
            placeholder={copy.Hint}
            value={content}
            readOnly={!prompt.isUser}
            className={styles["edit-prompt-content"]}
            rows={10}
            onInput={(e) =>
              promptStore.setDraft(props.id, {
                title,
                content: e.currentTarget.value,
              })
            }
          />
          {prompt.isUser && <small>{copy.Draft}</small>}
        </div>
      </Modal>
    </div>
  );
}
