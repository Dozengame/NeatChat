import { useMemo, useState } from "react";
import styles from "./settings.module.scss";
import AddIcon from "../icons/add.svg";
import ClearIcon from "../icons/clear.svg";
import CopyIcon from "../icons/copy.svg";
import EditIcon from "../icons/edit.svg";
import EyeIcon from "../icons/eye.svg";
import Locale from "../locales";
import {
  NEW_PROMPT_DRAFT,
  SearchService,
  usePromptStore,
} from "../store/prompt";
import { copyToClipboard } from "../utils";
import { showToast } from "./ui-lib-actions";
import { IconButton } from "./button";
import { Modal } from "./ui-lib";
import { EditPromptModal } from "./settings-edit-prompt-modal";

export function UserPromptModal(props: { onClose?: () => void }) {
  const promptStore = usePromptStore();
  const userPrompts = promptStore.getUserPrompts();
  const builtinPrompts = SearchService.builtinPrompts;
  const allPrompts = useMemo(
    () => userPrompts.concat(builtinPrompts),
    [builtinPrompts, userPrompts],
  );
  const [searchInput, setSearchInput] = useState("");
  const prompts = useMemo(
    () =>
      searchInput.length > 0 ? SearchService.search(searchInput) : allPrompts,
    [allPrompts, searchInput],
  );

  const [editingPromptId, setEditingPromptId] = useState<string>();
  const addPrompt = () => setEditingPromptId(NEW_PROMPT_DRAFT);
  const copy = Locale.Settings.Prompt;
  return (
    <div
      className="modal-mask"
      role="dialog"
      aria-modal="true"
      aria-label={copy.Modal.Title}
    >
      <Modal
        title={Locale.Settings.Prompt.Modal.Title}
        onClose={() => props.onClose?.()}
        actions={[
          <IconButton
            key="add"
            onClick={addPrompt}
            icon={<AddIcon />}
            bordered
            text={
              promptStore.drafts[NEW_PROMPT_DRAFT]
                ? copy.Continue
                : copy.Modal.Add
            }
          />,
        ]}
      >
        <div className={styles["user-prompt-modal"]}>
          <input
            type="text"
            aria-label={Locale.Settings.Prompt.Modal.Search}
            className={styles["user-prompt-search"]}
            placeholder={Locale.Settings.Prompt.Modal.Search}
            value={searchInput}
            onChange={(e) => setSearchInput(e.currentTarget.value)}
          ></input>

          <div className={styles["user-prompt-list"]}>
            {!prompts.length && (
              <p role="status">{Locale.Chat.ChatToolMenu.PromptLibraryEmpty}</p>
            )}
            {prompts.map((v) => (
              <div className={styles["user-prompt-item"]} key={v.id ?? v.title}>
                <div className={styles["user-prompt-header"]}>
                  <div className={styles["user-prompt-title"]}>
                    {v.title}
                    {promptStore.drafts[v.id] && " · " + copy.Continue}
                  </div>
                  <div className={styles["user-prompt-content"] + " one-line"}>
                    {v.content}
                  </div>
                </div>

                <div className={styles["user-prompt-buttons"]}>
                  {v.isUser && (
                    <IconButton
                      icon={<ClearIcon />}
                      className={styles["user-prompt-button"]}
                      aria={Locale.Chat.Actions.Delete + " " + v.title}
                      onClick={() => {
                        const draft = promptStore.drafts[v.id];
                        const favorite = promptStore.favorites.includes(v.id);
                        promptStore.remove(v.id!);
                        showToast(copy.Removed, {
                          text: copy.Undo,
                          onClick: () =>
                            promptStore.restore(v, favorite, draft),
                        });
                      }}
                    />
                  )}
                  {v.isUser ? (
                    <IconButton
                      icon={<EditIcon />}
                      aria={Locale.Chat.Actions.Edit + " " + v.title}
                      className={styles["user-prompt-button"]}
                      onClick={() => setEditingPromptId(v.id)}
                    />
                  ) : (
                    <IconButton
                      icon={<EyeIcon />}
                      aria={copy.Preview + " " + v.title}
                      className={styles["user-prompt-button"]}
                      onClick={() => setEditingPromptId(v.id)}
                    />
                  )}
                  <IconButton
                    icon={<CopyIcon />}
                    aria={Locale.Chat.Actions.Copy + " " + v.title}
                    className={styles["user-prompt-button"]}
                    onClick={() => copyToClipboard(v.content)}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </Modal>

      {editingPromptId !== undefined && (
        <EditPromptModal
          id={editingPromptId}
          onClose={() => setEditingPromptId(undefined)}
        />
      )}
    </div>
  );
}
